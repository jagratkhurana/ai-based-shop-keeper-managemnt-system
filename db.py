"""Database layer for ShopPulse AI: PostgreSQL (DATABASE_URL) in production, SQLite locally."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "shoppulse.db"

_SCHEMA_LOCK = threading.Lock()
_SCHEMA_INITIALIZED_KEY: str | None = None


def get_database_url() -> str:
    """Return configured PostgreSQL connection URL if set, else empty string."""
    return (os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or "").strip()


def is_vercel_runtime() -> bool:
    """Detect Vercel serverless runtime environment."""
    return bool(os.environ.get("VERCEL") or os.environ.get("VERCEL_ENV"))


def using_postgres() -> bool:
    """Return True when PostgreSQL DATABASE_URL / POSTGRES_URL is configured."""
    return bool(get_database_url())


def _normalize_pg_url(url: str) -> str:
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    return url


def _ph(sql: str, pg: bool) -> str:
    """Convert SQLite '?' placeholders to PostgreSQL '%s' when running on Postgres."""
    return sql.replace("?", "%s") if pg else sql


@contextmanager
def get_connection():
    """Open a PostgreSQL or SQLite connection, manage transaction, and close cleanly."""
    db_url = get_database_url()
    if db_url:
        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError as exc:
            raise RuntimeError(
                "psycopg is required when DATABASE_URL is configured."
            ) from exc

        conn = psycopg.connect(_normalize_pg_url(db_url), row_factory=dict_row, connect_timeout=10)
        try:
            yield conn, True
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
        return

    if is_vercel_runtime():
        raise RuntimeError(
            "DATABASE_URL environment variable is required on Vercel (filesystem is read-only)."
        )

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        yield conn, False
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _sqlite_add_column_if_missing(conn: sqlite3.Connection, table: str, column: str, ddl: str) -> None:
    cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl};")


def _pg_statements() -> list[str]:
    return [
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            full_name TEXT NOT NULL,
            store_name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_salt TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            created_at DOUBLE PRECISION NOT NULL
        );
        """,
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));",
        """
        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at DOUBLE PRECISION NOT NULL,
            created_at DOUBLE PRECISION NOT NULL
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS store_settings (
            user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            store_name TEXT NOT NULL,
            owner_name TEXT NOT NULL,
            currency TEXT NOT NULL,
            tax_rate DOUBLE PRECISION NOT NULL,
            default_low_stock INTEGER NOT NULL,
            theme TEXT NOT NULL,
            ai_auto_alerts INTEGER NOT NULL,
            ai_tone TEXT NOT NULL
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS products (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            name TEXT NOT NULL,
            sku TEXT NOT NULL,
            category TEXT NOT NULL,
            cost_price DOUBLE PRECISION NOT NULL,
            price DOUBLE PRECISION NOT NULL,
            stock INTEGER NOT NULL,
            min_stock INTEGER NOT NULL,
            daily_velocity DOUBLE PRECISION NOT NULL,
            supplier_id TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS customers (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            name TEXT NOT NULL,
            phone TEXT NOT NULL,
            khata_balance DOUBLE PRECISION NOT NULL,
            total_spent DOUBLE PRECISION NOT NULL,
            loyalty_points INTEGER NOT NULL,
            last_visit TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS suppliers (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            name TEXT NOT NULL,
            contact TEXT NOT NULL,
            phone TEXT NOT NULL,
            category TEXT NOT NULL,
            lead_time_days INTEGER NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS purchase_orders (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            supplier_id TEXT NOT NULL,
            items_json TEXT NOT NULL,
            total_cost DOUBLE PRECISION NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS sales (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            customer_id TEXT NOT NULL,
            customer_name TEXT NOT NULL,
            items_json TEXT NOT NULL,
            subtotal DOUBLE PRECISION NOT NULL,
            discount_percent DOUBLE PRECISION NOT NULL,
            discount_amount DOUBLE PRECISION NOT NULL,
            tax_amount DOUBLE PRECISION NOT NULL,
            total DOUBLE PRECISION NOT NULL,
            profit DOUBLE PRECISION NOT NULL,
            payment_method TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS notifications (
            id TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            severity TEXT NOT NULL,
            read INTEGER NOT NULL,
            target_view TEXT NOT NULL,
            PRIMARY KEY (user_id, id)
        );
        """,
        """
        CREATE TABLE IF NOT EXISTS copilot_history (
            seq SERIAL PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            text TEXT NOT NULL,
            actions_json TEXT NOT NULL
        );
        """,
    ]


