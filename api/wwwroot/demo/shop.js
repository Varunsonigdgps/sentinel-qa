// ShopLite: the deliberately imperfect app that Sentinel QA tests.
(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const requested = params.get("variant");
  const variant = ["v2", "custom"].includes(requested) ? requested : "v1";

  const PRODUCTS = [
    { sku: "KB-01", name: "Mechanical Keyboard", price: 59.0 },
    { sku: "MS-02", name: "Wireless Mouse", price: 24.5 },
    { sku: "HD-03", name: "USB-C Hub", price: 32.0 },
    { sku: "MN-04", name: "27-inch Monitor", price: 189.99 },
    { sku: "HS-05", name: "Noise-Cancelling Headset", price: 79.0 },
  ];
  const RECS = ["Laptop Stand", "Desk Mat", "Webcam 1080p"];

  const $ = (id) => document.getElementById(id);
  // Grab elements before renaming so app logic keeps working in both variants.
  const el = {};
  ["email", "password", "login-btn", "login-error", "login-section", "shop-section",
   "search-box", "product-list", "load-recs", "recs-list", "coupon-input", "apply-coupon",
   "coupon-status", "cart-total", "cart-count", "checkout-btn", "order-confirmation", "welcome",
   "variant-tag"].forEach((id) => (el[id] = $(id)));

  // v2 = "the front-end team refactored the markup": ids, names and classes the
  // tests rely on change, while visible text, types and placeholders stay similar,
  // which is what self-healing uses to find them again. "custom" = renames the user
  // designed in the dashboard's UI Lab (?renames=<json> previews unsaved changes).
  function applyRenames(renames) {
    for (const [key, r] of Object.entries(renames || {})) {
      const node = el[key];
      if (!node || !r) continue;
      if (r.id) node.id = r.id;
      if (typeof r.name === "string" && r.name) node.name = r.name;
      if (typeof r.cls === "string" && r.cls) node.className = r.cls;
      if (typeof r.text === "string" && r.text && node.tagName === "BUTTON") node.textContent = r.text;
    }
  }

  async function loadRenames() {
    if (variant === "v2") return window.SHOP_V2_RENAMES;
    if (variant !== "custom") return {};
    if (params.get("renames")) {
      try { return JSON.parse(params.get("renames")); } catch { return {}; }
    }
    try {
      const res = await fetch("/api/lab");
      return res.ok ? (await res.json()).renames : {};
    } catch { return {}; }
  }

  const labels = { v1: "UI v1 (original)", v2: "UI v2 (refactored)", custom: "UI Lab (custom)" };
  el["variant-tag"].textContent = labels[variant];

  let cart = [];
  let discount = 0;

  function money(n) { return "$" + n.toFixed(2); }

  function renderCart() {
    const total = cart.reduce((s, p) => s + p.price, 0) * (1 - discount);
    el["cart-count"].textContent = String(cart.length);
    el["cart-total"].textContent = money(total);
  }

  function renderProducts(filter) {
    const q = (filter || "").trim().toLowerCase();
    el["product-list"].innerHTML = "";
    PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)).forEach((p) => {
      const li = document.createElement("li");
      li.className = "product";
      li.dataset.sku = p.sku;
      li.innerHTML = `<span class="product-name">${p.name}</span>
        <span>${money(p.price)} <button class="btn add-to-cart" type="button" data-sku="${p.sku}">Add to cart</button></span>`;
      el["product-list"].appendChild(li);
    });
  }

  el["login-btn"].addEventListener("click", () => {
    const email = el["email"].value.trim();
    const pass = el["password"].value;
    if (email === "demo@shoplite.test" && pass === "demo123") {
      el["login-section"].hidden = true;
      el["shop-section"].hidden = false;
      el["welcome"].textContent = "Welcome back, Demo";
      renderProducts("");
    } else {
      el["login-error"].hidden = false;
      el["login-error"].textContent = "Invalid email or password";
    }
  });

  el["search-box"].addEventListener("input", (e) => renderProducts(e.target.value));

  el["product-list"].addEventListener("click", (e) => {
    const btn = e.target.closest(".add-to-cart");
    if (!btn) return;
    cart.push(PRODUCTS.find((p) => p.sku === btn.dataset.sku));
    renderCart();
  });

  // Flaky by design: recommendations arrive after 200-2600 ms.
  el["load-recs"].addEventListener("click", () => {
    el["recs-list"].innerHTML = "";
    const delay = 200 + Math.floor(Math.random() * 2400);
    setTimeout(() => {
      RECS.forEach((r) => {
        const li = document.createElement("li");
        li.className = "rec-item";
        li.textContent = r;
        el["recs-list"].appendChild(li);
      });
    }, delay);
  });

  // Intermittent backend: the coupon service fails ~30% of the time and logs a console error.
  el["apply-coupon"].addEventListener("click", () => {
    const code = el["coupon-input"].value.trim().toUpperCase();
    el["coupon-status"].textContent = "Checking...";
    setTimeout(() => {
      if (Math.random() < 0.3) {
        console.error("CouponService: 503 Service Unavailable (upstream timeout)");
        el["coupon-status"].textContent = "Coupon service unavailable, try again";
        return;
      }
      if (code === "SAVE10") {
        discount = 0.1;
        el["coupon-status"].textContent = "SAVE10 applied: 10% off";
      } else {
        el["coupon-status"].textContent = "Invalid coupon";
      }
      renderCart();
    }, 300);
  });

  el["checkout-btn"].addEventListener("click", () => {
    if (cart.length === 0) {
      el["order-confirmation"].hidden = false;
      el["order-confirmation"].textContent = "Your cart is empty";
      return;
    }
    const orderId = "SL-" + Math.floor(100000 + Math.random() * 900000);
    el["order-confirmation"].hidden = false;
    el["order-confirmation"].textContent = `Order ${orderId} confirmed. Total ${el["cart-total"].textContent}`;
    cart = [];
    renderCart();
  });

  renderCart();

  // Hold the page as "loading" until renames are applied, so tests never see a half-renamed DOM.
  document.body.dataset.ready = "false";
  loadRenames().then((renames) => {
    applyRenames(renames);
    // ?showIds=1 (used by the UI Lab preview) labels each tested element with its current id.
    if (params.get("showIds") === "1") {
      el["login-section"].hidden = false;
      el["shop-section"].hidden = false;
      renderProducts("");
      for (const item of window.SHOP_ELEMENTS) {
        const node = el[item.key];
        const badge = document.createElement("span");
        badge.className = "id-badge" + (node.id !== item.id ? " changed" : "");
        badge.textContent = "#" + node.id;
        node.insertAdjacentElement("afterend", badge);
      }
    }
    document.body.dataset.ready = "true";
  });
})();
