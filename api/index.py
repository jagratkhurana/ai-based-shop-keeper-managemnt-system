"""Vercel Serverless WSGI entry point for ShopPulse AI API."""

from __future__ import annotations

import secrets
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from flask import Flask, jsonify, make_response, request
from werkzeug.exceptions import HTTPException

import auth_utils
import db

app = Flask(__name__)


@app.after_request
def add_security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def _cookie_secure() -> bool:
    return bool(request.is_secure or db.is_vercel_runtime())


def _get_current_user():
    token = request.cookies.get(auth_utils.SESSION_COOKIE_NAME)
    if not token:
        return None, None
    user = db.get_session_user(token)
    return (token, user) if user else (None, None)


def _issue_session_response(payload: dict, user_id: str, status: int = 200):
    token = secrets.token_urlsafe(32)
    db.create_session(token, user_id, auth_utils.SESSION_TTL_SECONDS)
    resp = make_response(jsonify(payload), status)
    resp.set_cookie(
        auth_utils.SESSION_COOKIE_NAME,
        token,
        httponly=True,
        samesite="Lax",
        secure=_cookie_secure(),
        path="/",
        max_age=auth_utils.SESSION_TTL_SECONDS,
    )
    return resp


@app.errorhandler(RuntimeError)
def handle_runtime_error(exc: RuntimeError):
    return jsonify({"error": str(exc)}), 503


@app.errorhandler(Exception)
def handle_unexpected_error(exc: Exception):
    if isinstance(exc, HTTPException):
        return jsonify({"error": exc.description}), exc.code
    return jsonify({"error": "Database or server error occurred."}), 500


@app.get("/api/health")
def health():
    try:
        info = db.health_check()
        return jsonify({"status": "ok", "app": "ShopPulse AI", **info})
    except Exception as exc:
        return jsonify({"status": "error", "app": "ShopPulse AI", "error": str(exc)}), 503


@app.get("/api/auth/me")
def auth_me():
    _, user = _get_current_user()
    if not user:
        return jsonify({"authenticated": False, "user": None})
    return jsonify({"authenticated": True, "user": auth_utils.public_user(user)})


@app.post("/api/auth/register")
def register():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({"error": "Invalid JSON payload"}), 400

    clean, err = auth_utils.validate_registration(body)
    if err:
        return jsonify({"error": err}), 400

    if db.get_user_by_email(clean["email"]):
        return jsonify({"error": "An account with this email is already registered."}), 409

    user_id = f"u-{secrets.token_hex(6)}"
    salt, digest = auth_utils.hash_password(clean["password"])
    user = db.create_user(
        user_id,
        clean["fullName"],
        clean["storeName"],
        clean["email"],
        salt,
        digest,
    )
    return _issue_session_response(
        {"authenticated": True, "user": auth_utils.public_user(user)},
        user_id,
        status=201,
    )


@app.post("/api/auth/login")
def login():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({"error": "Invalid JSON payload"}), 400

    clean, err = auth_utils.validate_login(body)
    if err:
        return jsonify({"error": err}), 400

    user = db.get_user_by_email(clean["email"])
    if not user:
        return (
            jsonify(
                {"error": "Account not found. Only registered users can sign in — please register first."}
            ),
            401,
        )

    if not auth_utils.verify_password(clean["password"], user["password_salt"], user["password_hash"]):
        return jsonify({"error": "Incorrect password."}), 401

    return _issue_session_response(
        {"authenticated": True, "user": auth_utils.public_user(user)},
        user["id"],
    )


@app.post("/api/auth/logout")
def logout():
    token = request.cookies.get(auth_utils.SESSION_COOKIE_NAME)
    if token:
        db.delete_session(token)
    resp = make_response(jsonify({"loggedOut": True}))
    resp.set_cookie(
        auth_utils.SESSION_COOKIE_NAME,
        "",
        httponly=True,
        samesite="Lax",
        secure=_cookie_secure(),
        path="/",
        max_age=0,
    )
    return resp


@app.route("/api/state", methods=["GET", "POST"])
def store_state():
    _, user = _get_current_user()
    if not user:
        return jsonify({"error": "Authentication required"}), 401

    if request.method == "GET":
        data = db.load_store_state(user["id"])
        return jsonify({"exists": data is not None, "state": data})

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"saved": False, "error": "Invalid JSON payload"}), 400

    db.save_store_state(user["id"], payload)
    return jsonify({"saved": True})


@app.post("/api/reset")
def reset():
    _, user = _get_current_user()
    if not user:
        return jsonify({"error": "Authentication required"}), 401
    db.reset_store_state(user["id"])
    return jsonify({"reset": True})
