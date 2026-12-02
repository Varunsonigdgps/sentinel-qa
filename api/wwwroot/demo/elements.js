// Shared catalogue of the ShopLite elements the tests use.
// Loaded by the demo app (to apply renames) and by the website's UI Lab and
// match calculator. "locatorKey" is the name the Selenium tests use for it.
window.SHOP_ELEMENTS = [
  { key: "email",        locatorKey: "login.email",       label: "Email field",            tag: "input",  type: "email",    id: "email",        name: "email",    cls: "",                text: "",                     placeholder: "you@example.com", ariaLabel: "",              ancestorId: "login-section" },
  { key: "password",     locatorKey: "login.password",    label: "Password field",         tag: "input",  type: "password", id: "password",     name: "password", cls: "",                text: "",                     placeholder: "Password",        ariaLabel: "",              ancestorId: "login-section" },
  { key: "login-btn",    locatorKey: "login.submit",      label: "Log in button",          tag: "button", type: "button",   id: "login-btn",    name: "",         cls: "btn btn-primary", text: "Log in",               placeholder: "",                ariaLabel: "",              ancestorId: "login-section" },
  { key: "search-box",   locatorKey: "shop.search",       label: "Product search box",     tag: "input",  type: "search",   id: "search-box",   name: "q",        cls: "",                text: "",                     placeholder: "Search products", ariaLabel: "Search products", ancestorId: "shop-section" },
  { key: "load-recs",    locatorKey: "shop.recs_button",  label: "Recommendations button", tag: "button", type: "button",   id: "load-recs",    name: "",         cls: "btn",             text: "Show recommendations", placeholder: "",                ariaLabel: "",              ancestorId: "shop-section" },
  { key: "coupon-input", locatorKey: "shop.coupon_input", label: "Coupon field",           tag: "input",  type: "text",     id: "coupon-input", name: "coupon",   cls: "",                text: "",                     placeholder: "Coupon code",     ariaLabel: "Coupon code",   ancestorId: "shop-section" },
  { key: "apply-coupon", locatorKey: "shop.coupon_apply", label: "Apply coupon button",    tag: "button", type: "button",   id: "apply-coupon", name: "",         cls: "btn",             text: "Apply coupon",         placeholder: "",                ariaLabel: "",              ancestorId: "shop-section" },
  { key: "checkout-btn", locatorKey: "shop.checkout",     label: "Place order button",     tag: "button", type: "button",   id: "checkout-btn", name: "",         cls: "btn btn-primary", text: "Place order",          placeholder: "",                ariaLabel: "",              ancestorId: "shop-section" },
];

// The built-in "v2" refactor: what a front-end team might plausibly rename.
window.SHOP_V2_RENAMES = {
  "email":        { id: "user-email",     name: "userEmail" },
  "password":     { id: "user-pass",      name: "userPassword" },
  "login-btn":    { id: "signin-submit",  cls: "btn btn-primary btn-signin", text: "Sign in" },
  "search-box":   { id: "product-search", name: "query" },
  "load-recs":    { id: "recs-trigger" },
  "coupon-input": { id: "promo-code",     name: "promo" },
  "apply-coupon": { id: "promo-apply" },
  "checkout-btn": { id: "place-order",    cls: "btn btn-primary btn-checkout", text: "Place your order" },
};
