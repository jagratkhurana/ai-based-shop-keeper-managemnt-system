import { createInitialState } from "./data.js";
import {
  askShopCopilot,
  formatMoney,
  generateAiBriefingSummary,
  getPosCartUpsells,
  getProductAnalytics,
  getStoreInsights,
} from "./ai-engine.js";
import { initSecurityShield } from "./security.js";

const STORAGE_PREFIX = "shoppulse_ai_state_v1";

const VIEW_META = {
  dashboard: { title: "Dashboard", subtitle: "Real-time store overview & AI recommendations" },
  pos: { title: "Smart POS & Billing", subtitle: "Fast checkout with AI basket upsells & instant receipts" },
  inventory: { title: "Inventory & AI Forecast", subtitle: "Track stock velocity, predict stockouts & optimize margins" },
  copilot: { title: "AI Shop Copilot", subtitle: "Ask questions about stock, profit, Khata dues & suppliers" },
  customers: { title: "Customers & Khata", subtitle: "Manage customer loyalty & digital credit (udhaar) ledger" },
  suppliers: { title: "Suppliers & Orders", subtitle: "AI reorder suggestions & purchase order fulfillment" },
  reports: { title: "Analytics & Reports", subtitle: "Revenue trends, category mix & exportable business reports" },
  settings: { title: "Store Settings", subtitle: "Configure store profile, currency, tax & data backups" },
};

let currentUser = null;
let securityShield = null;
let state = createInitialState();
let currentView = "dashboard";

// Transient UI state
const ui = {
  posSearch: "",
  posCategory: "All",
  cart: [],
  posCustomerId: "c-walkin",
  posDiscount: 0,
  posApplyTax: true,
  posPaymentMethod: "UPI",
  invSearch: "",
  invCategory: "All",
  invStatus: "All",
  custSearch: "",
  custOnlyDue: false,
  chartRange: "7d",
  reportRange: "7d",
};

function getStorageKey() {
  return currentUser ? `${STORAGE_PREFIX}_${currentUser.id}` : STORAGE_PREFIX;
}

function loadLocalState() {
  try {
    const raw = localStorage.getItem(getStorageKey());
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // Fallback to initial state
  }
  const initial = createInitialState();
  if (currentUser) {
    initial.settings.storeName = currentUser.storeName || initial.settings.storeName;
    initial.settings.ownerName = currentUser.fullName || initial.settings.ownerName;
  }
  return initial;
}

async function loadStoreForCurrentUser() {
  state = loadLocalState();
  try {
    const res = await fetch("/api/state");
    if (res.ok) {
      const data = await res.json();
      if (data.exists && data.state) {
        state = data.state;
        localStorage.setItem(getStorageKey(), JSON.stringify(state));
      } else {
        saveState();
      }
    }
  } catch {
    // Fallback to localStorage
  }
  applyTheme();
  renderAll();
}

function saveState() {
  if (!currentUser) return;
  try {
    localStorage.setItem(getStorageKey(), JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
  fetch("/api/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state),
  }).catch(() => {});
}

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatSimpleMarkdown(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/\n/g, "<br>");
}

function showToast(message, type = "info") {
  const stack = document.getElementById("toastStack");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3200);
}

function applyTheme() {
  const theme = state.settings.theme || "light";
  document.documentElement.setAttribute("data-theme", theme);
  const btn = document.getElementById("themeToggleBtn");
  if (btn) btn.textContent = theme === "dark" ? "☀️" : "🌙";
}

function openModal({ title, bodyHtml, footerHtml, onMount }) {
  const overlay = document.getElementById("modalOverlay");
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = bodyHtml;
  document.getElementById("modalFooter").innerHTML = footerHtml || "";
  overlay.classList.remove("hidden");
  if (typeof onMount === "function") onMount();
}

function closeModal() {
  document.getElementById("modalOverlay").classList.add("hidden");
}

function navigateTo(view) {
  if (!VIEW_META[view]) return;
  currentView = view;
  closeMobileSidebar();
  renderAll();
}

function openMobileSidebar() {
  document.getElementById("sidebar").classList.add("open");
  document.getElementById("sidebarBackdrop").classList.remove("hidden");
}

function closeMobileSidebar() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebarBackdrop").classList.add("hidden");
}

function updateShellBadges() {
  const insights = getStoreInsights(state);
  document.getElementById("sidebarStoreName").textContent = state.settings.storeName;
  document.getElementById("ownerNameTop").textContent = state.settings.ownerName;
  document.getElementById("storePlanTop").textContent = "Registered Store";
  const initials = state.settings.ownerName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
  document.getElementById("ownerAvatar").textContent = initials || "SP";

  const lowBadge = document.getElementById("navLowStockBadge");
  if (insights.urgentReorders.length > 0) {
    lowBadge.textContent = insights.urgentReorders.length;
    lowBadge.classList.remove("hidden");
  } else {
    lowBadge.classList.add("hidden");
  }

  const cartQty = ui.cart.reduce((s, item) => s + item.qty, 0);
  const cartBadge = document.getElementById("navCartBadge");
  if (cartQty > 0) {
    cartBadge.textContent = cartQty;
    cartBadge.classList.remove("hidden");
  } else {
    cartBadge.classList.add("hidden");
  }

  document.getElementById("aiAlertCountText").textContent =
    insights.urgentReorders.length > 0
      ? `${insights.urgentReorders.length} urgent stock alerts`
      : "All stock levels healthy";

  const unreadCount = state.notifications.filter((n) => !n.read).length;
  const notifBadge = document.getElementById("notifBadge");
  if (unreadCount > 0) {
    notifBadge.textContent = unreadCount;
    notifBadge.classList.remove("hidden");
  } else {
    notifBadge.classList.add("hidden");
  }

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === currentView);
  });

  const meta = VIEW_META[currentView];
  document.getElementById("pageTitle").textContent = meta.title;
  document.getElementById("pageSubtitle").textContent = meta.subtitle;

  renderNotificationsDropdown();
}

function renderNotificationsDropdown() {
  const list = document.getElementById("notifList");
  if (!state.notifications.length) {
    list.innerHTML = `<div class="notif-item"><span class="card-sub">No active alerts.</span></div>`;
    return;
  }
  list.innerHTML = state.notifications
    .map(
      (n) => `
      <div class="notif-item ${n.read ? "" : "unread"}">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
          <strong style="font-size:0.83rem;">${escapeHtml(n.title)}</strong>
          <span class="badge ${n.severity === "danger" ? "badge-danger" : "badge-warn"}">${n.severity === "danger" ? "Urgent" : "Alert"}</span>
        </div>
        <div style="font-size:0.78rem;color:var(--text-muted);">${escapeHtml(n.body)}</div>
        <div style="margin-top:4px;">
          <button class="link-btn notif-go-btn" data-id="${escapeHtml(n.id)}" data-view="${escapeHtml(n.targetView || "dashboard")}" type="button">Open section →</button>
        </div>
      </div>`
    )
    .join("");

  list.querySelectorAll(".notif-go-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const notif = state.notifications.find((x) => x.id === btn.dataset.id);
      if (notif) notif.read = true;
      saveState();
      document.getElementById("notifDropdown").classList.add("hidden");
      navigateTo(btn.dataset.view);
    });
  });
}

function renderAll() {
  updateShellBadges();
  const main = document.getElementById("appMain");

  switch (currentView) {
    case "dashboard":
      renderDashboard(main);
      break;
    case "pos":
      renderPos(main);
      break;
    case "inventory":
      renderInventory(main);
      break;
    case "copilot":
      renderCopilot(main);
      break;
    case "customers":
      renderCustomers(main);
      break;
    case "suppliers":
      renderSuppliers(main);
      break;
    case "reports":
      renderReports(main);
      break;
    case "settings":
      renderSettings(main);
      break;
  }
}

/* ==================== SVG CHART HELPER ==================== */
function buildRevenueChartSvg(sales, daysCount = 7, currency = "₹") {
  const buckets = [];
  const today = new Date();
  for (let i = daysCount - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = d.toDateString();
    const label = d.toLocaleDateString("en-US", { weekday: "short" });
    const daySales = sales.filter((s) => new Date(s.createdAt).toDateString() === key);
    const revenue = daySales.reduce((sum, s) => sum + s.total, 0);
    const profit = daySales.reduce((sum, s) => sum + s.profit, 0);
    buckets.push({ label, revenue, profit });
  }

  const maxVal = Math.max(...buckets.map((b) => b.revenue), 500);
  const w = 640;
  const h = 215;
  const padL = 16;
  const padR = 16;
  const padT = 22;
  const padB = 34;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const step = innerW / buckets.length;
  const barW = Math.min(34, step * 0.45);

  const bars = buckets
    .map((b, i) => {
      const x = padL + i * step + (step - barW) / 2;
      const revH = Math.max(4, (b.revenue / maxVal) * innerH);
      const profH = Math.max(2, (b.profit / maxVal) * innerH);
      const yRev = padT + innerH - revH;
      const yProf = padT + innerH - profH;
      return `
        <g>
          <rect x="${x}" y="${yRev}" width="${barW}" height="${revH}" rx="6" fill="var(--primary)" opacity="0.88">
            <title>${b.label}: Revenue ${formatMoney(b.revenue, currency)} | Profit ${formatMoney(b.profit, currency)}</title>
          </rect>
          <rect x="${x + barW * 0.2}" y="${yProf}" width="${barW * 0.6}" height="${profH}" rx="4" fill="var(--accent)"></rect>
          <text x="${x + barW / 2}" y="${h - 12}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${b.label}</text>
          <text x="${x + barW / 2}" y="${Math.max(12, yRev - 5)}" text-anchor="middle" font-size="10" font-weight="700" fill="var(--text)">${b.revenue > 0 ? formatMoney(Math.round(b.revenue), currency) : "0"}</text>
        </g>`;
    })
    .join("");

  return `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="215" role="img" aria-label="Revenue and Profit Chart">
      <line x1="${padL}" y1="${padT + innerH}" x2="${w - padR}" y2="${padT + innerH}" stroke="var(--border)" stroke-width="1"/>
      ${bars}
    </svg>`;
}

