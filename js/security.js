/**
 * Client-side Security Shield for ShopPulse AI:
 * - Blocks copy, cut, paste, drag/drop, right-click, text selection, and print shortcuts
 * - Detects PrintScreen / Snipping / DevTools shortcuts and activates Privacy Blur Curtain
 * - Blurs workspace when window loses focus (anti-snipping-tool protection)
 * - Renders a live user-specific anti-screenshot watermark overlay
 */

export function initSecurityShield({ onNotify, getUser }) {
  const stats = {
    blockedCopyPaste: 0,
    blockedScreenshots: 0,
    blockedContextMenu: 0,
    lastToastAt: 0,
    lockedByScreenshot: false,
  };

  function warnThrottled(msg) {
    const now = Date.now();
    if (now - stats.lastToastAt > 1800) {
      stats.lastToastAt = now;
      onNotify?.(msg, "warn");
    }
  }

  function showCurtain(reason, requireClick = false) {
    const curtain = document.getElementById("privacyCurtain");
    const reasonEl = document.getElementById("curtainReason");
    const unlockBtn = document.getElementById("curtainUnlockBtn");
    if (!curtain) return;
    if (reasonEl) reasonEl.textContent = reason;
    if (requireClick) {
      stats.lockedByScreenshot = true;
      unlockBtn?.classList.remove("hidden");
    } else if (!stats.lockedByScreenshot) {
      unlockBtn?.classList.add("hidden");
    }
    curtain.classList.remove("hidden");
    document.body.classList.add("privacy-blurred");
  }

  function hideCurtain(force = false) {
    if (stats.lockedByScreenshot && !force) return;
    stats.lockedByScreenshot = false;
    const curtain = document.getElementById("privacyCurtain");
    curtain?.classList.add("hidden");
    document.body.classList.remove("privacy-blurred");
  }

  document.getElementById("curtainUnlockBtn")?.addEventListener("click", () => {
    hideCurtain(true);
  });

  // 1. Block Copy, Cut, Paste, BeforeCopy/Paste, Drag & Drop everywhere
  for (const evt of ["copy", "cut", "paste", "beforecopy", "beforecut", "beforepaste", "dragstart", "drop"]) {
    document.addEventListener(
      evt,
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        stats.blockedCopyPaste += 1;
        warnThrottled("Security Policy: Copy, cut, and paste are disabled.");
      },
      true
    );
  }

  // 2. Block Right-Click Context Menu
  document.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      stats.blockedContextMenu += 1;
      warnThrottled("Security Policy: Right-click menu is disabled.");
    },
    true
  );

  // 3. Block text selection outside form inputs
  document.addEventListener(
    "selectstart",
    (e) => {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
    },
    true
  );

  // 4. Intercept PrintScreen, Snipping, Copy/Paste/Print/ViewSource/DevTools shortcuts
  function handleKeyBlock(e) {
    const key = (e.key || "").toLowerCase();
    const isCtrlOrMeta = e.ctrlKey || e.metaKey;
    const tag = e.target?.tagName;
    const isEditable = tag === "INPUT" || tag === "TEXTAREA";

    // PrintScreen key
    if (e.key === "PrintScreen" || e.keyCode === 44 || e.code === "PrintScreen") {
      e.preventDefault();
      e.stopPropagation();
      stats.blockedScreenshots += 1;
      navigator.clipboard?.writeText?.("Screenshot disabled by ShopPulse AI Security").catch(() => {});
      showCurtain("Screenshot / PrintScreen attempt detected and blocked.", true);
      warnThrottled("Screenshot attempt blocked by Store Security Shield.");
      return;
    }

    // Snipping tool / macOS screenshot combos
    if (
      (e.metaKey && e.shiftKey && ["s", "3", "4", "5"].includes(key)) ||
      (e.ctrlKey && e.shiftKey && key === "s")
    ) {
      e.preventDefault();
      e.stopPropagation();
      stats.blockedScreenshots += 1;
      showCurtain("Screen capture shortcut detected and blocked.", true);
      warnThrottled("Screen capture shortcut blocked.");
      return;
    }

    // Copy / Paste / Cut / Print / Save / View-source
    if (isCtrlOrMeta && ["c", "v", "x", "p", "s", "u"].includes(key)) {
      e.preventDefault();
      e.stopPropagation();
      if (key === "p") {
        stats.blockedScreenshots += 1;
        warnThrottled("Printing is disabled by Store Security Policy.");
      } else {
        stats.blockedCopyPaste += 1;
        warnThrottled("Copy, paste, and export shortcuts are disabled.");
      }
      return;
    }

    // Select All outside editable fields
    if (isCtrlOrMeta && key === "a" && !isEditable) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // DevTools shortcuts (F12, Ctrl+Shift+I/J/C)
    if (
      e.key === "F12" ||
      (isCtrlOrMeta && e.shiftKey && ["i", "j", "c"].includes(key))
    ) {
      e.preventDefault();
      e.stopPropagation();
      warnThrottled("Developer tools shortcut disabled in protected mode.");
    }
  }

  window.addEventListener("keydown", handleKeyBlock, true);
  window.addEventListener("keyup", (e) => {
    if (e.key === "PrintScreen" || e.keyCode === 44 || e.code === "PrintScreen") {
      handleKeyBlock(e);
    }
  }, true);

  // 5. Privacy blur when window loses focus (prevents external snipping tools capturing active view)
  window.addEventListener("blur", () => {
    if (!getUser?.()) return;
    showCurtain("Protected Store View Hidden — Click back into the window to resume.", false);
  });

  window.addEventListener("focus", () => {
    hideCurtain(false);
  });

  document.addEventListener("visibilitychange", () => {
    if (!getUser?.()) return;
    if (document.hidden) {
      showCurtain("Protected Store Tab Hidden — Return to resume session.", false);
    } else {
      hideCurtain(false);
    }
  });

  function updateWatermark() {
    const layer = document.getElementById("securityWatermark");
    if (!layer) return;
    const user = getUser?.();
    if (!user) {
      layer.innerHTML = "";
      return;
    }
    const label = `${user.email} • PROTECTED • NO SCREENSHOTS`;
    const cells = Array.from({ length: 18 }, () => `<span>${escapeText(label)}</span>`).join("");
    layer.innerHTML = cells;
  }

  function escapeText(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  return {
    getStats: () => ({ ...stats }),
    updateWatermark,
    hideCurtain: () => hideCurtain(true),
  };
}
