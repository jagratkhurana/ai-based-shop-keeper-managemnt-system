/**
 * AI Engine for ShopPulse AI: demand forecasting, reorder planning,
 * POS bundle upsells, pricing optimization, and natural-language Copilot.
 */

export function formatMoney(amount, currency = "₹") {
  const num = Number(amount || 0);
  const formatted = num.toLocaleString("en-IN", {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return `${currency}${formatted}`;
}

export function getProductAnalytics(product) {
  const velocity = Math.max(Number(product.dailyVelocity || 0.2), 0.1);
  const daysLeft = product.stock <= 0 ? 0 : Number((product.stock / velocity).toFixed(1));
  const marginPct = product.price > 0
    ? Number((((product.price - product.costPrice) / product.price) * 100).toFixed(1))
    : 0;
  const recommendedReorderQty = Math.max(
    Math.ceil(velocity * 7 - product.stock),
    product.minStock * 2 - product.stock,
    10
  );

  let status = "In Stock";
  if (product.stock <= 0) status = "Out of Stock";
  else if (product.stock <= product.minStock || daysLeft <= 2.5) status = "Low Stock";

  return {
    daysLeft,
    marginPct,
    recommendedReorderQty,
    status,
  };
}

export function getStoreInsights(state) {
  const urgentReorders = [];
  const slowMovers = [];
  const highMarginStars = [];

  for (const p of state.products) {
    const a = getProductAnalytics(p);
    if (a.status === "Out of Stock" || a.status === "Low Stock") {
      urgentReorders.push({ product: p, ...a });
    }
    if (p.dailyVelocity <= 0.5 && p.stock >= 15) {
      slowMovers.push({ product: p, ...a });
    }
    if (a.marginPct >= 25) {
      highMarginStars.push({ product: p, ...a });
    }
  }

  urgentReorders.sort((a, b) => a.daysLeft - b.daysLeft);
  highMarginStars.sort((a, b) => b.marginPct - a.marginPct);

  const totalKhata = state.customers.reduce((acc, c) => acc + Number(c.khataBalance || 0), 0);
  const pendingCustomers = state.customers.filter((c) => c.khataBalance > 0);

  return {
    urgentReorders,
    slowMovers,
    highMarginStars,
    totalKhata,
    pendingCustomers,
  };
}

export function getPosCartUpsells(cart, products) {
  if (!cart.length) return [];
  const inCartIds = new Set(cart.map((c) => c.productId));
  const inCartCategories = new Set(
    cart
      .map((c) => products.find((p) => p.id === c.productId)?.category)
      .filter(Boolean)
  );

  // Pair high-margin or complementary products not yet in cart
  const candidates = products
    .filter((p) => !inCartIds.has(p.id) && p.stock > 0)
    .map((p) => {
      const a = getProductAnalytics(p);
      let score = a.marginPct * 0.6 + p.dailyVelocity * 3;
      let reason = "Popular add-on";
      if (inCartCategories.has("Beverages") && p.category === "Snacks") {
        score += 30;
        reason = "Pairs well with tea/coffee";
      } else if (inCartCategories.has("Dairy") && p.category === "Beverages") {
        score += 25;
        reason = "Breakfast bundle match";
      } else if (inCartCategories.has("Groceries") && p.category === "Household") {
        score += 18;
        reason = "Monthly basket add-on";
      } else if (a.marginPct >= 30) {
        reason = `High margin (${a.marginPct}%)`;
      }
      return { product: p, score, reason };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  return candidates;
}

export function generateAiBriefingSummary(state) {
  const insights = getStoreInsights(state);
  const cur = state.settings.currency;
  const todayStr = new Date().toDateString();
  const todaySales = state.sales.filter(
    (s) => new Date(s.createdAt).toDateString() === todayStr
  );
  const todayRev = todaySales.reduce((sum, s) => sum + s.total, 0);

  const topUrgent = insights.urgentReorders[0];
  const urgentText = topUrgent
    ? `${insights.urgentReorders.length} items need restocking (most urgent: ${topUrgent.product.name}, ~${topUrgent.daysLeft}d left).`
    : "All inventory items are comfortably stocked.";

  return `Today's revenue is ${formatMoney(todayRev, cur)} across ${todaySales.length} orders. ${urgentText} Total customer Khata receivable is ${formatMoney(insights.totalKhata, cur)}.`;
}

export function askShopCopilot(query, state) {
  const q = query.toLowerCase().trim();
  const cur = state.settings.currency;
  const insights = getStoreInsights(state);

  // 1. Reorder / stockout query
  if (q.includes("reorder") || q.includes("stock") || q.includes("restock") || q.includes("low")) {
    if (!insights.urgentReorders.length) {
      return {
        text: "Great news! All products currently have healthy stock above their minimum thresholds.",
        actions: [{ label: "View Full Inventory", type: "navigate", payload: "inventory" }],
      };
    }
    const lines = insights.urgentReorders.slice(0, 5).map(
      (item, idx) =>
        `${idx + 1}. **${item.product.name}** — Stock: ${item.product.stock} (${item.daysLeft}d left) → Suggest ordering **${item.recommendedReorderQty} units**`
    );
    return {
      text: `Here is your **AI Priority Reorder Plan** based on daily sales velocity:\n\n${lines.join("\n")}`,
      actions: [
        { label: "Auto-Create Urgent PO", type: "create_urgent_po", payload: insights.urgentReorders[0].product.id },
        { label: "Open Suppliers & Orders", type: "navigate", payload: "suppliers" },
      ],
    };
  }

  // 2. Profit / margin / revenue query
  if (q.includes("profit") || q.includes("margin") || q.includes("revenue") || q.includes("sales")) {
    const totalRev = state.sales.reduce((s, x) => s + x.total, 0);
    const totalProfit = state.sales.reduce((s, x) => s + x.profit, 0);
    const stars = insights.highMarginStars.slice(0, 3).map(
      (s) => `• **${s.product.name}**: ${s.marginPct}% margin (${formatMoney(s.product.price - s.product.costPrice, cur)} profit/unit)`
    );
    return {
      text: `Across your recent **${state.sales.length} invoices**, total revenue is **${formatMoney(totalRev, cur)}** and net gross profit is **${formatMoney(totalProfit, cur)}**.\n\n**Top Margin Stars to Promote:**\n${stars.join("\n")}`,
      actions: [
        { label: "Open Analytics & Reports", type: "navigate", payload: "reports" },
        { label: "Launch Smart POS", type: "navigate", payload: "pos" },
      ],
    };
  }

  // 3. Khata / customer credit / dues
  if (q.includes("khata") || q.includes("credit") || q.includes("due") || q.includes("customer") || q.includes("udhaar")) {
    if (!insights.pendingCustomers.length) {
      return {
        text: "All customer Khata accounts are settled at zero balance!",
        actions: [{ label: "View Customers", type: "navigate", payload: "customers" }],
      };
    }
    const lines = insights.pendingCustomers
      .sort((a, b) => b.khataBalance - a.khataBalance)
      .map((c) => `• **${c.name}** (${c.phone}): **${formatMoney(c.khataBalance, cur)}** due`);
    return {
      text: `Total pending Khata receivable is **${formatMoney(insights.totalKhata, cur)}** across ${insights.pendingCustomers.length} customers:\n\n${lines.join("\n")}`,
      actions: [{ label: "Manage Customer Khata", type: "navigate", payload: "customers" }],
    };
  }

  // 4. Slow moving / combo / discount offers
  if (q.includes("slow") || q.includes("combo") || q.includes("offer") || q.includes("bundle") || q.includes("discount")) {
    const slow = insights.slowMovers.slice(0, 3);
    const slowList = slow.length
      ? slow.map((s) => `• **${s.product.name}** (${s.product.stock} in stock, ~${s.product.dailyVelocity}/day)`).join("\n")
      : "• All items are moving steadily!";
    return {
      text: `**Slow-Moving Inventory & Bundle Ideas:**\n${slowList}\n\n**AI Combo Idea:** Bundle *Organic Honey (500 g)* or *USB-C Cable* at a **5% checkout discount** for baskets over ${formatMoney(800, cur)} to clear high-margin stock faster.`,
      actions: [{ label: "Test Combo in Smart POS", type: "navigate", payload: "pos" }],
    };
  }

  // 5. Draft WhatsApp supplier message
  if (q.includes("whatsapp") || q.includes("draft") || q.includes("message") || q.includes("supplier")) {
    const first = insights.urgentReorders[0];
    if (!first) {
      return {
        text: "No urgent items need ordering right now, so no supplier message is required.",
        actions: [{ label: "View Suppliers", type: "navigate", payload: "suppliers" }],
      };
    }
    const sup = state.suppliers.find((s) => s.id === first.product.supplierId);
    const sameSupItems = insights.urgentReorders
      .filter((u) => u.product.supplierId === first.product.supplierId)
      .map((u) => `- ${u.product.name}: ${u.recommendedReorderQty} units`)
      .join("\n");

    return {
      text: `Here is a ready-to-send WhatsApp PO for **${sup ? sup.name : "your supplier"}**:\n\n> *"Hello ${sup ? sup.contact : "Team"}, this is ${state.settings.ownerName} from ${state.settings.storeName}. Please dispatch the following restock order today:*\n> *${sameSupItems.replace(/\n/g, " | ")}*\n> *Thank you!"*`,
      actions: [
        { label: "Create This PO Now", type: "create_urgent_po", payload: first.product.id },
      ],
    };
  }

  // 6. Pricing optimization
  if (q.includes("price") || q.includes("optimize") || q.includes("increase")) {
    const lowMarginFast = state.products
      .map((p) => ({ p, a: getProductAnalytics(p) }))
      .filter((x) => x.a.marginPct < 18 && x.p.dailyVelocity >= 2)
      .slice(0, 3);
    const list = lowMarginFast.length
      ? lowMarginFast
          .map(
            (x) =>
              `• **${x.p.name}**: Current ${formatMoney(x.p.price, cur)} (${x.a.marginPct}% margin) → Suggested **${formatMoney(Math.ceil(x.p.price * 1.04), cur)}** (+4%)`
          )
          .join("\n")
      : "• Your current pricing margins look well balanced!";
    return {
      text: `**AI Smart Pricing Analysis:**\nHigh-velocity essentials with thin margins can often sustain a small 3–4% adjustment without hurting demand:\n\n${list}`,
      actions: [{ label: "Adjust Prices in Inventory", type: "navigate", payload: "inventory" }],
    };
  }

  // Default intelligent summary
  return {
    text: `Here is a live snapshot of **${state.settings.storeName}**:\n• **Urgent Reorders:** ${insights.urgentReorders.length} items\n• **High-Margin Stars:** ${insights.highMarginStars.length} products (>25% margin)\n• **Pending Khata:** ${formatMoney(insights.totalKhata, cur)}\n\nAsk me about *"reorders"*, *"profit margins"*, *"Khata dues"*, *"combo offers"*, *"price optimization"*, or *"WhatsApp supplier order"*.`,
    actions: [
      { label: "What should I reorder today?", type: "prompt", payload: "What should I reorder today?" },
      { label: "Show Khata dues", type: "prompt", payload: "Who owes Khata credit?" },
    ],
  };
}