/* ==================== 1. DASHBOARD VIEW ==================== */
function renderDashboard(main) {
  const cur = state.settings.currency;
  const insights = getStoreInsights(state);
  const totalRev = state.sales.reduce((s, x) => s + x.total, 0);
  const totalProfit = state.sales.reduce((s, x) => s + x.profit, 0);
  const avgMargin = totalRev > 0 ? ((totalProfit / totalRev) * 100).toFixed(1) : "0.0";
  const inventoryCostVal = state.products.reduce((s, p) => s + p.costPrice * p.stock, 0);

  main.innerHTML = `
    <section class="ai-briefing-banner">
      <div>
        <h2>✨ AI Daily Store Briefing</h2>
        <p>${escapeHtml(generateAiBriefingSummary(state))}</p>
      </div>
      <div class="ai-banner-actions">
        <button id="dashAskAiBtn" class="btn btn-white" type="button">Ask AI Copilot</button>
        <button id="dashRestockPlanBtn" class="btn btn-outline-white" type="button">Restock Plan</button>
      </div>
    </section>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-top"><span>Total Revenue</span><span>💰</span></div>
        <div class="kpi-value tabular">${formatMoney(totalRev, cur)}</div>
        <div class="kpi-trend trend-up">${state.sales.length} completed invoices</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Gross Profit</span><span>📈</span></div>
        <div class="kpi-value tabular">${formatMoney(totalProfit, cur)}</div>
        <div class="kpi-trend trend-up">${avgMargin}% average net margin</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Low / Out-of-Stock</span><span>⚠️</span></div>
        <div class="kpi-value tabular">${insights.urgentReorders.length}</div>
        <div class="kpi-trend ${insights.urgentReorders.length ? "trend-warn" : "trend-up"}">
          ${insights.urgentReorders.length ? "Action needed within 48h" : "Inventory healthy"}
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-top"><span>Customer Khata Dues</span><span>📒</span></div>
        <div class="kpi-value tabular">${formatMoney(insights.totalKhata, cur)}</div>
        <div class="kpi-trend">${insights.pendingCustomers.length} customers • Stock cost ${formatMoney(inventoryCostVal, cur)}</div>
      </div>
    </section>

    <section class="grid-2">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Revenue &amp; Profit Velocity</h2>
            <p class="card-sub">Indigo = Revenue • Cyan = Gross Profit</p>
          </div>
          <div class="chip-row">
            <button class="chip ${ui.chartRange === "7d" ? "active" : ""}" data-chart-range="7d" type="button">7 Days</button>
            <button class="chip ${ui.chartRange === "14d" ? "active" : ""}" data-chart-range="14d" type="button">14 Days</button>
          </div>
        </div>
        <div class="chart-box">
          ${buildRevenueChartSvg(state.sales, ui.chartRange === "14d" ? 14 : 7, cur)}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">AI Urgent Restock Alerts</h2>
            <p class="card-sub">Predicted days remaining at current sales speed</p>
          </div>
          <button id="dashGoInvBtn" class="link-btn" type="button">View all →</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Product</th><th>Stock</th><th>AI ETA</th><th>Action</th></tr>
            </thead>
            <tbody>
              ${
                insights.urgentReorders.length
                  ? insights.urgentReorders
                      .slice(0, 5)
                      .map(
                        (item) => `
                  <tr>
                    <td><strong>${escapeHtml(item.product.name)}</strong></td>
                    <td class="tabular">${item.product.stock}</td>
                    <td><span class="badge ${item.daysLeft <= 1 ? "badge-danger" : "badge-warn"}">${item.daysLeft === 0 ? "Out" : `${item.daysLeft}d`}</span></td>
                    <td><button class="btn btn-sm btn-secondary quick-po-btn" data-pid="${escapeHtml(item.product.id)}" type="button">Reorder +${item.recommendedReorderQty}</button></td>
                  </tr>`
                      )
                      .join("")
                  : `<tr><td colspan="4" style="color:var(--text-muted);">No urgent stock alerts right now.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Recent Store Invoices</h2>
          <p class="card-sub">Click any invoice receipt to print or inspect line items</p>
        </div>
        <button id="dashOpenPosBtn" class="btn btn-primary btn-sm" type="button">+ New POS Bill</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Invoice</th><th>Customer</th><th>Items</th><th>Method</th><th>Total</th><th>Profit</th><th>Receipt</th></tr>
          </thead>
          <tbody>
            ${state.sales
              .slice(0, 6)
              .map(
                (sale) => `
              <tr>
                <td><strong>${escapeHtml(sale.id)}</strong></td>
                <td>${escapeHtml(sale.customerName)}</td>
                <td>${sale.items.reduce((s, i) => s + i.qty, 0)} items</td>
                <td><span class="badge badge-primary">${escapeHtml(sale.paymentMethod)}</span></td>
                <td class="tabular"><strong>${formatMoney(sale.total, cur)}</strong></td>
                <td class="tabular trend-up">+${formatMoney(sale.profit, cur)}</td>
                <td><button class="btn btn-sm btn-ghost view-receipt-btn" data-sale-id="${escapeHtml(sale.id)}" type="button">Receipt</button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;

  document.getElementById("dashAskAiBtn").addEventListener("click", () => navigateTo("copilot"));
  document.getElementById("dashRestockPlanBtn").addEventListener("click", () => navigateTo("suppliers"));
  document.getElementById("dashGoInvBtn").addEventListener("click", () => navigateTo("inventory"));
  document.getElementById("dashOpenPosBtn").addEventListener("click", () => navigateTo("pos"));

  main.querySelectorAll("[data-chart-range]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.chartRange = btn.dataset.chartRange;
      renderDashboard(main);
    });
  });

  main.querySelectorAll(".quick-po-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      createPurchaseOrderForProduct(btn.dataset.pid);
    });
  });

  main.querySelectorAll(".view-receipt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sale = state.sales.find((s) => s.id === btn.dataset.saleId);
      if (sale) openReceiptModal(sale);
    });
  });
}

/* ==================== 2. SMART POS VIEW ==================== */
function renderPos(main) {
  const cur = state.settings.currency;
  const categories = ["All", ...new Set(state.products.map((p) => p.category))];

  const filtered = state.products.filter((p) => {
    const matchCat = ui.posCategory === "All" || p.category === ui.posCategory;
    const q = ui.posSearch.toLowerCase().trim();
    const matchQ = !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  const subtotal = ui.cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const discountPct = Math.max(0, Math.min(50, Number(ui.posDiscount || 0)));
  const discountAmt = subtotal * (discountPct / 100);
  const taxable = subtotal - discountAmt;
  const taxRate = ui.posApplyTax ? Number(state.settings.taxRate || 0) : 0;
  const taxAmt = taxable * (taxRate / 100);
  const total = taxable + taxAmt;
  const upsells = getPosCartUpsells(ui.cart, state.products);

  main.innerHTML = `
    <div class="pos-layout">
      <section class="card">
        <div class="toolbar">
          <input id="posSearchInput" class="input" style="max-width:300px;" type="search" placeholder="Scan SKU or search item..." value="${escapeHtml(ui.posSearch)}" />
          <div class="chip-row">
            ${categories
              .map(
                (cat) =>
                  `<button class="chip pos-cat-btn ${ui.posCategory === cat ? "active" : ""}" data-cat="${escapeHtml(cat)}" type="button">${escapeHtml(cat)}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="product-grid">
          ${filtered
            .map((p) => {
              const out = p.stock <= 0;
              return `
                <button class="pos-product-card" data-pid="${escapeHtml(p.id)}" type="button" ${out ? "disabled" : ""}>
                  <div class="pos-card-top">
                    <span>${escapeHtml(p.category)}</span>
                    <span class="badge ${out ? "badge-danger" : p.stock <= p.minStock ? "badge-warn" : "badge-success"}">${out ? "Out" : `${p.stock} left`}</span>
                  </div>
                  <div class="pos-card-name">${escapeHtml(p.name)}</div>
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-top:auto;">
                    <span class="pos-card-price tabular">${formatMoney(p.price, cur)}</span>
                    <small style="color:var(--text-muted);">${escapeHtml(p.sku)}</small>
                  </div>
                </button>`;
            })
            .join("")}
        </div>
      </section>

      <aside class="card cart-panel">
        <div class="card-header" style="margin-bottom:4px;">
          <div>
            <h2 class="card-title">Current Bill</h2>
            <p class="card-sub">${ui.cart.reduce((s, i) => s + i.qty, 0)} items in basket</p>
          </div>
          <button id="posClearCartBtn" class="btn btn-sm btn-ghost" type="button">Clear</button>
        </div>

        <div class="form-field">
          <label for="posCustomerSelect">Customer</label>
          <select id="posCustomerSelect" class="select">
            ${state.customers
              .map(
                (c) =>
                  `<option value="${escapeHtml(c.id)}" ${ui.posCustomerId === c.id ? "selected" : ""}>${escapeHtml(c.name)}${c.khataBalance > 0 ? ` (Due: ${formatMoney(c.khataBalance, cur)})` : ""}</option>`
              )
              .join("")}
          </select>
        </div>

        <div class="cart-items">
          ${
            ui.cart.length
              ? ui.cart
                  .map(
                    (item) => `
                <div class="cart-item">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;font-size:0.84rem;">${escapeHtml(item.name)}</div>
                    <div style="font-size:0.75rem;color:var(--text-muted);">${formatMoney(item.price, cur)} each</div>
                  </div>
                  <div class="qty-stepper">
                    <button class="qty-btn pos-qty-dec" data-pid="${escapeHtml(item.productId)}" type="button">−</button>
                    <span class="tabular" style="min-width:20px;text-align:center;font-weight:700;">${item.qty}</span>
                    <button class="qty-btn pos-qty-inc" data-pid="${escapeHtml(item.productId)}" type="button">+</button>
                    <button class="qty-btn pos-qty-del" data-pid="${escapeHtml(item.productId)}" type="button" title="Remove">✕</button>
                  </div>
                </div>`
                  )
                  .join("")
              : `<div style="padding:20px;text-align:center;color:var(--text-muted);border:1px dashed var(--border);border-radius:10px;">Tap any product card on the left to add items to the bill.</div>`
          }
        </div>

        ${
          upsells.length
            ? `
          <div class="ai-upsell-box">
            <div style="font-size:0.78rem;font-weight:800;color:var(--primary);">✨ AI Smart Basket Upsells</div>
            ${upsells
              .map(
                (u) => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:0.8rem;">
                <div>
                  <strong>${escapeHtml(u.product.name)}</strong>
                  <div style="font-size:0.72rem;color:var(--text-muted);">${escapeHtml(u.reason)} • ${formatMoney(u.product.price, cur)}</div>
                </div>
                <button class="btn btn-sm btn-primary pos-upsell-add" data-pid="${escapeHtml(u.product.id)}" type="button">+ Add</button>
              </div>`
              )
              .join("")}
          </div>`
            : ""
        }

        <div class="form-grid">
          <div class="form-field">
            <label for="posDiscountInput">Discount (%)</label>
            <input id="posDiscountInput" class="input" type="number" min="0" max="50" value="${discountPct}" />
          </div>
          <div class="form-field" style="justify-content:flex-end;">
            <label style="display:flex;align-items:center;gap:7px;cursor:pointer;padding-bottom:8px;">
              <input id="posTaxCheckbox" type="checkbox" ${ui.posApplyTax ? "checked" : ""} />
              <span>Apply ${state.settings.taxRate}% Tax</span>
            </label>
          </div>
        </div>

        <div>
          <label style="font-size:0.78rem;font-weight:600;color:var(--text-muted);display:block;margin-bottom:6px;">Payment Method</label>
          <div class="pay-methods">
            ${["UPI", "Cash", "Card", "Credit"]
              .map(
                (m) =>
                  `<button class="pay-btn ${ui.posPaymentMethod === m ? "active" : ""}" data-method="${m}" type="button">${m === "Credit" ? "Khata" : m}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="summary-lines tabular">
          <div class="summary-row"><span>Subtotal</span><span>${formatMoney(subtotal, cur)}</span></div>
          ${discountAmt > 0 ? `<div class="summary-row trend-up"><span>Discount (${discountPct}%)</span><span>−${formatMoney(discountAmt, cur)}</span></div>` : ""}
          <div class="summary-row"><span>Tax (${taxRate}%)</span><span>${formatMoney(taxAmt, cur)}</span></div>
          <div class="summary-row summary-total"><span>Grand Total</span><span>${formatMoney(total, cur)}</span></div>
        </div>

        <button id="posCheckoutBtn" class="btn btn-success btn-full" type="button">Complete Sale &amp; Print Receipt</button>
      </aside>
    </div>
  `;

  const searchInput = document.getElementById("posSearchInput");
  searchInput.addEventListener("input", (e) => {
    ui.posSearch = e.target.value;
    renderPos(main);
    const next = document.getElementById("posSearchInput");
    next.focus();
    next.setSelectionRange(next.value.length, next.value.length);
  });

  main.querySelectorAll(".pos-cat-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.posCategory = btn.dataset.cat;
      renderPos(main);
    });
  });

  main.querySelectorAll(".pos-product-card, .pos-upsell-add").forEach((btn) => {
    btn.addEventListener("click", () => addToCart(btn.dataset.pid));
  });

  document.getElementById("posClearCartBtn").addEventListener("click", () => {
    ui.cart = [];
    updateShellBadges();
    renderPos(main);
  });

  document.getElementById("posCustomerSelect").addEventListener("change", (e) => {
    ui.posCustomerId = e.target.value;
  });

  main.querySelectorAll(".pos-qty-inc").forEach((btn) => {
    btn.addEventListener("click", () => addToCart(btn.dataset.pid));
  });
  main.querySelectorAll(".pos-qty-dec").forEach((btn) => {
    btn.addEventListener("click", () => changeCartQty(btn.dataset.pid, -1));
  });
  main.querySelectorAll(".pos-qty-del").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.cart = ui.cart.filter((i) => i.productId !== btn.dataset.pid);
      updateShellBadges();
      renderPos(main);
    });
  });

  document.getElementById("posDiscountInput").addEventListener("change", (e) => {
    ui.posDiscount = Math.max(0, Math.min(50, Number(e.target.value || 0)));
    renderPos(main);
  });

  document.getElementById("posTaxCheckbox").addEventListener("change", (e) => {
    ui.posApplyTax = e.target.checked;
    renderPos(main);
  });

  main.querySelectorAll(".pay-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.posPaymentMethod = btn.dataset.method;
      renderPos(main);
    });
  });

  document.getElementById("posCheckoutBtn").addEventListener("click", completePosCheckout);
}