def init_db() -> None:
    """Create schema if needed and safely migrate existing SQLite tables."""
    with get_connection() as (conn, pg):
        if pg:
            for stmt in _pg_statements():
                conn.execute(stmt)
            return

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
                sort_order INTEGER NOT NULL DEFAULT 0,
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
                sort_order INTEGER NOT NULL DEFAULT 0,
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
                sort_order INTEGER NOT NULL DEFAULT 0,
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
                sort_order INTEGER NOT NULL DEFAULT 0,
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
                sort_order INTEGER NOT NULL DEFAULT 0,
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
                sort_order INTEGER NOT NULL DEFAULT 0,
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
        for tbl in ("products", "customers", "suppliers", "purchase_orders", "sales", "notifications"):
            _sqlite_add_column_if_missing(conn, tbl, "sort_order", "INTEGER NOT NULL DEFAULT 0")


def ensure_schema() -> None:
    """Lazily initialize database schema once per process/target."""
    global _SCHEMA_INITIALIZED_KEY
    target_key = get_database_url() or str(DB_PATH)
    if _SCHEMA_INITIALIZED_KEY == target_key:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_INITIALIZED_KEY == target_key:
            return
        init_db()
        _SCHEMA_INITIALIZED_KEY = target_key


def health_check() -> dict:
    """Check database connectivity and return backend metadata."""
    ensure_schema()
    with get_connection() as (conn, pg):
        conn.execute("SELECT 1").fetchone()
        return {"database": "postgresql" if pg else "sqlite", "connected": True}


