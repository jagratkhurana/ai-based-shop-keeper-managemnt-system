"""HTTP server with Email/Password Auth and SQLite database persistence for ShopPulse AI."""

from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sys
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

import db

ROOT_DIR = Path(__file__).resolve().parent
SESSION_COOKIE_NAME = "shoppulse_session"
SESSION_TTL_SECONDS = 7 * 24 * 3600

# Ensure consistent MIME types on Windows
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("application/json", ".json")


def _hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    salt_hex = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt_hex.encode("utf-8"),
        120_000,
    ).hex()
    return salt_hex, digest


def _verify_password(password: str, salt: str, expected_digest: str) -> bool:
    _, candidate = _hash_password(password, salt)
    return hmac.compare_digest(candidate, expected_digest)


def _public_user(user: dict) -> dict:
    return {
        "id": user["id"],
        "fullName": user.get("full_name") or user.get("fullName", ""),
        "storeName": user.get("store_name") or user.get("storeName", ""),
        "email": user["email"],
    }


class ShopPulseHandler(SimpleHTTPRequestHandler):
    """Serves static web files, strict email/password auth, and SQLite persistence."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()

    def _send_json(
        self,
        payload: dict,
        status: int = HTTPStatus.OK,
        set_cookie: str | None = None,
    ) -> None:
        body = json.dumps(payload, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        if set_cookie:
            self.send_header("Set-Cookie", set_cookie)
        self.end_headers()
        self.wfile.write(body)

    def _read_body_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        return json.loads(raw)

    def _get_session_token(self) -> str | None:
        raw_cookie = self.headers.get("Cookie", "")
        if raw_cookie:
            cookie = SimpleCookie()
            cookie.load(raw_cookie)
            if SESSION_COOKIE_NAME in cookie:
                return cookie[SESSION_COOKIE_NAME].value
        return None

    def _get_authenticated_user(self) -> tuple[str | None, dict | None]:
        token = self._get_session_token()
        if not token:
            return None, None
        user = db.get_session_user(token)
        if not user:
            return None, None
        return token, user

    def _issue_session_cookie(self, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        db.create_session(token, user_id, SESSION_TTL_SECONDS)
        return f"{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_TTL_SECONDS}"

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/health":
            self._send_json({"status": "ok", "app": "ShopPulse AI", "database": "sqlite"})
            return

        if parsed.path == "/api/auth/me":
            _, user = self._get_authenticated_user()
            if not user:
                self._send_json({"authenticated": False, "user": None})
                return
            self._send_json({"authenticated": True, "user": _public_user(user)})
            return

        if parsed.path == "/api/state":
            _, user = self._get_authenticated_user()
            if not user:
                self._send_json({"error": "Authentication required"}, status=HTTPStatus.UNAUTHORIZED)
                return
            state = db.load_store_state(user["id"])
            if state is not None:
                self._send_json({"exists": True, "state": state})
                return
            self._send_json({"exists": False, "state": None})
            return

        if parsed.path == "/":
            self.path = "/index.html"
        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)

        if parsed.path == "/api/auth/register":
            try:
                body = self._read_body_json()
            except (ValueError, json.JSONDecodeError):
                self._send_json({"error": "Invalid JSON payload"}, status=HTTPStatus.BAD_REQUEST)
                return

            full_name = str(body.get("fullName", "")).strip()
            store_name = str(body.get("storeName", "")).strip()
            email = str(body.get("email", "")).strip().lower()
            password = str(body.get("password", ""))

            if len(full_name) < 2:
                self._send_json({"error": "Full name must be at least 2 characters."}, status=HTTPStatus.BAD_REQUEST)
                return
            if len(store_name) < 2:
                self._send_json({"error": "Store name must be at least 2 characters."}, status=HTTPStatus.BAD_REQUEST)
                return
            if "@" not in email or "." not in email.split("@")[-1]:
                self._send_json({"error": "Please enter a valid email address."}, status=HTTPStatus.BAD_REQUEST)
                return
            if len(password) < 6:
                self._send_json({"error": "Password must be at least 6 characters."}, status=HTTPStatus.BAD_REQUEST)
                return

            if db.get_user_by_email(email):
                self._send_json({"error": "An account with this email is already registered."}, status=HTTPStatus.CONFLICT)
                return

            user_id = f"u-{secrets.token_hex(6)}"
            salt, digest = _hash_password(password)
            user = db.create_user(user_id, full_name, store_name, email, salt, digest)
            cookie_hdr = self._issue_session_cookie(user_id)
            self._send_json(
                {"authenticated": True, "user": _public_user(user)},
                status=HTTPStatus.CREATED,
                set_cookie=cookie_hdr,
            )
            return

        if parsed.path == "/api/auth/login":
            try:
                body = self._read_body_json()
            except (ValueError, json.JSONDecodeError):
                self._send_json({"error": "Invalid JSON payload"}, status=HTTPStatus.BAD_REQUEST)
                return

            email = str(body.get("email", "")).strip().lower()
            password = str(body.get("password", ""))

            if not email or not password:
                self._send_json({"error": "Email and password are required."}, status=HTTPStatus.BAD_REQUEST)
                return

            user = db.get_user_by_email(email)
            if not user:
                self._send_json(
                    {"error": "Account not found. Only registered users can sign in — please register first."},
                    status=HTTPStatus.UNAUTHORIZED,
                )
                return

            if not _verify_password(password, user["password_salt"], user["password_hash"]):
                self._send_json({"error": "Incorrect password."}, status=HTTPStatus.UNAUTHORIZED)
                return

            cookie_hdr = self._issue_session_cookie(user["id"])
            self._send_json(
                {"authenticated": True, "user": _public_user(user)},
                set_cookie=cookie_hdr,
            )
            return

        if parsed.path == "/api/auth/logout":
            token = self._get_session_token()
            if token:
                db.delete_session(token)
            clear_cookie = f"{SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"
            self._send_json({"loggedOut": True}, set_cookie=clear_cookie)
            return

        if parsed.path == "/api/state":
            _, user = self._get_authenticated_user()
            if not user:
                self._send_json({"error": "Authentication required"}, status=HTTPStatus.UNAUTHORIZED)
                return
            try:
                payload = self._read_body_json()
                db.save_store_state(user["id"], payload)
                self._send_json({"saved": True})
            except (ValueError, OSError, json.JSONDecodeError) as exc:
                self._send_json({"saved": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)
            return

        if parsed.path == "/api/reset":
            _, user = self._get_authenticated_user()
            if not user:
                self._send_json({"error": "Authentication required"}, status=HTTPStatus.UNAUTHORIZED)
                return
            db.reset_store_state(user["id"])
            self._send_json({"reset": True})
            return

        self._send_json({"error": "Not found"}, status=HTTPStatus.NOT_FOUND)

    def log_message(self, format: str, *args) -> None:
        sys.stdout.write(f"[ShopPulse] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()


def main() -> None:
    db.init_db()
    port = int(os.environ.get("PORT", "5173"))
    host = os.environ.get("HOST", "127.0.0.1")
    server = ThreadingHTTPServer((host, port), ShopPulseHandler)
    print(f"ShopPulse AI server running at http://{host}:{port}/ (SQLite DB: {db.DB_PATH})")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down ShopPulse AI server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