function addToCart(productId) {
  const product = state.products.find((p) => p.id === productId);
  if (!product || product.stock <= 0) {
    showToast("This item is out of stock.", "warn");
    return;
  }
  const existing = ui.cart.find((i) => i.productId === productId);
  if (existing) {
    if (existing.qty >= product.stock) {
      showToast(`Only ${product.stock} units available in stock.`, "warn");
      return;
    }
    existing.qty += 1;
  } else {
    ui.cart.push({
      productId: product.id,
      name: product.name,
      price: product.price,
      costPrice: product.costPrice,
      qty: 1,
    });
  }
  updateShellBadges();
  if (currentView === "pos") renderPos(document.getElementById("appMain"));
}

function changeCartQty(productId, delta) {
  const idx = ui.cart.findIndex((i) => i.productId === productId);
  if (idx === -1) return;
  ui.cart[idx].qty += delta;
  if (ui.cart[idx].qty <= 0) ui.cart.splice(idx, 1);
  updateShellBadges();
  if (currentView === "pos") renderPos(document.getElementById("appMain"));
}

function completePosCheckout() {
  if (!ui.cart.length) {
    showToast("Add at least one item to the bill before checkout.", "warn");
    return;
  }
  if (ui.posPaymentMethod === "Credit" && ui.posCustomerId === "c-walkin") {
    showToast("Please select a named customer to record a Khata (credit) sale.", "warn");
    return;
  }

  const subtotal = ui.cart.reduce((s, i) => s + i.price * i.qty, 0);
  const discountPct = Math.max(0, Math.min(50, Number(ui.posDiscount || 0)));
  const discountAmount = Number((subtotal * (discountPct / 100)).toFixed(2));
  const taxable = subtotal - discountAmount;
  const taxRate = ui.posApplyTax ? Number(state.settings.taxRate || 0) : 0;
  const taxAmount = Number((taxable * (taxRate / 100)).toFixed(2));
  const total = Number((taxable + taxAmount).toFixed(2));
  const costSum = ui.cart.reduce((s, i) => s + i.costPrice * i.qty, 0);
  const profit = Number((taxable - costSum).toFixed(2));

  // Deduct stock
  for (const item of ui.cart) {
    const prod = state.products.find((p) => p.id === item.productId);
    if (prod) {
      prod.stock = Math.max(0, prod.stock - item.qty);
    }
  }

  const customer = state.customers.find((c) => c.id === ui.posCustomerId) || state.customers[0];
  customer.totalSpent = Number((customer.totalSpent + total).toFixed(2));
  customer.loyaltyPoints += Math.floor(total / 25);
  customer.lastVisit = new Date().toISOString();
  if (ui.posPaymentMethod === "Credit") {
    customer.khataBalance = Number((customer.khataBalance + total).toFixed(2));
  }

  const sale = {
    id: `INV-${9002 + state.sales.length}`,
    customerId: customer.id,
    customerName: customer.name,
    items: ui.cart.map((i) => ({ ...i })),
    subtotal,
    discountPercent: discountPct,
    discountAmount,
    taxAmount,
    total,
    profit,
    paymentMethod: ui.posPaymentMethod,
    createdAt: new Date().toISOString(),
  };

  state.sales.unshift(sale);
  ui.cart = [];
  ui.posDiscount = 0;
  saveState();
  renderAll();
  showToast(`Invoice ${sale.id} completed (${formatMoney(total, state.settings.currency)})!`, "success");
  openReceiptModal(sale);
}

function openReceiptModal(sale) {
  const cur = state.settings.currency;
  const itemsHtml = sale.items
    .map(
      (i) =>
        `<div style="display:flex;justify-content:space-between;gap:10px;margin:4px 0;">
          <span>${escapeHtml(i.name)} × ${i.qty}</span>
          <span>${formatMoney(i.price * i.qty, cur)}</span>
        </div>`
    )
    .join("");

  openModal({
    title: `Digital Receipt — ${sale.id}`,
    bodyHtml: `
      <div class="receipt-box">
        <div style="text-align:center;margin-bottom:10px;">
          <strong style="font-size:1.05rem;">${escapeHtml(state.settings.storeName)}</strong><br/>
          <span>Owner: ${escapeHtml(state.settings.ownerName)}</span><br/>
          <span>Invoice: ${escapeHtml(sale.id)} | ${new Date(sale.createdAt).toLocaleString()}</span>
        </div>
        <hr style="border:none;border-top:1px dashed #94a3b8;"/>
        <div>Customer: ${escapeHtml(sale.customerName)}</div>
        <div>Payment: ${escapeHtml(sale.paymentMethod)}</div>
        <hr style="border:none;border-top:1px dashed #94a3b8;"/>
        ${itemsHtml}
        <hr style="border:none;border-top:1px dashed #94a3b8;"/>
        <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><span>${formatMoney(sale.subtotal, cur)}</span></div>
        ${sale.discountAmount > 0 ? `<div style="display:flex;justify-content:space-between;"><span>Discount (${sale.discountPercent}%)</span><span>-${formatMoney(sale.discountAmount, cur)}</span></div>` : ""}
        <div style="display:flex;justify-content:space-between;"><span>Tax</span><span>${formatMoney(sale.taxAmount, cur)}</span></div>
        <div style="display:flex;justify-content:space-between;font-weight:800;font-size:1rem;margin-top:6px;">
          <span>TOTAL PAID</span><span>${formatMoney(sale.total, cur)}</span>
        </div>
        <div style="text-align:center;margin-top:14px;font-size:0.78rem;">Thank you for shopping with us!</div>
      </div>
    `,
    footerHtml: `
      <button id="modalPrintReceiptBtn" class="btn btn-secondary" type="button">🔒 Print Locked</button>
      <button id="modalDoneReceiptBtn" class="btn btn-primary" type="button">Done</button>
    `,
    onMount: () => {
      document.getElementById("modalPrintReceiptBtn").addEventListener("click", () => {
        showToast("Printing is disabled by Store Security Policy. Invoice saved digitally.", "warn");
      });
      document.getElementById("modalDoneReceiptBtn").addEventListener("click", closeModal);
    },
  });
}