def create_user(
    user_id: str,
    full_name: str,
    store_name: str,
    email: str,
    password_salt: str,
    password_hash: str,
) -> dict:
    ensure_schema()
    created_at = time.time()
    with get_connection() as (conn, pg):
        conn.execute(
            _ph(
                """
                INSERT INTO users (id, full_name, store_name, email, password_salt, password_hash, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                pg,
            ),
            (user_id, full_name, store_name, email.lower(), password_salt, password_hash, created_at),
        )
    return {
        "id": user_id,
        "fullName": full_name,
        "storeName": store_name,
        "email": email.lower(),
    }


def get_user_by_email(email: str) -> dict | None:
    ensure_schema()
    with get_connection() as (conn, pg):
        row = conn.execute(
            _ph("SELECT * FROM users WHERE LOWER(email) = LOWER(?)", pg),
            (email,),
        ).fetchone()
    return dict(row) if row else None


def get_user_by_id(user_id: str) -> dict | None:
    ensure_schema()
    with get_connection() as (conn, pg):
        row = conn.execute(_ph("SELECT * FROM users WHERE id = ?", pg), (user_id,)).fetchone()
    return dict(row) if row else None


def create_session(token: str, user_id: str, ttl_seconds: int) -> None:
    ensure_schema()
    now = time.time()
    with get_connection() as (conn, pg):
        conn.execute(_ph("DELETE FROM sessions WHERE expires_at <= ?", pg), (now,))
        conn.execute(
            _ph(
                "INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                pg,
            ),
            (token, user_id, now + ttl_seconds, now),
        )


def get_session_user(token: str) -> dict | None:
    ensure_schema()
    now = time.time()
    with get_connection() as (conn, pg):
        row = conn.execute(
            _ph(
                """
                SELECT u.*
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ? AND s.expires_at > ?
                """,
                pg,
            ),
            (token, now),
        ).fetchone()
        if not row:
            conn.execute(
                _ph("DELETE FROM sessions WHERE token = ? AND expires_at <= ?", pg),
                (token, now),
            )
            return None
    return dict(row)


def delete_session(token: str) -> None:
    ensure_schema()
    with get_connection() as (conn, pg):
        conn.execute(_ph("DELETE FROM sessions WHERE token = ?", pg), (token,))


def load_store_state(user_id: str) -> dict | None:
    ensure_schema()
    with get_connection() as (conn, pg):
        settings_row = conn.execute(
            _ph("SELECT * FROM store_settings WHERE user_id = ?", pg), (user_id,)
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
                _ph("SELECT * FROM products WHERE user_id = ? ORDER BY sort_order ASC, id ASC", pg),
                (user_id,),
            ).fetchall()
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
                _ph("SELECT * FROM customers WHERE user_id = ? ORDER BY sort_order ASC, id ASC", pg),
                (user_id,),
            ).fetchall()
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
                _ph("SELECT * FROM suppliers WHERE user_id = ? ORDER BY sort_order ASC, id ASC", pg),
                (user_id,),
            ).fetchall()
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
                _ph("SELECT * FROM purchase_orders WHERE user_id = ? ORDER BY sort_order ASC, id ASC", pg),
                (user_id,),
            ).fetchall()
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
                _ph("SELECT * FROM sales WHERE user_id = ? ORDER BY sort_order ASC, id ASC", pg),
                (user_id,),
            ).fetchall()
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
                _ph("SELECT * FROM notifications WHERE user_id = ? ORDER BY sort_order ASC, id ASC", pg),
                (user_id,),
            ).fetchall()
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
                _ph("SELECT * FROM copilot_history WHERE user_id = ? ORDER BY seq ASC", pg),
                (user_id,),
            ).fetchall()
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


def _executemany(conn, pg: bool, sql: str, rows: list[tuple]) -> None:
    if not rows:
        return
    q = _ph(sql, pg)
    if pg:
        with conn.cursor() as cur:
            cur.executemany(q, rows)
    else:
        conn.executemany(q, rows)


def save_store_state(user_id: str, state: dict) -> None:
    ensure_schema()
    s = state.get("settings", {})
    with get_connection() as (conn, pg):
        conn.execute(
            _ph(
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
                pg,
            ),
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
            conn.execute(_ph(f"DELETE FROM {table} WHERE user_id = ?", pg), (user_id,))

        _executemany(
            conn,
            pg,
            """
            INSERT INTO products (
                id, user_id, sort_order, name, sku, category, cost_price, price,
                stock, min_stock, daily_velocity, supplier_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(p["id"]),
                    user_id,
                    idx,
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
                for idx, p in enumerate(state.get("products", []))
            ],
        )

        _executemany(
            conn,
            pg,
            """
            INSERT INTO customers (
                id, user_id, sort_order, name, phone, khata_balance, total_spent, loyalty_points, last_visit
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(c["id"]),
                    user_id,
                    idx,
                    str(c["name"]),
                    str(c.get("phone", "—")),
                    float(c.get("khataBalance", 0)),
                    float(c.get("totalSpent", 0)),
                    int(c.get("loyaltyPoints", 0)),
                    str(c.get("lastVisit", "")),
                )
                for idx, c in enumerate(state.get("customers", []))
            ],
        )

        _executemany(
            conn,
            pg,
            """
            INSERT INTO suppliers (
                id, user_id, sort_order, name, contact, phone, category, lead_time_days
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(sup["id"]),
                    user_id,
                    idx,
                    str(sup["name"]),
                    str(sup.get("contact", "")),
                    str(sup.get("phone", "")),
                    str(sup.get("category", "")),
                    int(sup.get("leadTimeDays", 1)),
                )
                for idx, sup in enumerate(state.get("suppliers", []))
            ],
        )

        _executemany(
            conn,
            pg,
            """
            INSERT INTO purchase_orders (
                id, user_id, sort_order, supplier_id, items_json, total_cost, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(po["id"]),
                    user_id,
                    idx,
                    str(po.get("supplierId", "")),
                    json.dumps(po.get("items", [])),
                    float(po.get("totalCost", 0)),
                    str(po.get("status", "Ordered")),
                    str(po.get("createdAt", "")),
                )
                for idx, po in enumerate(state.get("purchaseOrders", []))
            ],
        )

        _executemany(
            conn,
            pg,
            """
            INSERT INTO sales (
                id, user_id, sort_order, customer_id, customer_name, items_json, subtotal,
                discount_percent, discount_amount, tax_amount, total, profit,
                payment_method, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(sale["id"]),
                    user_id,
                    idx,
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
                for idx, sale in enumerate(state.get("sales", []))
            ],
        )

        _executemany(
            conn,
            pg,
            """
            INSERT INTO notifications (
                id, user_id, sort_order, title, body, severity, read, target_view
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    str(n["id"]),
                    user_id,
                    idx,
                    str(n["title"]),
                    str(n["body"]),
                    str(n.get("severity", "warn")),
                    1 if n.get("read") else 0,
                    str(n.get("targetView", "dashboard")),
                )
                for idx, n in enumerate(state.get("notifications", []))
            ],
        )

        _executemany(
            conn,
            pg,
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
    ensure_schema()
    with get_connection() as (conn, pg):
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
            conn.execute(_ph(f"DELETE FROM {table} WHERE user_id = ?", pg), (user_id,))
