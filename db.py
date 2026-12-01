"""SQLite relational database layer for ShopPulse AI."""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "shoppulse.db"


@contextmanager
def get_connection():
    """Open a SQLite connection, manage transaction, and close handle cleanly."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Create database tables if they do not exist."""
    with get_connection() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                full_name TEXT NOT NULL,
                store_name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                password_salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                expires_at REAL NOT NULL,
                created_at REAL NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS store_settings (
                user_id TEXT PRIMARY KEY,
                store_name TEXT NOT NULL,
                owner_name TEXT NOT NULL,
                currency TEXT NOT NULL,
                tax_rate REAL NOT NULL,
                default_low_stock INTEGER NOT NULL,
                theme TEXT NOT NULL,
                ai_auto_alerts INTEGER NOT NULL,
                ai_tone TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS products (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                sku TEXT NOT NULL,
                category TEXT NOT NULL,
                cost_price REAL NOT NULL,
                price REAL NOT NULL,
                stock INTEGER NOT NULL,
                min_stock INTEGER NOT NULL,
                daily_velocity REAL NOT NULL,
                supplier_id TEXT NOT NULL,
                PRIMARY KEY (user_id, id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS customers (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                phone TEXT NOT NULL,
                khata_balance REAL NOT NULL,
                total_spent REAL NOT NULL,
                loyalty_points INTEGER NOT NULL,
                last_visit TEXT NOT NULL,
                PRIMARY KEY (user_id, id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS suppliers (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                contact TEXT NOT NULL,
                phone TEXT NOT NULL,
                category TEXT NOT NULL,
                lead_time_days INTEGER NOT NULL,
                PRIMARY KEY (user_id, id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS purchase_orders (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                supplier_id TEXT NOT NULL,
                items_json TEXT NOT NULL,
                total_cost REAL NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (user_id, id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS sales (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                customer_id TEXT NOT NULL,
                customer_name TEXT NOT NULL,
                items_json TEXT NOT NULL,
                subtotal REAL NOT NULL,
                discount_percent REAL NOT NULL,
                discount_amount REAL NOT NULL,
                tax_amount REAL NOT NULL,
                total REAL NOT NULL,
                profit REAL NOT NULL,
                payment_method TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (user_id, id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS notifications (
                id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                severity TEXT NOT NULL,
                read INTEGER NOT NULL,
                target_view TEXT NOT NULL,
                PRIMARY KEY (user_id, id),
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS copilot_history (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL,
                text TEXT NOT NULL,
                actions_json TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );
            """
        )


def create_user(
    user_id: str,
    full_name: str,
    store_name: str,
    email: str,
    password_salt: str,
    password_hash: str,
) -> dict:
    created_at = time.time()
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO users (id, full_name, store_name, email, password_salt, password_hash, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (user_id, full_name, store_name, email, password_salt, password_hash, created_at),
        )
    return {
        "id": user_id,
        "fullName": full_name,
        "storeName": store_name,
        "email": email,
    }


def get_user_by_email(email: str) -> dict | None:
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE email = ? COLLATE NOCASE",
            (email,),
        ).fetchone()
    return dict(row) if row else None


def get_user_by_id(user_id: str) -> dict | None:
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return dict(row) if row else None


def create_session(token: str, user_id: str, ttl_seconds: int) -> None:
    now = time.time()
    with get_connection() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
        conn.execute(
            "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
            (token, user_id, now + ttl_seconds, now),
        )


def get_session_user(token: str) -> dict | None:
    now = time.time()
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT u.*
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = ? AND s.expires_at > ?
            """,
            (token, now),
        ).fetchone()
        if not row:
            conn.execute("DELETE FROM sessions WHERE token = ? AND expires_at <= ?", (token, now))
            return None
    return dict(row)


def delete_session(token: str) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))


def load_store_state(user_id: str) -> dict | None:
    with get_connection() as conn:
        settings_row = conn.execute(
            "SELECT * FROM store_settings WHERE user_id = ?", (user_id,)
        ).fetchone()
        if not settings_row:
            return None

        products = [
            {
                "id": r["id"],
                "name": r["name"],
                "sku": r["sku"],
                "category": r["category"],
                "costPrice": r["cost_price"],
                "price": r["price"],
                "stock": r["stock"],
                "minStock": r["min_stock"],
                "dailyVelocity": r["daily_velocity"],
                "supplierId": r["supplier_id"],
            }
            for r in conn.execute(
                "SELECT * FROM products WHERE user_id = ? ORDER BY rowid ASC", (user_id,)
            )
        ]

        customers = [
            {
                "id": r["id"],
                "name": r["name"],
                "phone": r["phone"],
                "khataBalance": r["khata_balance"],
                "totalSpent": r["total_spent"],
                "loyaltyPoints": r["loyalty_points"],
                "lastVisit": r["last_visit"],
            }
            for r in conn.execute(
                "SELECT * FROM customers WHERE user_id = ? ORDER BY rowid ASC", (user_id,)
            )
        ]

        suppliers = [
            {
                "id": r["id"],
                "name": r["name"],
                "contact": r["contact"],
                "phone": r["phone"],
                "category": r["category"],
                "leadTimeDays": r["lead_time_days"],
            }
            for r in conn.execute(
                "SELECT * FROM suppliers WHERE user_id = ? ORDER BY rowid ASC", (user_id,)
            )
        ]

        purchase_orders = [
            {
                "id": r["id"],
                "supplierId": r["supplier_id"],
                "items": json.loads(r["items_json"]),
                "totalCost": r["total_cost"],
                "status": r["status"],
                "createdAt": r["created_at"],
            }
            for r in conn.execute(
                "SELECT * FROM purchase_orders WHERE user_id = ? ORDER BY rowid ASC", (user_id,)
            )
        ]

        sales = [
            {
                "id": r["id"],
                "customerId": r["customer_id"],
                "customerName": r["customer_name"],
                "items": json.loads(r["items_json"]),
                "subtotal": r["subtotal"],
                "discountPercent": r["discount_percent"],
                "discountAmount": r["discount_amount"],
                "taxAmount": r["tax_amount"],
                "total": r["total"],
                "profit": r["profit"],
                "paymentMethod": r["payment_method"],
                "createdAt": r["created_at"],
            }
            for r in conn.execute(
                "SELECT * FROM sales WHERE user_id = ? ORDER BY rowid ASC", (user_id,)
            )
        ]

        notifications = [
            {
                "id": r["id"],
                "title": r["title"],
                "body": r["body"],
                "severity": r["severity"],
                "read": bool(r["read"]),
                "targetView": r["target_view"],
            }
            for r in conn.execute(
                "SELECT * FROM notifications WHERE user_id = ? ORDER BY rowid ASC", (user_id,)
            )
        ]

        copilot_history = [
            {
                "role": r["role"],
                "text": r["text"],
                **(
                    {"actions": json.loads(r["actions_json"])}
                    if json.loads(r["actions_json"])
                    else {}
                ),
            }
            for r in conn.execute(
                "SELECT * FROM copilot_history WHERE user_id = ? ORDER BY seq ASC", (user_id,)
            )
        ]

        return {
            "settings": {
                "storeName": settings_row["store_name"],
                "ownerName": settings_row["owner_name"],
                "currency": settings_row["currency"],
                "taxRate": settings_row["tax_rate"],
                "defaultLowStock": settings_row["default_low_stock"],
                "theme": settings_row["theme"],
                "aiAutoAlerts": bool(settings_row["ai_auto_alerts"]),
                "aiTone": settings_row["ai_tone"],
            },
            "products": products,
            "customers": customers,
            "suppliers": suppliers,
            "purchaseOrders": purchase_orders,
            "sales": sales,
            "notifications": notifications,
            "copilotHistory": copilot_history,
        }


def save_store_state(user_id: str, state: dict) -> None:
    s = state.get("settings", {})
    with get_connection() as conn:
        conn.execute(
            """
            INSERT INTO store_settings (
                user_id, store_name, owner_name, currency, tax_rate,
                default_low_stock, theme, ai_auto_alerts, ai_tone
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(user_id) DO UPDATE SET
                store_name = excluded.store_name,
                owner_name = excluded.owner_name,
                currency = excluded.currency,
                tax_rate = excluded.tax_rate,
                default_low_stock = excluded.default_low_stock,
                theme = excluded.theme,
                ai_auto_alerts = excluded.ai_auto_alerts,
                ai_tone = excluded.ai_tone
            """,
            (
                user_id,
                str(s.get("storeName", "My Store")),
                str(s.get("ownerName", "Owner")),
                str(s.get("currency", "₹")),
                float(s.get("taxRate", 5)),
                int(s.get("defaultLowStock", 10)),
                str(s.get("theme", "light")),
                1 if s.get("aiAutoAlerts", True) else 0,
                str(s.get("aiTone", "Actionable & Concise")),
            ),
        )

        for table in (
            "products",
            "customers",
            "suppliers",
            "purchase_orders",
            "sales",
            "notifications",
            "copilot_history",
        ):
            conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))

        conn.executemany(
            """
            INSERT INTO products (
                id, user_id, name, sku, category, cost_price, price,
                stock, min_stock, daily_velocity, supplier_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(p["id"]),
                    user_id,
                    str(p["name"]),
                    str(p["sku"]),
                    str(p["category"]),
                    float(p["costPrice"]),
                    float(p["price"]),
                    int(p["stock"]),
                    int(p["minStock"]),
                    float(p["dailyVelocity"]),
                    str(p.get("supplierId", "")),
                )
                for p in state.get("products", [])
            ],
        )

        conn.executemany(
            """
            INSERT INTO customers (
                id, user_id, name, phone, khata_balance, total_spent, loyalty_points, last_visit
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(c["id"]),
                    user_id,
                    str(c["name"]),
                    str(c.get("phone", "—")),
                    float(c.get("khataBalance", 0)),
                    float(c.get("totalSpent", 0)),
                    int(c.get("loyaltyPoints", 0)),
                    str(c.get("lastVisit", "")),
                )
                for c in state.get("customers", [])
            ],
        )

        conn.executemany(
            """
            INSERT INTO suppliers (
                id, user_id, name, contact, phone, category, lead_time_days
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(sup["id"]),
                    user_id,
                    str(sup["name"]),
                    str(sup.get("contact", "")),
                    str(sup.get("phone", "")),
                    str(sup.get("category", "")),
                    int(sup.get("leadTimeDays", 1)),
                )
                for sup in state.get("suppliers", [])
            ],
        )

        conn.executemany(
            """
            INSERT INTO purchase_orders (
                id, user_id, supplier_id, items_json, total_cost, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(po["id"]),
                    user_id,
                    str(po.get("supplierId", "")),
                    json.dumps(po.get("items", [])),
                    float(po.get("totalCost", 0)),
                    str(po.get("status", "Ordered")),
                    str(po.get("createdAt", "")),
                )
                for po in state.get("purchaseOrders", [])
            ],
        )

        conn.executemany(
            """
            INSERT INTO sales (
                id, user_id, customer_id, customer_name, items_json, subtotal,
                discount_percent, discount_amount, tax_amount, total, profit,
                payment_method, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(sale["id"]),
                    user_id,
                    str(sale.get("customerId", "")),
                    str(sale.get("customerName", "")),
                    json.dumps(sale.get("items", [])),
                    float(sale.get("subtotal", 0)),
                    float(sale.get("discountPercent", 0)),
                    float(sale.get("discountAmount", 0)),
                    float(sale.get("taxAmount", 0)),
                    float(sale.get("total", 0)),
                    float(sale.get("profit", 0)),
                    str(sale.get("paymentMethod", "Cash")),
                    str(sale.get("createdAt", "")),
                )
                for sale in state.get("sales", [])
            ],
        )

        conn.executemany(
            """
            INSERT INTO notifications (
                id, user_id, title, body, severity, read, target_view
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(n["id"]),
                    user_id,
                    str(n["title"]),
                    str(n["body"]),
                    str(n.get("severity", "warn")),
                    1 if n.get("read") else 0,
                    str(n.get("targetView", "dashboard")),
                )
                for n in state.get("notifications", [])
            ],
        )

        conn.executemany(
            """
            INSERT INTO copilot_history (user_id, role, text, actions_json)
            VALUES (?, ?, ?, ?)
            """,
            [
                (
                    user_id,
                    str(msg.get("role", "ai")),
                    str(msg.get("text", "")),
                    json.dumps(msg.get("actions", [])),
                )
                for msg in state.get("copilotHistory", [])
            ],
        )


def reset_store_state(user_id: str) -> None:
    with get_connection() as conn:
        for table in (
            "store_settings",
            "products",
            "customers",
            "suppliers",
            "purchase_orders",
            "sales",
            "notifications",
            "copilot_history",
        ):
            conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))