/* ==================== 3. INVENTORY & FORECAST VIEW ==================== */
function renderInventory(main) {
  const cur = state.settings.currency;
  const categories = ["All", ...new Set(state.products.map((p) => p.category))];

  const filtered = state.products.filter((p) => {
    const a = getProductAnalytics(p);
    const matchCat = ui.invCategory === "All" || p.category === ui.invCategory;
    const matchStatus = ui.invStatus === "All" || a.status === ui.invStatus;
    const q = ui.invSearch.toLowerCase().trim();
    const matchQ = !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
    return matchCat && matchStatus && matchQ;
  });

  main.innerHTML = `
    <section class="card">
      <div class="toolbar" style="margin-bottom:14px;">
        <div class="toolbar-group">
          <input id="invSearchInput" class="input" style="width:240px;" type="search" placeholder="Search product or SKU..." value="${escapeHtml(ui.invSearch)}" />
          <select id="invCategorySelect" class="select" style="width:165px;">
            ${categories
              .map((c) => `<option value="${escapeHtml(c)}" ${ui.invCategory === c ? "selected" : ""}>${escapeHtml(c)}</option>`)
              .join("")}
          </select>
        </div>
        <div class="toolbar-group">
          <button id="invAiPriceBtn" class="btn btn-secondary" type="button">✨ AI Price Optimizer</button>
          <button id="invExportCsvBtn" class="btn btn-secondary" type="button">⬇ Export CSV</button>
          <button id="invAddProductBtn" class="btn btn-primary" type="button">+ Add Product</button>
        </div>
      </div>

      <div class="chip-row" style="margin-bottom:14px;">
        ${["All", "In Stock", "Low Stock", "Out of Stock"]
          .map(
            (st) =>
              `<button class="chip inv-status-chip ${ui.invStatus === st ? "active" : ""}" data-status="${st}" type="button">${st}</button>`
          )
          .join("")}
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Product &amp; SKU</th>
              <th>Category</th>
              <th>Cost / Price</th>
              <th>Margin</th>
              <th>Stock</th>
              <th>AI Stockout ETA</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${
              filtered.length
                ? filtered
                    .map((p) => {
                      const a = getProductAnalytics(p);
                      const badgeCls =
                        a.status === "Out of Stock"
                          ? "badge-danger"
                          : a.status === "Low Stock"
                          ? "badge-warn"
                          : "badge-success";
                      return `
                        <tr>
                          <td>
                            <strong>${escapeHtml(p.name)}</strong>
                            <div style="font-size:0.74rem;color:var(--text-muted);">${escapeHtml(p.sku)} • ${p.dailyVelocity}/day</div>
                          </td>
                          <td>${escapeHtml(p.category)}</td>
                          <td class="tabular">${formatMoney(p.costPrice, cur)} / <strong>${formatMoney(p.price, cur)}</strong></td>
                          <td class="tabular">${a.marginPct}%</td>
                          <td class="tabular"><strong>${p.stock}</strong> <small style="color:var(--text-muted);">(min ${p.minStock})</small></td>
                          <td class="tabular">${a.daysLeft === 0 ? "Now" : `${a.daysLeft} days`}</td>
                          <td><span class="badge ${badgeCls}">${a.status}</span></td>
                          <td>
                            <div class="row-actions">
                              <button class="btn btn-sm btn-secondary inv-restock-btn" data-pid="${escapeHtml(p.id)}" type="button">+10</button>
                              <button class="btn btn-sm btn-ghost inv-edit-btn" data-pid="${escapeHtml(p.id)}" type="button">Edit</button>
                              <button class="btn btn-sm btn-danger inv-del-btn" data-pid="${escapeHtml(p.id)}" type="button">Delete</button>
                            </div>
                          </td>
                        </tr>`;
                    })
                    .join("")
                : `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px;">No products match your filter.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </section>
  `;

  const searchEl = document.getElementById("invSearchInput");
  searchEl.addEventListener("input", (e) => {
    ui.invSearch = e.target.value;
    renderInventory(main);
    const next = document.getElementById("invSearchInput");
    next.focus();
    next.setSelectionRange(next.value.length, next.value.length);
  });

  document.getElementById("invCategorySelect").addEventListener("change", (e) => {
    ui.invCategory = e.target.value;
    renderInventory(main);
  });

  main.querySelectorAll(".inv-status-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.invStatus = btn.dataset.status;
      renderInventory(main);
    });
  });

  document.getElementById("invAddProductBtn").addEventListener("click", () => openProductFormModal());
  document.getElementById("invAiPriceBtn").addEventListener("click", openAiPriceModal);
  document.getElementById("invExportCsvBtn").addEventListener("click", exportInventoryCsv);

  main.querySelectorAll(".inv-restock-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = state.products.find((x) => x.id === btn.dataset.pid);
      if (!p) return;
      p.stock += 10;
      saveState();
      renderAll();
      showToast(`Added +10 units to ${p.name}`, "success");
    });
  });

  main.querySelectorAll(".inv-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = state.products.find((x) => x.id === btn.dataset.pid);
      if (p) openProductFormModal(p);
    });
  });

  main.querySelectorAll(".inv-del-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = state.products.find((x) => x.id === btn.dataset.pid);
      if (!p) return;
      openModal({
        title: "Delete Product",
        bodyHtml: `<p>Are you sure you want to remove <strong>${escapeHtml(p.name)}</strong> from inventory?</p>`,
        footerHtml: `
          <button id="cancelDelProdBtn" class="btn btn-secondary" type="button">Cancel</button>
          <button id="confirmDelProdBtn" class="btn btn-danger" type="button">Delete Product</button>
        `,
        onMount: () => {
          document.getElementById("cancelDelProdBtn").addEventListener("click", closeModal);
          document.getElementById("confirmDelProdBtn").addEventListener("click", () => {
            state.products = state.products.filter((x) => x.id !== p.id);
            saveState();
            closeModal();
            renderAll();
            showToast(`Removed ${p.name}`, "info");
          });
        },
      });
    });
  });
}

function openProductFormModal(existing = null) {
  const isEdit = Boolean(existing);
  const p = existing || {
    name: "",
    sku: `SKU-${Math.floor(100 + Math.random() * 900)}`,
    category: "Groceries",
    costPrice: 50,
    price: 65,
    stock: 20,
    minStock: state.settings.defaultLowStock || 10,
    dailyVelocity: 1.5,
    supplierId: state.suppliers[0]?.id || "sup-1",
  };

  openModal({
    title: isEdit ? `Edit Product — ${p.name}` : "Add New Product",
    bodyHtml: `
      <form id="productModalForm" class="form-grid">
        <div class="form-field full">
          <label for="pfName">Product Name</label>
          <input id="pfName" class="input" required value="${escapeHtml(p.name)}" placeholder="e.g. Basmati Rice (5 kg)" />
        </div>
        <div class="form-field">
          <label for="pfSku">SKU / Barcode</label>
          <input id="pfSku" class="input" required value="${escapeHtml(p.sku)}" />
        </div>
        <div class="form-field">
          <label for="pfCat">Category</label>
          <input id="pfCat" class="input" required value="${escapeHtml(p.category)}" />
        </div>
        <div class="form-field">
          <label for="pfCost">Cost Price</label>
          <input id="pfCost" class="input" type="number" step="0.01" min="0" required value="${p.costPrice}" />
        </div>
        <div class="form-field">
          <label for="pfPrice">Selling Price</label>
          <input id="pfPrice" class="input" type="number" step="0.01" min="0" required value="${p.price}" />
        </div>
        <div class="form-field">
          <label for="pfStock">Current Stock</label>
          <input id="pfStock" class="input" type="number" min="0" required value="${p.stock}" />
        </div>
        <div class="form-field">
          <label for="pfMin">Low Stock Alert Threshold</label>
          <input id="pfMin" class="input" type="number" min="0" required value="${p.minStock}" />
        </div>
        <div class="form-field">
          <label for="pfVel">Avg Daily Sales (units/day)</label>
          <input id="pfVel" class="input" type="number" step="0.1" min="0.1" required value="${p.dailyVelocity}" />
        </div>
        <div class="form-field">
          <label for="pfSup">Supplier</label>
          <select id="pfSup" class="select">
            ${state.suppliers
              .map(
                (s) =>
                  `<option value="${escapeHtml(s.id)}" ${p.supplierId === s.id ? "selected" : ""}>${escapeHtml(s.name)}</option>`
              )
              .join("")}
          </select>
        </div>
      </form>
    `,
    footerHtml: `
      <button id="pfCancelBtn" class="btn btn-secondary" type="button">Cancel</button>
      <button id="pfSaveBtn" class="btn btn-primary" type="button">${isEdit ? "Save Changes" : "Add Product"}</button>
    `,
    onMount: () => {
      document.getElementById("pfCancelBtn").addEventListener("click", closeModal);
      document.getElementById("pfSaveBtn").addEventListener("click", () => {
        const name = document.getElementById("pfName").value.trim();
        const sku = document.getElementById("pfSku").value.trim();
        const category = document.getElementById("pfCat").value.trim();
        if (!name || !sku || !category) {
          showToast("Please fill in Name, SKU, and Category.", "warn");
          return;
        }
        const payload = {
          id: isEdit ? p.id : `p-${Date.now()}`,
          name,
          sku,
          category,
          costPrice: Number(document.getElementById("pfCost").value || 0),
          price: Number(document.getElementById("pfPrice").value || 0),
          stock: Math.max(0, Number(document.getElementById("pfStock").value || 0)),
          minStock: Math.max(0, Number(document.getElementById("pfMin").value || 0)),
          dailyVelocity: Math.max(0.1, Number(document.getElementById("pfVel").value || 0.5)),
          supplierId: document.getElementById("pfSup").value,
        };
        if (isEdit) {
          Object.assign(existing, payload);
          showToast(`Updated ${name}`, "success");
        } else {
          state.products.unshift(payload);
          showToast(`Added ${name} to inventory`, "success");
        }
        saveState();
        closeModal();
        renderAll();
      });
    },
  });
}

function openAiPriceModal() {
  const cur = state.settings.currency;
  const suggestions = state.products
    .map((p) => ({ p, a: getProductAnalytics(p) }))
    .filter((x) => x.a.marginPct < 20)
    .slice(0, 5)
    .map((x) => ({
      product: x.p,
      marginPct: x.a.marginPct,
      suggestedPrice: Math.ceil(x.p.price * 1.05),
    }));

  openModal({
    title: "✨ AI Smart Price Optimizer",
    bodyHtml: suggestions.length
      ? `
      <p class="card-sub" style="margin-bottom:12px;">These items currently have under 20% gross margin. Applying a small 5% price adjustment boosts store profitability:</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        ${suggestions
          .map(
            (s) => `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;border:1px solid var(--border);border-radius:10px;">
            <div>
              <strong>${escapeHtml(s.product.name)}</strong>
              <div style="font-size:0.78rem;color:var(--text-muted);">Current: ${formatMoney(s.product.price, cur)} (${s.marginPct}%) → Suggested: <strong>${formatMoney(s.suggestedPrice, cur)}</strong></div>
            </div>
            <button class="btn btn-sm btn-primary apply-ai-price-btn" data-pid="${escapeHtml(s.product.id)}" data-price="${s.suggestedPrice}" type="button">Apply</button>
          </div>`
          )
          .join("")}
      </div>`
      : `<p>All your products already maintain healthy margins above 20%!</p>`,
    footerHtml: `<button id="aiPriceDoneBtn" class="btn btn-secondary" type="button">Close</button>`,
    onMount: () => {
      document.getElementById("aiPriceDoneBtn").addEventListener("click", closeModal);
      document.querySelectorAll(".apply-ai-price-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const prod = state.products.find((p) => p.id === btn.dataset.pid);
          if (!prod) return;
          prod.price = Number(btn.dataset.price);
          saveState();
          btn.textContent = "Applied ✓";
          btn.disabled = true;
          renderAll();
          showToast(`Updated price of ${prod.name}`, "success");
        });
      });
    },
  });
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportInventoryCsv() {
  const rows = [
    ["ID", "Name", "SKU", "Category", "Cost", "Price", "Stock", "MinStock", "DailyVelocity"],
    ...state.products.map((p) => [
      p.id,
      `"${p.name.replace(/"/g, '""')}"`,
      p.sku,
      p.category,
      p.costPrice,
      p.price,
      p.stock,
      p.minStock,
      p.dailyVelocity,
    ]),
  ];
  downloadFile("shoppulse-inventory.csv", rows.map((r) => r.join(",")).join("\n"), "text/csv;charset=utf-8;");
  showToast("Inventory CSV downloaded!", "success");
}

