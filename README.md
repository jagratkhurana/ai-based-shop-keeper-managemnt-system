# ShopPulse AI — AI-Based Shopkeeper Management System

A full-featured AI-powered shopkeeper & retail store management platform with strict email/password authentication, PostgreSQL/SQLite persistence, and browser security protections.

## Features
- **Authentication & Isolation**: Strict registered-only email/password accounts (`PBKDF2-HMAC-SHA256` salted hashes + `HttpOnly` session cookies) with per-user isolated store data.
- **Dashboard & AI Daily Briefing**: Live KPIs, interactive 7/14-day Revenue & Profit SVG chart, urgent stockout alerts, and invoice history.
- **Smart POS & Billing**: Fast item search, category filters, basket quantity controls, AI smart basket upsells, discounts, tax/GST toggle, Cash/UPI/Card/Khata payments, automatic inventory deduction, and digital receipts.
- **Inventory & AI Forecast**: Stockout ETA prediction based on daily sales velocity, AI Price Optimizer, `+10` quick restock, add/edit/delete products, and CSV export.
- **AI Shop Copilot**: Interactive assistant connected to live inventory, margins, Khata dues, and supplier reorders with one-click actions.
- **Customers & Khata Ledger**: Digital credit tracking, payment settlement modal, reminder drafts, loyalty points, and customer bill history.
- **Suppliers & Purchase Orders**: One-click AI purchase orders and automated stock replenishment when marking POs as received.
- **Analytics & Reports**: Date-range filtering, payment method breakdown, top sellers, CSV export, and Daily Z-Report.
- **Store Settings & Security Shield**: Currency switching (`₹`, `$`, `€`, `£`), tax rate configuration, light/dark theme toggle, JSON backup export, anti-copy/paste, and screenshot deterrence.

---

## Local Development
Runs with zero external packages using Python's built-in `http.server` and `sqlite3` (`data/shoppulse.db`):

```powershell
python server.py
```

Open `http://127.0.0.1:5173/` in your browser.
*(Optionally set `DATABASE_URL` locally to test against PostgreSQL.)*

---

## Deploying to Vercel + Managed PostgreSQL (Neon)

### 1. Create a PostgreSQL Database (Neon)
1. Go to [Neon](https://neon.tech/) (or use **Storage → Create Database → Neon Postgres** inside the Vercel Dashboard) and create a project.
2. Copy the **Pooled Connection String** (it starts with `postgresql://...` and includes `sslmode=require`).

### 2. Configure Vercel Project Settings
In **Vercel → Project Settings**:
- **Framework Preset:** `Other`
- **Root Directory:** `./` (leave default)
- **Build Command:** *(leave empty)*
- **Output Directory:** *(leave empty)*

### 3. Add Required Environment Variables
In **Vercel → Project Settings → Environment Variables**, add:
- `DATABASE_URL` = `postgresql://USER:PASSWORD@HOST/DBNAME?sslmode=require` *(apply to Production, Preview, and Development)*

### 4. Deploy & Verify
1. Push your `main` branch to GitHub — Vercel automatically builds static assets + `api/index.py`.
2. Visit `https://<your-vercel-domain>/api/health` and verify it returns:
   ```json
   {"app": "ShopPulse AI", "connected": true, "database": "postgresql", "status": "ok"}
   ```
3. Open `https://<your-vercel-domain>/`, click **Create Account**, and sign in. Database tables are created automatically on the first request (`ensure_schema()`).
