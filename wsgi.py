"""WSGI compatibility entry point exporting the Flask app."""

from __future__ import annotations

from pathlib import Path

from flask import send_from_directory

from api.index import app

ROOT_DIR = Path(__file__).resolve().parent


@app.get("/")
def serve_index():
    return send_from_directory(ROOT_DIR, "index.html")


@app.get("/<path:filename>")
def serve_static_file(filename: str):
    return send_from_directory(ROOT_DIR, filename)