/* ==================== 4. AI COPILOT VIEW ==================== */
function renderCopilot(main) {
  const prompts = [
    "What should I reorder today?",
    "Which products give the highest profit margin?",
    "Who owes Khata credit right now?",
    "Suggest combo offers for slow-moving items",
    "Draft a WhatsApp order message for my supplier",
    "How can I optimize prices without losing customers?",
  ];

  main.innerHTML = `
    <div class="copilot-shell">
      <section class="card chat-card">
        <div class="card-header">
          <div>
            <h2 class="card-title">✨ ShopPulse AI Copilot</h2>
            <p class="card-sub">Connected to your live inventory, sales &amp; Khata data</p>
          </div>
          <button id="copilotClearBtn" class="btn btn-sm btn-ghost" type="button">Reset Chat</button>
        </div>

        <div id="chatMessages" class="chat-messages">
          ${state.copilotHistory
            .map(
              (msg, idx) => `
            <div class="chat-bubble ${msg.role}">
              <div>${formatSimpleMarkdown(msg.text)}</div>
              ${
                msg.actions?.length
                  ? `<div class="chat-actions">
                      ${msg.actions
                        .map(
                          (act, aIdx) =>
                            `<button class="btn btn-sm btn-secondary copilot-action-btn" data-msg="${idx}" data-act="${aIdx}" type="button">${escapeHtml(act.label)}</button>`
                        )
                        .join("")}
                    </div>`
                  : ""
              }
            </div>`
            )
            .join("")}
        </div>

        <form id="copilotForm" class="chat-input-bar">
          <input id="copilotInput" class="input" type="text" placeholder="Ask AI anything about your shop..." autocomplete="off" />
          <button class="btn btn-primary" type="submit">Send</button>
        </form>
      </section>

      <aside class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Quick AI Prompts</h2>
            <p class="card-sub">One-click insights</p>
          </div>
        </div>
        <div class="prompt-list">
          ${prompts
            .map(
              (p) =>
                `<button class="prompt-chip-btn" data-prompt="${escapeHtml(p)}" type="button">✨ ${escapeHtml(p)}</button>`
            )
            .join("")}
        </div>
      </aside>
    </div>
  `;

  const chatBox = document.getElementById("chatMessages");
  chatBox.scrollTop = chatBox.scrollHeight;

  const submitPrompt = (text) => {
    const clean = text.trim();
    if (!clean) return;
    state.copilotHistory.push({ role: "user", text: clean });
    const reply = askShopCopilot(clean, state);
    state.copilotHistory.push({ role: "ai", text: reply.text, actions: reply.actions });
    saveState();
    renderCopilot(main);
  };

  document.getElementById("copilotForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("copilotInput");
    submitPrompt(inp.value);
  });

  main.querySelectorAll(".prompt-chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => submitPrompt(btn.dataset.prompt));
  });

  document.getElementById("copilotClearBtn").addEventListener("click", () => {
    state.copilotHistory = createInitialState().copilotHistory;
    saveState();
    renderCopilot(main);
  });

  main.querySelectorAll(".copilot-action-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msg = state.copilotHistory[Number(btn.dataset.msg)];
      const act = msg?.actions?.[Number(btn.dataset.act)];
      if (!act) return;
      if (act.type === "prompt") {
        submitPrompt(act.payload);
      } else if (act.type === "navigate") {
        navigateTo(act.payload);
      } else if (act.type === "create_urgent_po") {
        createPurchaseOrderForProduct(act.payload);
      }
    });
  });
}

/* ==================== 5. CUSTOMERS & KHATA VIEW ==================== */
function renderCustomers(main) {
  const cur = state.settings.currency;
  const totalKhata = state.customers.reduce((s, c) => s + c.khataBalance, 0);

  const filtered = state.customers.filter((c) => {
    const q = ui.custSearch.toLowerCase().trim();
    const matchQ = !q || c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q);
    const matchDue = !ui.custOnlyDue || c.khataBalance > 0;
    return matchQ && matchDue;
  });

  main.innerHTML = `
    <section class="card">
      <div class="toolbar" style="margin-bottom:14px;">
        <div class="toolbar-group">
          <input id="custSearchInput" class="input" style="width:250px;" type="search" placeholder="Search customer or phone..." value="${escapeHtml(ui.custSearch)}" />
          <button id="custDueFilterBtn" class="chip ${ui.custOnlyDue ? "active" : ""}" type="button">Pending Khata Only (${formatMoney(totalKhata, cur)})</button>
        </div>
        <button id="addCustomerBtn" class="btn btn-primary" type="button">+ Add Customer</button>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Customer</th>
              <th>Phone</th>
              <th>Total Spent</th>
              <th>Loyalty Pts</th>
              <th>Khata Balance</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map(
                (c) => `
              <tr>
                <td><strong>${escapeHtml(c.name)}</strong></td>
                <td>${escapeHtml(c.phone)}</td>
                <td class="tabular">${formatMoney(c.totalSpent, cur)}</td>
                <td class="tabular"><span class="badge badge-primary">${c.loyaltyPoints} pts</span></td>
                <td class="tabular">
                  <span class="badge ${c.khataBalance > 0 ? "badge-warn" : "badge-success"}">
                    ${c.khataBalance > 0 ? `${formatMoney(c.khataBalance, cur)} Due` : "Settled"}
                  </span>
                </td>
                <td>
                  <div class="row-actions">
                    ${
                      c.khataBalance > 0
                        ? `<button class="btn btn-sm btn-success settle-khata-btn" data-cid="${escapeHtml(c.id)}" type="button">Settle</button>
                           <button class="btn btn-sm btn-secondary remind-khata-btn" data-cid="${escapeHtml(c.id)}" type="button">Remind</button>`
                        : ""
                    }
                    <button class="btn btn-sm btn-ghost cust-history-btn" data-cid="${escapeHtml(c.id)}" type="button">Bills</button>
                  </div>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;

  const searchEl = document.getElementById("custSearchInput");
  searchEl.addEventListener("input", (e) => {
    ui.custSearch = e.target.value;
    renderCustomers(main);
    const next = document.getElementById("custSearchInput");
    next.focus();
    next.setSelectionRange(next.value.length, next.value.length);
  });

  document.getElementById("custDueFilterBtn").addEventListener("click", () => {
    ui.custOnlyDue = !ui.custOnlyDue;
    renderCustomers(main);
  });

  document.getElementById("addCustomerBtn").addEventListener("click", openAddCustomerModal);

  main.querySelectorAll(".settle-khata-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cust = state.customers.find((c) => c.id === btn.dataset.cid);
      if (cust) openSettleKhataModal(cust);
    });
  });

  main.querySelectorAll(".remind-khata-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cust = state.customers.find((c) => c.id === btn.dataset.cid);
      if (cust) openReminderModal(cust);
    });
  });

  main.querySelectorAll(".cust-history-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cust = state.customers.find((c) => c.id === btn.dataset.cid);
      if (cust) openCustomerBillsModal(cust);
    });
  });
}

function openAddCustomerModal() {
  openModal({
    title: "Add New Customer",
    bodyHtml: `
      <div class="form-grid">
        <div class="form-field full">
          <label for="ncName">Customer Name</label>
          <input id="ncName" class="input" placeholder="e.g. Priya Verma" />
        </div>
        <div class="form-field">
          <label for="ncPhone">Phone Number</label>
          <input id="ncPhone" class="input" placeholder="+91 98..." />
        </div>
        <div class="form-field">
          <label for="ncBal">Opening Khata Balance</label>
          <input id="ncBal" class="input" type="number" min="0" value="0" />
        </div>
      </div>
    `,
    footerHtml: `
      <button id="ncCancelBtn" class="btn btn-secondary" type="button">Cancel</button>
      <button id="ncSaveBtn" class="btn btn-primary" type="button">Save Customer</button>
    `,
    onMount: () => {
      document.getElementById("ncCancelBtn").addEventListener("click", closeModal);
      document.getElementById("ncSaveBtn").addEventListener("click", () => {
        const name = document.getElementById("ncName").value.trim();
        const phone = document.getElementById("ncPhone").value.trim() || "—";
        const bal = Math.max(0, Number(document.getElementById("ncBal").value || 0));
        if (!name) {
          showToast("Customer name is required.", "warn");
          return;
        }
        state.customers.push({
          id: `c-${Date.now()}`,
          name,
          phone,
          khataBalance: bal,
          totalSpent: 0,
          loyaltyPoints: 0,
          lastVisit: new Date().toISOString(),
        });
        saveState();
        closeModal();
        renderAll();
        showToast(`Added customer ${name}`, "success");
      });
    },
  });
}

