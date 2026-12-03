"""Shared authentication and input validation helpers for ShopPulse AI."""

from __future__ import annotations

import hashlib
import hmac
import secrets

SESSION_COOKIE_NAME = "shoppulse_session"
SESSION_TTL_SECONDS = 7 * 24 * 3600


def hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    """Hash a password using PBKDF2-HMAC-SHA256 with a per-user random salt."""
    salt_hex = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt_hex.encode("utf-8"),
        120_000,
    ).hex()
    return salt_hex, digest


def verify_password(password: str, salt: str, expected_digest: str) -> bool:
    """Verify a password against a stored salt and PBKDF2 digest."""
    _, candidate = hash_password(password, salt)
    return hmac.compare_digest(candidate, expected_digest)


def public_user(user: dict) -> dict:
    """Return safe public user fields without password hashes or salts."""
    return {
        "id": user["id"],
        "fullName": user.get("full_name") or user.get("fullName", ""),
        "storeName": user.get("store_name") or user.get("storeName", ""),
        "email": user["email"],
    }


def validate_registration(body: dict) -> tuple[dict | None, str | None]:
    """Validate registration payload and return (clean_fields, error_message)."""
    full_name = str(body.get("fullName", "")).strip()
    store_name = str(body.get("storeName", "")).strip()
    email = str(body.get("email", "")).strip().lower()
    password = str(body.get("password", ""))

    if len(full_name) < 2:
        return None, "Full name must be at least 2 characters."
    if len(store_name) < 2:
        return None, "Store name must be at least 2 characters."
    if "@" not in email or "." not in email.split("@")[-1]:
        return None, "Please enter a valid email address."
    if len(password) < 6:
        return None, "Password must be at least 6 characters."

    return {
        "fullName": full_name,
        "storeName": store_name,
        "email": email,
        "password": password,
    }, None


def validate_login(body: dict) -> tuple[dict | None, str | None]:
    """Validate login payload and return (clean_fields, error_message)."""
    email = str(body.get("email", "")).strip().lower()
    password = str(body.get("password", ""))

    if not email or not password:
        return None, "Email and password are required."
    return {"email": email, "password": password}, None
