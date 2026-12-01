import secrets
from flask import Flask, jsonify, make_response, request
import db
from server import (
    SESSION_COOKIE_NAME,
    SESSION_TTL_SECONDS,
    _hash_password,
    _public_user,
    _verify_password,
)

app = Flask(__name__, static_folder=".", static_url_path="")
db.init_db()


def get_current_user():
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None, None
    user = db.get_session_user(token)
    return (token, user) if user else (None, None)


@app.get("/")
def index():
    return app.send_static_file("index.html")


@app.get("/api/health")
def health():
    return jsonify({"status": "ok", "app": "ShopPulse AI", "database": "sqlite"})


@app.get("/api/auth/me")
def auth_me():
    _, user = get_current_user()
    if not user:
        return jsonify({"authenticated": False, "user": None})
    return jsonify({"authenticated": True, "user": _public_user(user)})


@app.post("/api/auth/register")
def register():
    body = request.get_json(silent=True) or {}
    full_name = str(body.get("fullName", "")).strip()
    store_name = str(body.get("storeName", "")).strip()
    email = str(body.get("email", "")).strip().lower()
    password = str(body.get("password", ""))

    if len(full_name) < 2 or len(store_name) < 2:
        return jsonify({"error": "Name and store name must be at least 2 characters."}), 400
    if "@" not in email or "." not in email.split("@")[-1]:
        return jsonify({"error": "Please enter a valid email address."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters."}), 400
    if db.get_user_by_email(email):
        return jsonify({"error": "An account with this email is already registered."}), 409

    user_id = f"u-{secrets.token_hex(6)}"
    salt, digest = _hash_password(password)
    user = db.create_user(user_id, full_name, store_name, email, salt, digest)

    token = secrets.token_urlsafe(32)
    db.create_session(token, user_id, SESSION_TTL_SECONDS)
    resp = make_response(jsonify({"authenticated": True, "user": _public_user(user)}), 201)
    resp.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        httponly=True,
        samesite="Lax",
        path="/",
        max_age=SESSION_TTL_SECONDS,
    )
    return resp


@app.post("/api/auth/login")
def login():
    body = request.get_json(silent=True) or {}
    email = str(body.get("email", "")).strip().lower()
    password = str(body.get("password", ""))

    user = db.get_user_by_email(email)
    if not user:
        return jsonify({"error": "Account not found. Please register first."}), 401
    if not _verify_password(password, user["password_salt"], user["password_hash"]):
        return jsonify({"error": "Incorrect password."}), 401

    token = secrets.token_urlsafe(32)
    db.create_session(token, user["id"], SESSION_TTL_SECONDS)
    resp = make_response(jsonify({"authenticated": True, "user": _public_user(user)}))
    resp.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        httponly=True,
        samesite="Lax",
        path="/",
        max_age=SESSION_TTL_SECONDS,
    )
    return resp


@app.post("/api/auth/logout")
def logout():
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        db.delete_session(token)
    resp = make_response(jsonify({"loggedOut": True}))
    resp.set_cookie(SESSION_COOKIE_NAME, "", httponly=True, samesite="Lax", path="/", max_age=0)
    return resp


@app.route("/api/state", methods=["GET", "POST"])
def state():
    _, user = get_current_user()
    if not user:
        return jsonify({"error": "Authentication required"}), 401
    if request.method == "GET":
        data = db.load_store_state(user["id"])
        return jsonify({"exists": data is not None, "state": data})
    payload = request.get_json(silent=True) or {}
    db.save_store_state(user["id"], payload)
    return jsonify({"saved": True})


@app.post("/api/reset")
def reset():
    _, user = get_current_user()
    if not user:
        return jsonify({"error": "Authentication required"}), 401
    db.reset_store_state(user["id"])
    return jsonify({"reset": True})