function openSettleKhataModal(customer) {
  const cur = state.settings.currency;
  openModal({
    title: `Record Khata Payment — ${customer.name}`,
    bodyHtml: `
      <p>Pending Balance: <strong>${formatMoney(customer.khataBalance, cur)}</strong></p>
      <div class="form-field">
        <label for="khataPayAmount">Amount Received</label>
        <input id="khataPayAmount" class="input" type="number" step="0.01" min="1" max="${customer.khataBalance}" value="${customer.khataBalance}" />
      </div>
    `,
    footerHtml: `
      <button id="kpCancelBtn" class="btn btn-secondary" type="button">Cancel</button>
      <button id="kpSaveBtn" class="btn btn-success" type="button">Record Payment</button>
    `,
    onMount: () => {
      document.getElementById("kpCancelBtn").addEventListener("click", closeModal);
      document.getElementById("kpSaveBtn").addEventListener("click", () => {
        const amt = Math.min(customer.khataBalance, Math.max(0, Number(document.getElementById("khataPayAmount").value || 0)));
        if (amt <= 0) {
          showToast("Enter a valid payment amount.", "warn");
          return;
        }
        customer.khataBalance = Number((customer.khataBalance - amt).toFixed(2));
        saveState();
        closeModal();
        renderAll();
        showToast(`Recorded ${formatMoney(amt, cur)} from ${customer.name}`, "success");
      });
    },
  });
}

function openReminderModal(customer) {
  const cur = state.settings.currency;
  const msg = `Namaste ${customer.name}, friendly reminder from ${state.settings.storeName}: your pending Khata balance is ${formatMoney(customer.khataBalance, cur)}. Kindly pay via UPI or on your next visit. Thank you!`;

  openModal({
    title: `Khata Reminder — ${customer.name}`,
    bodyHtml: `
      <p class="card-sub" style="margin-bottom:8px;">AI-drafted polite payment reminder for ${escapeHtml(customer.phone)}:</p>
      <textarea id="remMsgBox" class="textarea" rows="4">${escapeHtml(msg)}</textarea>
    `,
    footerHtml: `
      <button id="remCloseBtn" class="btn btn-secondary" type="button">Close</button>
      <button id="remCopyBtn" class="btn btn-primary" type="button">Mark Reminder Sent</button>
    `,
    onMount: () => {
      document.getElementById("remCloseBtn").addEventListener("click", closeModal);
      document.getElementById("remCopyBtn").addEventListener("click", () => {
        closeModal();
        showToast(`Reminder logged for ${customer.name} (copy disabled by security policy).`, "success");
      });
    },
  });
}

function openCustomerBillsModal(customer) {
  const cur = state.settings.currency;
  const bills = state.sales.filter((s) => s.customerId === customer.id);
  openModal({
    title: `Purchase History — ${customer.name}`,
    bodyHtml: bills.length
      ? `<div class="table-wrap"><table><thead><tr><th>Invoice</th><th>Date</th><th>Method</th><th>Total</th></tr></thead><tbody>
          ${bills
            .map(
              (b) =>
                `<tr><td><strong>${escapeHtml(b.id)}</strong></td><td>${new Date(b.createdAt).toLocaleDateString()}</td><td>${escapeHtml(b.paymentMethod)}</td><td class="tabular">${formatMoney(b.total, cur)}</td></tr>`
            )
            .join("")}
        </tbody></table></div>`
      : `<p class="card-sub">No invoices recorded for this customer yet.</p>`,
    footerHtml: `<button id="cbCloseBtn" class="btn btn-primary" type="button">Close</button>`,
    onMount: () => document.getElementById("cbCloseBtn").addEventListener("click", closeModal),
  });
}

/* ==================== 6. SUPPLIERS & PURCHASE ORDERS ==================== */
function renderSuppliers(main) {
  const cur = state.settings.currency;
  const insights = getStoreInsights(state);

  main.innerHTML = `
    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">✨ AI Auto-Reorder Recommendations</h2>
          <p class="card-sub">Generate purchase orders directly from stockout forecasts</p>
        </div>
        ${
          insights.urgentReorders.length
            ? `<button id="createAllPoBtn" class="btn btn-primary btn-sm" type="button">Generate All Urgent POs</button>`
            : ""
        }
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Product</th><th>Current</th><th>Recommended Qty</th><th>Supplier</th><th>Est. Cost</th><th>Action</th></tr></thead>
          <tbody>
            ${
              insights.urgentReorders.length
                ? insights.urgentReorders
                    .map((u) => {
                      const sup = state.suppliers.find((s) => s.id === u.product.supplierId);
                      const estCost = u.recommendedReorderQty * u.product.costPrice;
                      return `
                        <tr>
                          <td><strong>${escapeHtml(u.product.name)}</strong></td>
                          <td class="tabular">${u.product.stock}</td>
                          <td class="tabular"><strong>+${u.recommendedReorderQty}</strong></td>
                          <td>${escapeHtml(sup?.name || "Default Supplier")}</td>
                          <td class="tabular">${formatMoney(estCost, cur)}</td>
                          <td><button class="btn btn-sm btn-secondary sup-create-po-btn" data-pid="${escapeHtml(u.product.id)}" type="button">Create PO</button></td>
                        </tr>`;
                    })
                    .join("")
                : `<tr><td colspan="6" style="color:var(--text-muted);">No urgent items require reordering.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </section>

    <section class="grid-equal">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Purchase Orders</h2>
            <p class="card-sub">Marking an order "Received" automatically updates stock</p>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>PO #</th><th>Supplier</th><th>Items</th><th>Cost</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              ${
                state.purchaseOrders.length
                  ? state.purchaseOrders
                      .map((po) => {
                        const sup = state.suppliers.find((s) => s.id === po.supplierId);
                        const summary = po.items.map((i) => `${i.name} (${i.qty})`).join(", ");
                        return `
                          <tr>
                            <td><strong>${escapeHtml(po.id)}</strong></td>
                            <td>${escapeHtml(sup?.name || "Supplier")}</td>
                            <td style="font-size:0.78rem;">${escapeHtml(summary)}</td>
                            <td class="tabular">${formatMoney(po.totalCost, cur)}</td>
                            <td><span class="badge ${po.status === "Received" ? "badge-success" : "badge-warn"}">${escapeHtml(po.status)}</span></td>
                            <td>
                              <div class="row-actions">
                                ${
                                  po.status !== "Received"
                                    ? `<button class="btn btn-sm btn-success po-receive-btn" data-poid="${escapeHtml(po.id)}" type="button">Mark Received</button>`
                                    : ""
                                }
                                <button class="btn btn-sm btn-danger po-delete-btn" data-poid="${escapeHtml(po.id)}" type="button">Delete</button>
                              </div>
                            </td>
                          </tr>`;
                      })
                      .join("")
                  : `<tr><td colspan="6" style="color:var(--text-muted);">No purchase orders yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Supplier Directory</h2>
            <p class="card-sub">Active wholesale vendors</p>
          </div>
          <button id="addSupplierBtn" class="btn btn-primary btn-sm" type="button">+ Add Supplier</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Vendor</th><th>Contact</th><th>Category</th><th>Lead Time</th></tr></thead>
            <tbody>
              ${state.suppliers
                .map(
                  (s) => `
                <tr>
                  <td><strong>${escapeHtml(s.name)}</strong></td>
                  <td>${escapeHtml(s.contact)}<div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(s.phone)}</div></td>
                  <td>${escapeHtml(s.category)}</td>
                  <td class="tabular">${s.leadTimeDays} day(s)</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  document.getElementById("createAllPoBtn")?.addEventListener("click", () => {
    let created = 0;
    for (const u of insights.urgentReorders) {
      createPurchaseOrderForProduct(u.product.id, true);
      created++;
    }
    saveState();
    renderAll();
    showToast(`Generated ${created} purchase order(s)!`, "success");
  });

  main.querySelectorAll(".sup-create-po-btn").forEach((btn) => {
    btn.addEventListener("click", () => createPurchaseOrderForProduct(btn.dataset.pid));
  });

  main.querySelectorAll(".po-receive-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const po = state.purchaseOrders.find((p) => p.id === btn.dataset.poid);
      if (!po || po.status === "Received") return;
      po.status = "Received";
      for (const item of po.items) {
        const prod = state.products.find((p) => p.id === item.productId);
        if (prod) prod.stock += item.qty;
      }
      saveState();
      renderAll();
      showToast(`${po.id} received and stock updated!`, "success");
    });
  });

  main.querySelectorAll(".po-delete-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.purchaseOrders = state.purchaseOrders.filter((p) => p.id !== btn.dataset.poid);
      saveState();
      renderAll();
      showToast("Purchase order removed.", "info");
    });
  });

  document.getElementById("addSupplierBtn").addEventListener("click", openAddSupplierModal);
}

function createPurchaseOrderForProduct(productId, silent = false) {
  const prod = state.products.find((p) => p.id === productId);
  if (!prod) return;
  const a = getProductAnalytics(prod);
  const qty = a.recommendedReorderQty;
  const po = {
    id: `PO-${1043 + state.purchaseOrders.length}`,
    supplierId: prod.supplierId || state.suppliers[0]?.id,
    items: [{ productId: prod.id, name: prod.name, qty, unitCost: prod.costPrice }],
    totalCost: qty * prod.costPrice,
    status: "Ordered",
    createdAt: new Date().toISOString(),
  };
  state.purchaseOrders.unshift(po);
  if (!silent) {
    saveState();
    renderAll();
    showToast(`Created ${po.id} for ${prod.name} (+${qty} units)`, "success");
  }
}

function openAddSupplierModal() {
  openModal({
    title: "Add New Supplier",
    bodyHtml: `
      <div class="form-grid">
        <div class="form-field full"><label for="nsName">Supplier Company Name</label><input id="nsName" class="input" placeholder="e.g. National FMCG Hub" /></div>
        <div class="form-field"><label for="nsContact">Contact Person</label><input id="nsContact" class="input" placeholder="Name" /></div>
        <div class="form-field"><label for="nsPhone">Phone</label><input id="nsPhone" class="input" placeholder="+91 98..." /></div>
        <div class="form-field"><label for="nsCat">Category</label><input id="nsCat" class="input" placeholder="Groceries / Dairy" /></div>
        <div class="form-field"><label for="nsLead">Lead Time (Days)</label><input id="nsLead" class="input" type="number" min="1" value="2" /></div>
      </div>
    `,
    footerHtml: `
      <button id="nsCancelBtn" class="btn btn-secondary" type="button">Cancel</button>
      <button id="nsSaveBtn" class="btn btn-primary" type="button">Add Supplier</button>
    `,
    onMount: () => {
      document.getElementById("nsCancelBtn").addEventListener("click", closeModal);
      document.getElementById("nsSaveBtn").addEventListener("click", () => {
        const name = document.getElementById("nsName").value.trim();
        if (!name) {
          showToast("Supplier name is required.", "warn");
          return;
        }
        state.suppliers.push({
          id: `sup-${Date.now()}`,
          name,
          contact: document.getElementById("nsContact").value.trim() || "Manager",
          phone: document.getElementById("nsPhone").value.trim() || "—",
          category: document.getElementById("nsCat").value.trim() || "General",
          leadTimeDays: Math.max(1, Number(document.getElementById("nsLead").value || 1)),
        });
        saveState();
        closeModal();
        renderAll();
        showToast(`Added supplier ${name}`, "success");
      });
    },
  });
}

/* ==================== 7. ANALYTICS & REPORTS VIEW ==================== */
function renderReports(main) {
  const cur = state.settings.currency;
  const now = Date.now();
  const cutoff =
    ui.reportRange === "today"
      ? new Date().setHours(0, 0, 0, 0)
      : ui.reportRange === "7d"
      ? now - 7 * 86400000
      : now - 30 * 86400000;

  const sales = state.sales.filter((s) => new Date(s.createdAt).getTime() >= cutoff);
  const rev = sales.reduce((s, x) => s + x.total, 0);
  const prof = sales.reduce((s, x) => s + x.profit, 0);
  const avgOrder = sales.length ? rev / sales.length : 0;

  const byMethod = {};
  const byProduct = {};
  for (const s of sales) {
    byMethod[s.paymentMethod] = (byMethod[s.paymentMethod] || 0) + s.total;
    for (const item of s.items) {
      if (!byProduct[item.name]) byProduct[item.name] = { qty: 0, rev: 0 };
      byProduct[item.name].qty += item.qty;
      byProduct[item.name].rev += item.qty * item.price;
    }
  }
  const topProducts = Object.entries(byProduct)
    .sort((a, b) => b[1].rev - a[1].rev)
    .slice(0, 6);

  main.innerHTML = `
    <section class="toolbar">
      <div class="chip-row">
        <button class="chip rep-range-btn ${ui.reportRange === "today" ? "active" : ""}" data-range="today" type="button">Today</button>
        <button class="chip rep-range-btn ${ui.reportRange === "7d" ? "active" : ""}" data-range="7d" type="button">Last 7 Days</button>
        <button class="chip rep-range-btn ${ui.reportRange === "30d" ? "active" : ""}" data-range="30d" type="button">Last 30 Days</button>
      </div>
      <div class="toolbar-group">
        <button id="repExportCsvBtn" class="btn btn-secondary" type="button">⬇ Export Sales CSV</button>
        <button id="repPrintZBtn" class="btn btn-primary" type="button">🖨️ Daily Z-Report</button>
      </div>
    </section>

    <section class="kpi-grid">
      <div class="kpi-card"><div class="kpi-top"><span>Period Revenue</span><span>💵</span></div><div class="kpi-value tabular">${formatMoney(rev, cur)}</div></div>
      <div class="kpi-card"><div class="kpi-top"><span>Period Profit</span><span>📊</span></div><div class="kpi-value tabular">${formatMoney(prof, cur)}</div></div>
      <div class="kpi-card"><div class="kpi-top"><span>Invoices</span><span>🧾</span></div><div class="kpi-value tabular">${sales.length}</div></div>
      <div class="kpi-card"><div class="kpi-top"><span>Avg Basket Value</span><span>🛒</span></div><div class="kpi-value tabular">${formatMoney(avgOrder, cur)}</div></div>
    </section>

    <section class="grid-equal">
      <div class="card">
        <div class="card-header"><h2 class="card-title">Payment Method Split</h2></div>
        <div style="display:flex;flex-direction:column;gap:12px;">
          ${
            Object.keys(byMethod).length
              ? Object.entries(byMethod)
                  .map(([method, amt]) => {
                    const pct = rev > 0 ? Math.round((amt / rev) * 100) : 0;
                    return `
                    <div>
                      <div style="display:flex;justify-content:space-between;font-size:0.85rem;margin-bottom:4px;">
                        <strong>${escapeHtml(method)}</strong>
                        <span class="tabular">${formatMoney(amt, cur)} (${pct}%)</span>
                      </div>
                      <div style="height:9px;background:var(--bg-subtle);border-radius:999px;overflow:hidden;">
                        <div style="width:${pct}%;height:100%;background:var(--primary);"></div>
                      </div>
                    </div>`;
                  })
                  .join("")
              : `<p class="card-sub">No sales in this selected period.</p>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Top Selling Products</h2></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Product</th><th>Units Sold</th><th>Revenue</th></tr></thead>
            <tbody>
              ${
                topProducts.length
                  ? topProducts
                      .map(
                        ([name, info]) =>
                          `<tr><td><strong>${escapeHtml(name)}</strong></td><td class="tabular">${info.qty}</td><td class="tabular">${formatMoney(info.rev, cur)}</td></tr>`
                      )
                      .join("")
                  : `<tr><td colspan="3" style="color:var(--text-muted);">No product sales recorded.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;

  main.querySelectorAll(".rep-range-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.reportRange = btn.dataset.range;
      renderReports(main);
    });
  });

  document.getElementById("repExportCsvBtn").addEventListener("click", () => {
    const rows = [
      ["Invoice", "Date", "Customer", "PaymentMethod", "Subtotal", "Discount", "Tax", "Total", "Profit"],
      ...sales.map((s) => [
        s.id,
        s.createdAt,
        `"${s.customerName.replace(/"/g, '""')}"`,
        s.paymentMethod,
        s.subtotal,
        s.discountAmount,
        s.taxAmount,
        s.total,
        s.profit,
      ]),
    ];
    downloadFile("shoppulse-sales-report.csv", rows.map((r) => r.join(",")).join("\n"), "text/csv;charset=utf-8;");
    showToast("Sales CSV report downloaded!", "success");
  });

  document.getElementById("repPrintZBtn").addEventListener("click", () => {
    openModal({
      title: `Daily Z-Report — ${state.settings.storeName}`,
      bodyHtml: `
        <div class="receipt-box">
          <strong>Z-REPORT SUMMARY (${ui.reportRange.toUpperCase()})</strong><br/>
          Generated: ${new Date().toLocaleString()}<br/>
          <hr style="border:none;border-top:1px dashed #94a3b8;"/>
          <div>Invoices Count: ${sales.length}</div>
          <div>Gross Revenue: ${formatMoney(rev, cur)}</div>
          <div>Net Profit: ${formatMoney(prof, cur)}</div>
          <div>Average Basket: ${formatMoney(avgOrder, cur)}</div>
        </div>
      `,
      footerHtml: `
        <button id="zrPrintBtn" class="btn btn-secondary" type="button">🔒 Print Locked</button>
        <button id="zrCloseBtn" class="btn btn-primary" type="button">Close</button>
      `,
      onMount: () => {
        document.getElementById("zrPrintBtn").addEventListener("click", () => {
          showToast("Printing is disabled by Store Security Policy.", "warn");
        });
        document.getElementById("zrCloseBtn").addEventListener("click", closeModal);
      },
    });
  });
}

/* ==================== 8. SETTINGS VIEW ==================== */
function renderSettings(main) {
  const s = state.settings;
  main.innerHTML = `
    <section class="grid-equal">
      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Store Profile &amp; Tax Rules</h2>
            <p class="card-sub">Changes apply instantly across POS, receipts &amp; reports</p>
          </div>
        </div>
        <form id="settingsForm" class="form-grid">
          <div class="form-field full">
            <label for="stStoreName">Store Name</label>
            <input id="stStoreName" class="input" value="${escapeHtml(s.storeName)}" required />
          </div>
          <div class="form-field">
            <label for="stOwner">Shopkeeper / Owner Name</label>
            <input id="stOwner" class="input" value="${escapeHtml(s.ownerName)}" required />
          </div>
          <div class="form-field">
            <label for="stCurrency">Currency Symbol</label>
            <select id="stCurrency" class="select">
              ${["₹", "$", "€", "£"]
                .map((c) => `<option value="${c}" ${s.currency === c ? "selected" : ""}>${c}</option>`)
                .join("")}
            </select>
          </div>
          <div class="form-field">
            <label for="stTax">Default Tax / GST Rate (%)</label>
            <input id="stTax" class="input" type="number" step="0.5" min="0" max="30" value="${s.taxRate}" />
          </div>
          <div class="form-field">
            <label for="stLow">Default Low-Stock Threshold</label>
            <input id="stLow" class="input" type="number" min="1" value="${s.defaultLowStock}" />
          </div>
          <div class="form-field full">
            <button class="btn btn-primary" type="submit">Save Store Settings</button>
          </div>
        </form>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Data Backup &amp; Reset</h2>
            <p class="card-sub">Export store data or restore clean demo state</p>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:12px;">
          <button id="exportBackupBtn" class="btn btn-secondary" type="button">⬇ Export Full Store Backup (JSON)</button>
          <button id="resetDemoBtn" class="btn btn-danger" type="button">↺ Reset to Default Demo Data</button>
        </div>
      </div>
    </section>
  `;

  document.getElementById("settingsForm").addEventListener("submit", (e) => {
    e.preventDefault();
    state.settings.storeName = document.getElementById("stStoreName").value.trim() || state.settings.storeName;
    state.settings.ownerName = document.getElementById("stOwner").value.trim() || state.settings.ownerName;
    state.settings.currency = document.getElementById("stCurrency").value;
    state.settings.taxRate = Math.max(0, Number(document.getElementById("stTax").value || 0));
    state.settings.defaultLowStock = Math.max(1, Number(document.getElementById("stLow").value || 10));
    saveState();
    renderAll();
    showToast("Store settings saved!", "success");
  });

  document.getElementById("exportBackupBtn").addEventListener("click", () => {
    downloadFile("shoppulse-backup.json", JSON.stringify(state, null, 2), "application/json");
    showToast("Backup JSON downloaded!", "success");
  });

  document.getElementById("resetDemoBtn").addEventListener("click", () => {
    openModal({
      title: "Reset Demo Data?",
      bodyHtml: `<p>This will restore all demo products, customers, invoices, and settings back to defaults.</p>`,
      footerHtml: `
        <button id="rdCancelBtn" class="btn btn-secondary" type="button">Cancel</button>
        <button id="rdConfirmBtn" class="btn btn-danger" type="button">Reset Everything</button>
      `,
      onMount: () => {
        document.getElementById("rdCancelBtn").addEventListener("click", closeModal);
        document.getElementById("rdConfirmBtn").addEventListener("click", () => {
          state = createInitialState();
          if (currentUser) {
            state.settings.storeName = currentUser.storeName || state.settings.storeName;
            state.settings.ownerName = currentUser.fullName || state.settings.ownerName;
          }
          ui.cart = [];
          localStorage.removeItem(getStorageKey());
          fetch("/api/reset", { method: "POST" }).catch(() => {});
          saveState();
          applyTheme();
          closeModal();
          renderAll();
          showToast("Demo data restored!", "success");
        });
      },
    });
  });
}

/* ==================== GLOBAL SHELL WIRING ==================== */
function bindGlobalControls() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigateTo(btn.dataset.view));
  });

  document.getElementById("openSidebarBtn").addEventListener("click", openMobileSidebar);
  document.getElementById("closeSidebarBtn").addEventListener("click", closeMobileSidebar);
  document.getElementById("sidebarBackdrop").addEventListener("click", closeMobileSidebar);

  document.getElementById("sidebarNewSaleBtn").addEventListener("click", () => navigateTo("pos"));
  document.getElementById("topNewSaleBtn").addEventListener("click", () => navigateTo("pos"));
  document.getElementById("sidebarAskAiBtn").addEventListener("click", () => navigateTo("copilot"));
  document.getElementById("storeProfileBtn").addEventListener("click", () => navigateTo("settings"));
  document.getElementById("topLogoutBtn").addEventListener("click", handleLogout);
  document.getElementById("sidebarLogoutBtn").addEventListener("click", handleLogout);
  document.getElementById("securityShieldBtn").addEventListener("click", openSecurityStatusModal);

  document.getElementById("themeToggleBtn").addEventListener("click", () => {
    state.settings.theme = state.settings.theme === "dark" ? "light" : "dark";
    applyTheme();
    saveState();
  });

  document.getElementById("modalCloseBtn").addEventListener("click", closeModal);
  document.getElementById("modalOverlay").addEventListener("click", (e) => {
    if (e.target.id === "modalOverlay") closeModal();
  });

  const notifBtn = document.getElementById("notifBellBtn");
  const notifDrop = document.getElementById("notifDropdown");
  notifBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    notifDrop.classList.toggle("hidden");
  });

  document.getElementById("markAllReadBtn").addEventListener("click", () => {
    state.notifications.forEach((n) => (n.read = true));
    saveState();
    updateShellBadges();
  });

  // Global Quick Search
  const gInput = document.getElementById("globalSearchInput");
  const gDrop = document.getElementById("globalSearchDropdown");
  gInput.addEventListener("input", () => {
    const q = gInput.value.trim().toLowerCase();
    if (!q) {
      gDrop.classList.add("hidden");
      return;
    }
    const prodHits = state.products
      .filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q))
      .slice(0, 4)
      .map((p) => ({ label: p.name, meta: `${p.stock} in stock`, view: "inventory", query: p.name }));
    const custHits = state.customers
      .filter((c) => c.name.toLowerCase().includes(q))
      .slice(0, 3)
      .map((c) => ({ label: c.name, meta: "Customer", view: "customers", query: c.name }));

    const hits = [...prodHits, ...custHits];
    if (!hits.length) {
      gDrop.innerHTML = `<div class="search-item"><span style="color:var(--text-muted);">No matching items</span></div>`;
    } else {
      gDrop.innerHTML = hits
        .map(
          (h, i) =>
            `<button class="search-item" data-hit="${i}" type="button"><span>${escapeHtml(h.label)}</span><small style="color:var(--text-muted);">${escapeHtml(h.meta)}</small></button>`
        )
        .join("");
      gDrop.querySelectorAll(".search-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          const hit = hits[Number(btn.dataset.hit)];
          if (!hit) return;
          if (hit.view === "inventory") ui.invSearch = hit.query;
          if (hit.view === "customers") ui.custSearch = hit.query;
          gInput.value = "";
          gDrop.classList.add("hidden");
          navigateTo(hit.view);
        });
      });
    }
    gDrop.classList.remove("hidden");
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".notif-wrap")) notifDrop.classList.add("hidden");
    if (!e.target.closest(".global-search-wrap")) gDrop.classList.add("hidden");
  });
}

function openSecurityStatusModal() {
  const s = securityShield?.getStats() || {
    blockedCopyPaste: 0,
    blockedScreenshots: 0,
    blockedContextMenu: 0,
  };
  openModal({
    title: "🔒 Store Security Shield Status",
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:10px;">
        <div class="badge badge-success" style="align-self:flex-start;">All Browser Protections Active</div>
        <p class="card-sub">Active session for <strong>${escapeHtml(currentUser?.email || "")}</strong></p>
        <div class="table-wrap">
          <table>
            <tbody>
              <tr><td>Copy / Cut / Paste / Drag Blocking</td><td><span class="badge badge-success">Active</span></td><td class="tabular">${s.blockedCopyPaste} blocked</td></tr>
              <tr><td>Right-Click Context Menu Blocking</td><td><span class="badge badge-success">Active</span></td><td class="tabular">${s.blockedContextMenu} blocked</td></tr>
              <tr><td>PrintScreen / Capture Shortcut Shield</td><td><span class="badge badge-success">Active</span></td><td class="tabular">${s.blockedScreenshots} blocked</td></tr>
              <tr><td>Window-Switch Privacy Blur Curtain</td><td><span class="badge badge-success">Active</span></td><td>Auto-blurs on focus loss</td></tr>
              <tr><td>Dynamic User Watermark &amp; Print Block</td><td><span class="badge badge-success">Active</span></td><td>Enabled</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    `,
    footerHtml: `<button id="secStatusCloseBtn" class="btn btn-primary" type="button">Close</button>`,
    onMount: () => document.getElementById("secStatusCloseBtn").addEventListener("click", closeModal),
  });
}

function showAuthError(msg) {
  const box = document.getElementById("authErrorBox");
  if (!msg) {
    box.classList.add("hidden");
    box.textContent = "";
    return;
  }
  box.textContent = msg;
  box.classList.remove("hidden");
}

function showAuthScreen() {
  currentUser = null;
  ui.cart = [];
  securityShield?.updateWatermark();
  securityShield?.hideCurtain();
  document.getElementById("appShell").classList.add("hidden");
  document.getElementById("authScreen").classList.remove("hidden");
  showAuthError("");
}

async function enterAuthenticatedApp(user) {
  currentUser = user;
  currentView = "dashboard";
  document.getElementById("authScreen").classList.add("hidden");
  document.getElementById("appShell").classList.remove("hidden");
  securityShield?.updateWatermark();
  await loadStoreForCurrentUser();
}

async function handleLogout() {
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch {
    // Ignore network error
  }
  closeModal();
  showAuthScreen();
  showToast("Logged out securely.", "info");
}

function bindAuthControls() {
  const tabLogin = document.getElementById("authTabLogin");
  const tabReg = document.getElementById("authTabRegister");
  const loginForm = document.getElementById("loginForm");
  const regForm = document.getElementById("registerForm");

  tabLogin.addEventListener("click", () => {
    tabLogin.classList.add("active");
    tabReg.classList.remove("active");
    loginForm.classList.remove("hidden");
    regForm.classList.add("hidden");
    showAuthError("");
  });

  tabReg.addEventListener("click", () => {
    tabReg.classList.add("active");
    tabLogin.classList.remove("active");
    regForm.classList.remove("hidden");
    loginForm.classList.add("hidden");
    showAuthError("");
  });

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAuthError("");
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        showAuthError(data.error || "Sign in failed.");
        return;
      }
      loginForm.reset();
      await enterAuthenticatedApp(data.user);
      showToast(`Welcome back, ${data.user.fullName}!`, "success");
    } catch {
      showAuthError("Unable to reach authentication server.");
    }
  });

  regForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAuthError("");
    const fullName = document.getElementById("regFullName").value.trim();
    const storeName = document.getElementById("regStoreName").value.trim();
    const email = document.getElementById("regEmail").value.trim();
    const password = document.getElementById("regPassword").value;
    const confirmPassword = document.getElementById("regConfirmPassword").value;

    if (password !== confirmPassword) {
      showAuthError("Passwords do not match.");
      return;
    }

    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName, storeName, email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        showAuthError(data.error || "Registration failed.");
        return;
      }
      regForm.reset();
      await enterAuthenticatedApp(data.user);
      showToast(`Store "${data.user.storeName}" created!`, "success");
    } catch {
      showAuthError("Unable to reach authentication server.");
    }
  });
}

async function bootstrapApp() {
  applyTheme();
  securityShield = initSecurityShield({
    onNotify: (msg, type) => showToast(msg, type),
    getUser: () => currentUser,
  });
  bindAuthControls();
  bindGlobalControls();

  try {
    const res = await fetch("/api/auth/me");
    if (res.ok) {
      const data = await res.json();
      if (data.authenticated && data.user) {
        await enterAuthenticatedApp(data.user);
        return;
      }
    }
  } catch {
    // Fallback to login screen
  }
  showAuthScreen();
}

bootstrapApp();
