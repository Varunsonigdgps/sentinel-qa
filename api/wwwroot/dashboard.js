// Sentinel QA website: plain JavaScript (no framework), talks to the ASP.NET Core API.
(() => {
  "use strict";

  // ------------------------------------------------------------------ constants
  const ELEMENTS = window.SHOP_ELEMENTS;
  const V2 = window.SHOP_V2_RENAMES;
  const TESTS = [
    ["test_login_valid_user", "Log in with a valid account"],
    ["test_login_rejects_bad_password", "Reject a wrong password"],
    ["test_search_filters_products", "Search filters the product list"],
    ["test_add_items_updates_cart", "Adding items updates the cart"],
    ["test_recommendations_load", "Recommendations appear", "flaky on purpose: random delay"],
    ["test_coupon_applies_discount", "Coupon gives 10% off", "unreliable coupon service"],
    ["test_checkout_confirms_order", "Checkout confirms the order"],
  ];
  const TEST_LABEL = Object.fromEntries(TESTS.map(([n, l]) => [n, l]));
  const VARIANT_LABEL = { v1: "original UI", v2: "refactored UI", custom: "UI Lab design" };
  const WEIGHTS = { tag: 2, type: 1.5, text: 3, placeholder: 2, ariaLabel: 2, id: 1.5, name: 1.5, classes: 1, ancestorId: 1.5 };
  const RESERVED_IDS = ["login-section", "shop-section", "login-error", "welcome", "product-list", "recs-list",
    "coupon-status", "cart-total", "cart-count", "order-confirmation", "variant-tag"];
  const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,59}$/;

  const state = {
    runner: null, wasRunning: false, pollTimer: null, frameVersion: 0, lastRunDetail: null,
    settings: { variant: "v1", threshold: 0.6, attempts: 2 },
    lab: { saved: {}, draft: {} },
    runs: [], selectedRun: null,
  };

  // ------------------------------------------------------------------ helpers
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  // Every value from the server goes through esc() before reaching innerHTML (prevents XSS).
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtTime = (iso) => iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  const fmtMs = (ms) => ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : ms + " ms";
  const pct = (n, d) => d ? Math.round((100 * n) / d) : 0;
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  async function api(path, options = {}) {
    const res = await fetch("/api" + path, { cache: "no-store", headers: { "Content-Type": "application/json" }, ...options });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `${res.status} ${res.statusText}`);
    }
    return res.status === 204 ? null : res.json();
  }

  let toastTimer;
  function toast(message, kind = "") {
    const t = $("#toast");
    t.textContent = message;
    t.className = "toast " + kind;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 4200);
  }

  // ------------------------------------------------------------------ routing
  const onEnter = {
    home: () => refreshAll(),
    run: () => renderRunView(),
    lab: () => loadLab(),
    results: () => { localStorage.setItem("sq-visited-results", "1"); refreshAll(); },
    how: () => renderCalc(),
  };

  function route() {
    const view = (location.hash.slice(1) || "home").split("/")[0];
    const target = onEnter[view] ? view : "home";
    $$(".view").forEach((v) => (v.hidden = v.dataset.view !== target));
    $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === target));
    onEnter[target]();
    window.scrollTo({ top: 0 });
  }
  window.addEventListener("hashchange", route);

  // ------------------------------------------------------------------ data
  async function refreshAll() {
    const [stats, flaky, healing, runs] = await Promise.all([
      api("/stats"), api("/flaky"), api("/healing"), api("/runs?limit=50")]);
    state.runs = runs;
    renderKpis($("#kpis"), stats, flaky);
    renderKpis($("#home-kpis"), stats, flaky);
    renderTrend(stats.recent);
    renderFlaky(flaky);
    renderHealing(healing);
    renderRuns(runs);
    renderSteps();
  }

  // ------------------------------------------------------------------ home: guided steps
  function renderSteps() {
    const finished = state.runs.filter((r) => r.status !== "running");
    const v1 = finished.find((r) => r.appVariant === "v1");
    const firstV1 = [...finished].reverse().find((r) => r.appVariant === "v1");
    const broken = firstV1 && finished.find((r) => r.appVariant !== "v1" && r.runId > firstV1.runId);
    const visited = localStorage.getItem("sq-visited-results") === "1" && broken;
    const running = state.runner?.running ? state.runner.variant : null;

    const done = [!!v1, !!broken, !!visited];
    const current = done.indexOf(false);
    const summary = (r) => r ? `${r.passed} passed, ${r.healed} healed, ${r.failed} failed (run #${r.runId})` : "";
    const status = [
      running === "v1" ? ["running", "Running now..."] : v1 ? ["ok", "Done: " + summary(v1)] : ["", ""],
      running && running !== "v1" ? ["running", "Running now..."] : broken ? ["ok", "Done: " + summary(broken)] : ["", ""],
      visited ? ["ok", "Done. Try the UI Lab next!"] : ["", ""],
    ];
    $$(".step").forEach((card, i) => {
      card.classList.toggle("done", done[i]);
      card.classList.toggle("current", i === current);
      const s = $("[data-status]", card);
      s.className = "step-status " + status[i][0];
      s.textContent = status[i][1];
      const btn = $("button", card);
      if (btn) btn.disabled = !!running;
    });
    if (!v1 && !running) $(".step[data-step='2'] .step-status").textContent = "Tip: do step 1 first so there is something to heal from.";
  }

  $("#cta-demo").addEventListener("click", (e) => {
    e.preventDefault();
    $("#steps-title").scrollIntoView({ behavior: "smooth" });
  });
  $$("[data-run]").forEach((b) => b.addEventListener("click", () => startRun(b.dataset.run)));
  $("#run-indicator").addEventListener("click", () => (location.hash = "#run"));

  // ------------------------------------------------------------------ run view: settings
  function thresholdHelp(t) {
    if (t < 0.5) return "Lenient: heals even weak matches. Fewer false failures, but a higher risk of using the wrong element.";
    if (t <= 0.7) return "Balanced (recommended): heals real renames, refuses unrelated elements.";
    return "Strict: only near-identical elements are accepted. Bigger UI changes will fail the test.";
  }

  function syncSettingsUi() {
    const s = state.settings;
    $$("input[name=variant]").forEach((r) => (r.checked = r.value === s.variant));
    $("#preview-link").href = `/demo/?variant=${s.variant}`;
    $("#threshold").value = s.threshold;
    $("#threshold-value").textContent = Math.round(s.threshold * 100) + "%";
    $("#threshold-help").textContent = thresholdHelp(s.threshold);
    $$("#attempts button").forEach((b) => {
      const on = Number(b.dataset.attempts) === s.attempts;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", on);
    });
    localStorage.setItem("sq-settings", JSON.stringify(s));
  }

  $$("input[name=variant]").forEach((r) => r.addEventListener("change", () => { state.settings.variant = r.value; syncSettingsUi(); }));
  $("#threshold").addEventListener("input", (e) => { state.settings.threshold = Number(e.target.value); syncSettingsUi(); renderCalc(); });
  $$("#attempts button").forEach((b) => b.addEventListener("click", () => { state.settings.attempts = Number(b.dataset.attempts); syncSettingsUi(); }));
  $("#run-btn").addEventListener("click", () => startRun(state.settings.variant));

  async function startRun(variant) {
    state.settings.variant = variant;
    syncSettingsUi();
    try {
      await api("/trigger", { method: "POST", body: JSON.stringify({
        variant, threshold: state.settings.threshold, attempts: state.settings.attempts }) });
      state.frameVersion = 0;
      state.lastRunDetail = null;
      $("#live-frame").hidden = true;
      $("#live-placeholder").hidden = false;
      $("#live-placeholder").textContent = "Starting Chrome...";
      toast(`Running 7 tests on the ${VARIANT_LABEL[variant]}`);
      if (location.hash !== "#run") location.hash = "#run";
      startPolling();
    } catch (err) {
      toast("Could not start the run: " + err.message, "error");
    }
  }

  // ------------------------------------------------------------------ run view: live progress
  function startPolling() {
    clearTimeout(state.pollTimer);
    const tick = async () => {
      try { await poll(); } catch { /* server restarting: try again */ }
      state.pollTimer = setTimeout(tick, state.runner?.running ? 900 : 4000);
    };
    tick();
  }

  async function poll() {
    const r = await api("/trigger");
    state.runner = r;
    $("#run-indicator").hidden = !r.running;
    $("#run-btn").disabled = r.running;
    if (!r.runId) state.lastRunDetail = null;
    else {
      const detail = await api(`/runs/${r.runId}`).catch(() => null);
      // Ignore a response that belongs to an older run (a run may have started meanwhile).
      if (detail && detail.run.runId === state.runner?.runId) state.lastRunDetail = detail;
    }

    if (r.frame && r.frame.version !== state.frameVersion) {
      state.frameVersion = r.frame.version;
      const img = $("#live-frame");
      img.src = `/api/live/frame?v=${r.frame.version}`;
      img.hidden = false;
      $("#live-placeholder").hidden = true;
      $("#live-note").textContent = r.frame.note ? `${TEST_LABEL[r.frame.testName] || r.frame.testName}: ${r.frame.note}` : " ";
    }
    renderRunView();
    if (state.wasRunning && !r.running) {
      const run = state.lastRunDetail?.run;
      if (run) toast(`Run #${run.runId} finished: ${run.passed} passed, ${run.healed} healed, ${run.failed} failed`);
      refreshAll();
      if (!$("[data-view=lab]").hidden) loadLab();
    }
    state.wasRunning = r.running;
    renderSteps();
  }

  function renderRunView() {
    const r = state.runner;
    const detail = state.lastRunDetail;
    const results = Object.fromEntries((detail?.results || []).map((x) => [x.testName, x]));
    const healedBy = (name) => (detail?.healing || []).filter((h) => h.testName === name).length;
    const output = r?.output || [];
    const currentLine = [...output].reverse().find((l) => l.startsWith("RUNNING "));
    const current = r?.running && currentLine ? currentLine.slice(8).trim() : null;

    $("#live-title").textContent = r?.startedAt
      ? `${r.running ? "Running on the" : "Last run: the"} ${VARIANT_LABEL[r.variant] || r.variant}${r.runId ? ` (run #${r.runId})` : ""}`
      : "Live run";
    const chip = $("#live-chip");
    const failed = detail?.results?.some((x) => x.status === "failed");
    chip.className = "chip " + (!r?.startedAt ? "" : r.running ? "running" : failed || r.exitCode ? "failed" : "passed");
    chip.textContent = !r?.startedAt ? "idle" : r.running ? "running" : failed ? "finished with failures"
      : r.exitCode && !detail ? "could not run" : "all tests passed";
    $("#browser-url").textContent = r?.variant ? `localhost/demo/?variant=${r.variant}` : "headless Chrome";

    const doneCount = Object.keys(results).length;
    $("#progress-bar").style.width = (r?.running ? pct(doneCount, TESTS.length) : r?.startedAt ? 100 : 0) + "%";

    $("#checklist").innerHTML = TESTS.map(([name, label, note]) => {
      const res = results[name];
      const st = res ? res.status : name === current ? "running" : "";
      const icon = { passed: "✓", healed: "✓", failed: "✕", running: "" }[st] ?? "";
      const extra = res ? `${fmtMs(res.durationMs)}${res.attempts > 1 ? `, ${res.attempts} attempts` : ""}${healedBy(name) ? `, healed ${healedBy(name)}` : ""}`
        : note || "";
      return `<li class="${st}"><span class="icon">${icon}</span><span>${esc(label)}<small>${esc(extra)}</small></span></li>`;
    }).join("");

    $("#live-log").textContent = output.join("\n");
    const run = detail?.run;
    $("#run-summary").innerHTML = run && !r?.running && run.status !== "running" ? `
      <div class="summary-banner ${run.failed ? "bad" : ""}">
        <b>${run.failed ? "Done, with failures" : run.healed ? "All tests passed thanks to self-healing" : "All tests passed"}</b>
        <span>${plural(run.passed, "passed")} · ${run.healed} healed · ${run.failed} failed</span>
        <a class="btn btn-primary" href="#results" data-open-run="${run.runId}">See details</a></div>`
      : r?.startedAt && !r.running && r.exitCode && !detail
        ? `<div class="summary-banner bad"><b>The runner could not start.</b><span>Open the runner log below for the error.</span></div>` : "";
    const open = $("[data-open-run]");
    if (open) open.addEventListener("click", () => setTimeout(() => showRun(Number(open.dataset.openRun)), 150));
  }

  // ------------------------------------------------------------------ UI Lab
  const ALTERNATIVES = {
    "email": { id: ["user-email", "login-mail", "emailAddress", "account-email", "field-mail"], name: ["userEmail", "mail", "login_email"] },
    "password": { id: ["user-pass", "pwd", "login-password", "secret-field", "passcode"], name: ["userPassword", "pwd", "pass"] },
    "login-btn": { id: ["signin-submit", "btn-login", "auth-go", "submit-login", "cta-signin"], text: ["Sign in", "Log in now", "Continue", "Login", "Enter"] },
    "search-box": { id: ["product-search", "q-input", "searchField", "catalog-filter"], name: ["query", "search", "term"] },
    "load-recs": { id: ["recs-trigger", "show-recs", "btn-suggestions", "more-like-this"], text: ["Show recommendations", "See suggestions", "You may also like", "Recommended for you"] },
    "coupon-input": { id: ["promo-code", "voucher", "discount-code", "coupon-field"], name: ["promo", "voucher", "code"] },
    "apply-coupon": { id: ["promo-apply", "redeem-btn", "use-voucher", "coupon-go"], text: ["Apply coupon", "Redeem", "Apply code", "Use voucher"] },
    "checkout-btn": { id: ["place-order", "checkout-submit", "buy-now", "order-go"], text: ["Place your order", "Buy now", "Complete purchase", "Place order"] },
  };
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const clone = (o) => JSON.parse(JSON.stringify(o || {}));

  async function loadLab() {
    try {
      const { renames } = await api("/lab");
      state.lab.saved = renames || {};
      if (!state.lab.dirty) state.lab.draft = clone(state.lab.saved);
    } catch (err) { toast("Could not load the UI Lab: " + err.message, "error"); }
    renderLab();
    renderLabResults();
  }

  function labValue(key, field) {
    const original = ELEMENTS.find((e) => e.key === key);
    return state.lab.draft[key]?.[field] ?? (field === "text" ? original.text : original[field]);
  }

  function setLab(key, field, value) {
    const original = ELEMENTS.find((e) => e.key === key);
    const base = field === "text" ? original.text : original[field];
    const entry = state.lab.draft[key] || {};
    if (value.trim() === "" || value.trim() === base) delete entry[field]; else entry[field] = value.trim();
    if (Object.keys(entry).length) state.lab.draft[key] = entry; else delete state.lab.draft[key];
    state.lab.dirty = JSON.stringify(state.lab.draft) !== JSON.stringify(state.lab.saved);
  }

  function validateLab() {
    const errors = {};
    const ids = {};
    for (const e of ELEMENTS) {
      const id = labValue(e.key, "id");
      if (!ID_RE.test(id)) errors[e.key + ".id"] = `id "${id}" must start with a letter and use only letters, digits, - or _`;
      else if (RESERVED_IDS.includes(id)) errors[e.key + ".id"] = `id "${id}" is already used by another part of the page`;
      else if (ids[id]) errors[e.key + ".id"] = `id "${id}" is used twice`;
      ids[id] = true;
      const name = labValue(e.key, "name");
      if (e.name && name && !ID_RE.test(name)) errors[e.key + ".name"] = `name "${name}" has invalid characters`;
      if (e.tag === "button" && labValue(e.key, "text").length > 40) errors[e.key + ".text"] = "Button text must be 40 characters or fewer";
    }
    return errors;
  }

  function renderLab() {
    const errors = validateLab();
    $("#lab-rows").innerHTML = ELEMENTS.map((e) => {
      const cell = (field, enabled) => {
        if (!enabled) return `<td><input disabled value="–" aria-label="not applicable"></td>`;
        const v = labValue(e.key, field);
        const base = field === "text" ? e.text : e[field];
        const cls = errors[`${e.key}.${field}`] ? "invalid" : v !== base ? "changed" : "";
        return `<td><input class="${cls}" data-key="${e.key}" data-field="${field}" value="${esc(v)}" spellcheck="false"
          aria-label="${esc(e.label)} ${field}" title="Original: ${esc(base)}"></td>`;
      };
      return `<tr><td class="el-label"><b>${esc(e.label)}</b><small>#${esc(e.id)}</small></td>
        ${cell("id", true)}${cell("name", !!e.name)}${cell("text", e.tag === "button")}
        <td data-result="${e.key}"><span class="muted">–</span></td></tr>`;
    }).join("");
    $$("#lab-rows input[data-key]").forEach((input) => input.addEventListener("input", () => {
      setLab(input.dataset.key, input.dataset.field, input.value);
      const errs = validateLab();
      const k = `${input.dataset.key}.${input.dataset.field}`;
      const original = ELEMENTS.find((x) => x.key === input.dataset.key);
      const base = input.dataset.field === "text" ? original.text : original[input.dataset.field];
      input.className = errs[k] ? "invalid" : input.value.trim() !== base && input.value.trim() !== "" ? "changed" : "";
      showLabErrors(errs);
      updateLabChrome();
      schedulePreview();
    }));
    showLabErrors(errors);
    updateLabChrome();
    updatePreview();
  }

  function showLabErrors(errors) {
    const list = Object.values(errors);
    $("#lab-error").hidden = !list.length;
    $("#lab-error").textContent = list.join(" · ");
  }

  function updateLabChrome() {
    const changed = Object.keys(state.lab.draft).length;
    $("#lab-dirty").textContent = state.lab.dirty ? "Unsaved changes" : changed ? `${plural(changed, "element")} renamed, saved` : "No renames yet";
    const invalid = Object.keys(validateLab()).length > 0;
    $("#lab-save").disabled = invalid || !state.lab.dirty;
    $("#lab-save-run").disabled = invalid || !!state.runner?.running;
  }

  let previewTimer;
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(updatePreview, 350); }
  function updatePreview() {
    const src = `/demo/?variant=custom&showIds=1&renames=${encodeURIComponent(JSON.stringify(state.lab.draft))}`;
    if ($("#lab-preview").getAttribute("src") !== src) $("#lab-preview").setAttribute("src", src);
  }

  async function saveLab() {
    const errors = validateLab();
    if (Object.keys(errors).length) { showLabErrors(errors); return false; }
    try {
      const { renames } = await api("/lab", { method: "PUT", body: JSON.stringify({ renames: state.lab.draft }) });
      state.lab.saved = renames;
      state.lab.draft = clone(renames);
      state.lab.dirty = false;
      updateLabChrome();
      toast("UI Lab design saved");
      return true;
    } catch (err) {
      $("#lab-error").hidden = false;
      $("#lab-error").textContent = err.message;
      return false;
    }
  }

  function replaceDraft(next) {
    state.lab.draft = next;
    state.lab.dirty = JSON.stringify(state.lab.draft) !== JSON.stringify(state.lab.saved);
    renderLab();
  }

  $("#lab-random").addEventListener("click", () => {
    const next = {};
    for (const e of ELEMENTS) {
      const alt = ALTERNATIVES[e.key];
      const entry = { id: pick(alt.id) };
      if (alt.name && Math.random() < 0.8) entry.name = pick(alt.name);
      if (alt.text && Math.random() < 0.6) entry.text = pick(alt.text);
      if (entry.text === e.text) delete entry.text;
      next[e.key] = entry;
    }
    replaceDraft(next);
  });
  $("#lab-v2").addEventListener("click", () => {
    const next = {};
    for (const [k, v] of Object.entries(V2)) {
      next[k] = {};
      for (const f of ["id", "name", "text"]) if (v[f]) next[k][f] = v[f];
    }
    replaceDraft(next);
  });
  $("#lab-reset").addEventListener("click", () => replaceDraft({}));
  $("#lab-save").addEventListener("click", saveLab);
  $("#lab-save-run").addEventListener("click", async () => { if (await saveLab()) startRun("custom"); });

  async function renderLabResults() {
    const run = state.runs.find((r) => r.appVariant === "custom" && r.status !== "running")
      || (await api("/runs?limit=50").catch(() => [])).find((r) => r.appVariant === "custom" && r.status !== "running");
    if (!run) return;
    const detail = await api(`/runs/${run.runId}`).catch(() => null);
    if (!detail) return;
    for (const e of ELEMENTS) {
      const cell = $(`[data-result="${e.key}"]`);
      if (!cell) continue;
      const heal = detail.healing.find((h) => h.locatorKey === e.locatorKey);
      const lost = detail.results.find((r) => r.status === "failed" && (r.errorMessage || "").includes(`[${e.locatorKey}]`));
      cell.innerHTML = heal ? `<span class="chip healed" title="${esc(heal.oldLocator)} → ${esc(heal.newLocator)}">healed ${Math.round(heal.confidence * 100)}%</span>`
        : lost ? `<span class="chip failed" title="Self-healing was not confident enough">not found</span>`
        : state.lab.saved[e.key]?.id
          ? `<span class="chip passed" title="Healed in an earlier run; the repaired locator is remembered in SQL Server">found (remembered)</span>`
          : `<span class="chip passed">found</span>`;
      cell.title = `Run #${run.runId}`;
    }
  }

  // ------------------------------------------------------------------ results
  function renderKpis(target, stats, flaky) {
    const t = stats.totals;
    const ok = t.passed + t.healed;
    const worst = flaky.find((f) => f.flakinessPct > 0);
    const tiles = [
      ["Test runs", t.runs, `${t.executions} test executions`],
      ["Pass rate", t.executions ? pct(ok, t.executions) + "%" : "–", `${ok} of ${t.executions} passed`],
      ["Locators self-healed", t.healingEvents, `${t.healed} tests saved from false failures`],
      ["Failures", t.failed, "after automatic retries"],
      ["Flakiest test", worst ? worst.flakinessPct + "%" : "–", worst ? TEST_LABEL[worst.testName] || worst.testName : "no flips yet"],
    ];
    target.innerHTML = tiles.map(([label, value, foot]) => `
      <div class="kpi"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>
      <div class="foot" title="${esc(foot)}">${esc(foot)}</div></div>`).join("");
  }

  function renderTrend(recent) {
    if (!recent.length) {
      $("#trend").innerHTML = `<p class="empty">No runs yet. Start with the <a href="#home">guided demo</a>.</p>`;
      return;
    }
    const W = 1000, H = 220, padL = 34, padB = 34, padT = 10;
    const max = Math.max(...recent.map((r) => r.passed + r.healed + r.failed), 1);
    const slot = (W - padL) / Math.max(recent.length, 8);
    const barW = Math.min(46, slot * 0.62);
    const y = (v) => padT + (H - padB - padT) * (1 - v / max);
    let grid = "";
    for (let v = 0; v <= max; v += Math.max(1, Math.ceil(max / 4))) {
      grid += `<line class="gridline" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/>
               <text x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    }
    const cols = recent.map((r, i) => {
      const x = padL + i * slot + (slot - barW) / 2;
      let base = 0, rects = "";
      for (const [key, val] of [["passed", r.passed], ["healed", r.healed], ["failed", r.failed]]) {
        if (!val) continue;
        rects += `<rect class="bar-${key}" x="${x}" y="${y(base + val)}" width="${barW}" height="${Math.max(0, y(base) - y(base + val) - 1)}" rx="2"/>`;
        base += val;
      }
      const v = r.appVariant === "custom" ? "lab" : r.appVariant;
      return `<g class="col" data-run="${r.runId}" tabindex="0" role="button" aria-label="Open run ${r.runId}">
        <title>Run #${r.runId} (${esc(VARIANT_LABEL[r.appVariant] || r.appVariant)}): ${r.passed} passed, ${r.healed} healed, ${r.failed} failed</title>
        <rect x="${padL + i * slot}" y="${padT}" width="${slot}" height="${H - padT}" fill="transparent"/>${rects}
        <text x="${x + barW / 2}" y="${H - 18}" text-anchor="middle">#${r.runId}</text>
        <text x="${x + barW / 2}" y="${H - 5}" text-anchor="middle">${esc(v)}</text></g>`;
    }).join("");
    $("#trend").innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMinYMid meet" role="img"
      aria-label="Passed, healed and failed tests per run">${grid}${cols}</svg>`;
    $$("#trend .col").forEach((g) => {
      g.addEventListener("click", () => showRun(Number(g.dataset.run)));
      g.addEventListener("keydown", (e) => { if (e.key === "Enter") showRun(Number(g.dataset.run)); });
    });
  }

  function renderFlaky(rows) {
    if (!rows.length) { $("#flaky").innerHTML = `<p class="empty">Run the suite a few times to measure flakiness.</p>`; return; }
    $("#flaky").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Test</th><th class="num">Runs</th><th>Pass rate</th>
      <th class="num">Flips</th><th class="num">Flakiness</th></tr></thead><tbody>${rows.map((r) => {
        const cls = r.flakinessPct >= 40 ? "flaky-high" : r.flakinessPct > 0 ? "flaky-mid" : "";
        return `<tr><td title="${esc(r.testName)}">${esc(TEST_LABEL[r.testName] || r.testName)}</td><td class="num">${r.executions}</td>
          <td><span class="meter"><span style="width:${Number(r.passRatePct)}%"></span></span> ${r.passRatePct}%</td>
          <td class="num">${r.flips}</td><td class="num ${cls}">${r.flakinessPct}%</td></tr>`;
      }).join("")}</tbody></table></div>`;
  }

  function renderHealing(rows) {
    if (!rows.length) {
      $("#healing").innerHTML = `<p class="empty">Nothing healed yet. Do steps 1 and 2 of the guided demo.</p>`;
      return;
    }
    $("#healing").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Element</th><th>Locator change</th><th class="num">Match</th><th class="num">Run</th></tr></thead>
      <tbody>${rows.slice(0, 12).map((h) => {
        const el = ELEMENTS.find((e) => e.locatorKey === h.locatorKey);
        return `<tr><td>${esc(el ? el.label : h.locatorKey)}</td>
          <td><code>${esc(h.oldLocator)}</code><span class="arrow">→</span><code>${esc(h.newLocator)}</code></td>
          <td class="num">${Math.round(h.confidence * 100)}%</td><td class="num">#${h.runId}</td></tr>`;
      }).join("")}</tbody></table></div>`;
  }

  function renderRuns(rows) {
    if (!rows.length) { $("#runs").innerHTML = `<p class="empty">No runs yet.</p>`; return; }
    $("#runs").innerHTML = `<table><thead><tr><th>Run</th><th>Started</th><th>Version</th><th>Started from</th><th>Status</th>
      <th class="num">Passed</th><th class="num">Healed</th><th class="num">Failed</th><th class="num">Duration</th></tr></thead>
      <tbody>${rows.map((r) => {
        const dur = r.finishedAt ? fmtMs(new Date(r.finishedAt) - new Date(r.startedAt)) : "";
        return `<tr class="clickable ${state.selectedRun === r.runId ? "selected" : ""}" data-run="${r.runId}" tabindex="0">
          <td>#${r.runId}</td><td>${esc(fmtTime(r.startedAt))}</td><td>${esc(VARIANT_LABEL[r.appVariant] || r.appVariant)}</td>
          <td>${esc(r.triggeredBy)}</td><td><span class="chip ${esc(r.status)}">${esc(r.status)}</span></td>
          <td class="num">${r.passed}</td><td class="num">${r.healed}</td><td class="num">${r.failed}</td><td class="num">${dur}</td></tr>`;
      }).join("")}</tbody></table>`;
    $$("#runs tr.clickable").forEach((tr) => {
      tr.addEventListener("click", () => showRun(Number(tr.dataset.run)));
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") showRun(Number(tr.dataset.run)); });
    });
  }

  async function showRun(runId) {
    state.selectedRun = runId;
    $$("#runs tr.clickable").forEach((tr) => tr.classList.toggle("selected", Number(tr.dataset.run) === runId));
    const { run, results, healing } = await api(`/runs/${runId}`);
    const panel = $("#detail");
    panel.hidden = false;
    panel.innerHTML = `<div class="panel-head"><h2>Run #${run.runId}: ${esc(VARIANT_LABEL[run.appVariant] || run.appVariant)}</h2>
        <span class="chip ${esc(run.status)}">${esc(run.status)}</span>
        <span class="hint">${esc(fmtTime(run.startedAt))} · ${run.passed} passed, ${run.healed} healed, ${run.failed} failed</span></div>
      ${results.map((r) => `<div class="result">
        <div class="result-head"><span class="chip ${esc(r.status)}">${esc(r.status)}</span><strong>${esc(TEST_LABEL[r.testName] || r.testName)}</strong>
          <code>${esc(r.testName)}</code><span class="result-meta">${fmtMs(r.durationMs)}${r.attempts > 1 ? `, ${r.attempts} attempts` : ""}</span></div>
        ${healing.filter((h) => h.testName === r.testName).map((h) => `<p class="heal-note">Healed <b>${esc(h.locatorKey)}</b>:
          <code>${esc(h.oldLocator)}</code> → <code>${esc(h.newLocator)}</code> (${Math.round(h.confidence * 100)}% match)</p>`).join("")}
        ${r.rootCause ? `<p class="cause"><b>Probable cause:</b> ${esc(r.rootCause)}</p>` : ""}
        ${r.errorMessage ? `<pre class="err">${esc(r.errorMessage)}</pre>` : ""}
        ${r.consoleErrors ? `<pre class="err">Console: ${esc(r.consoleErrors)}</pre>` : ""}
        ${r.screenshotFile ? `<img class="shot" src="/screenshots/${encodeURIComponent(r.screenshotFile)}" alt="Screenshot at the moment of failure">` : ""}
      </div>`).join("")}`;
    $$(".shot", panel).forEach((img) => img.addEventListener("click", () => {
      $("#lightbox img").src = img.src;
      $("#lightbox").hidden = false;
    }));
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  $("#reset-btn").addEventListener("click", async () => {
    if (!confirm("Delete all runs, results, healing history and learned fingerprints? Your UI Lab design is kept.")) return;
    try {
      await api("/data", { method: "DELETE" });
      $("#detail").hidden = true;
      localStorage.removeItem("sq-visited-results");
      toast("All test data deleted");
      refreshAll();
    } catch (err) { toast(err.message, "error"); }
  });
  $("#lightbox").addEventListener("click", () => ($("#lightbox").hidden = true));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("#lightbox").hidden = true; });

  // ------------------------------------------------------------------ "How it works": match calculator
  // A JavaScript port of runner/sentinel/healing.py so visitors can experiment with the scoring.
  function tokens(v) {
    return new Set(String(v || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  }
  function jaccard(a, b) {
    const union = new Set([...a, ...b]);
    let inter = 0;
    a.forEach((t) => { if (b.has(t)) inter++; });
    return union.size ? inter / union.size : 0;
  }
  function seqRatio(a, b) { // difflib.SequenceMatcher(None, a, b).ratio()
    const matched = (alo, ahi, blo, bhi) => {
      let bi = alo, bj = blo, bk = 0;
      let prev = new Map();
      for (let i = alo; i < ahi; i++) {
        const cur = new Map();
        for (let j = blo; j < bhi; j++) {
          if (a[i] !== b[j]) continue;
          const k = (prev.get(j - 1) || 0) + 1;
          cur.set(j, k);
          if (k > bk) { bi = i - k + 1; bj = j - k + 1; bk = k; }
        }
        prev = cur;
      }
      if (!bk) return 0;
      return bk + matched(alo, bi, blo, bj) + matched(bi + bk, ahi, bj + bk, bhi);
    };
    const total = a.length + b.length;
    return total ? (2 * matched(0, a.length, 0, b.length)) / total : 1;
  }
  function textSim(a, b) {
    a = String(a || "").trim().toLowerCase(); b = String(b || "").trim().toLowerCase();
    if (!a && !b) return 1;
    if (!a || !b) return 0;
    const ta = tokens(a), tb = tokens(b);
    return Math.max(seqRatio(a, b), new Set([...ta, ...tb]).size ? jaccard(ta, tb) : 0);
  }
  function tokenSim(a, b) {
    const ta = tokens(a), tb = tokens(b);
    if (!ta.size && !tb.size) return 1;
    if (!ta.size || !tb.size) return 0;
    return jaccard(ta, tb);
  }
  function score(old, cand) {
    let total = 0, earned = 0;
    const rows = [];
    for (const [attr, w] of Object.entries(WEIGHTS)) {
      const o = old[attr] || "";
      if (!["tag", "type"].includes(attr) && !o) { rows.push([attr, w, null]); continue; }
      const n = cand[attr] || "";
      const s = ["tag", "type"].includes(attr) ? (o === n ? 1 : 0)
        : ["id", "name", "classes", "ancestorId"].includes(attr) ? tokenSim(o, n) : textSim(o, n);
      total += w; earned += w * s;
      rows.push([attr, w, s]);
    }
    return { value: total ? earned / total : 0, rows };
  }

  const CALC_FIELDS = [["tag", "Tag"], ["type", "type"], ["text", "Visible text"], ["placeholder", "Placeholder"],
    ["ariaLabel", "aria-label"], ["id", "id"], ["name", "name"], ["classes", "class"], ["ancestorId", "Parent section id"]];
  const fingerprintOf = (e) => ({ tag: e.tag, type: e.type, text: e.text, placeholder: e.placeholder, ariaLabel: e.ariaLabel,
    id: e.id, name: e.name, classes: e.cls, ancestorId: e.ancestorId });

  function initCalc() {
    $("#calc-element").innerHTML = ELEMENTS.map((e) => `<option value="${e.key}">${esc(e.label)} (#${esc(e.id)})</option>`).join("");
    $("#calc-element").value = "login-btn";
    $("#calc-element").addEventListener("change", fillCalcCandidate);
    fillCalcCandidate();
  }
  function fillCalcCandidate() {
    const e = ELEMENTS.find((x) => x.key === $("#calc-element").value);
    const v2 = V2[e.key] || {};
    const cand = { ...fingerprintOf(e), id: v2.id || e.id, name: v2.name || e.name, classes: v2.cls || e.cls, text: v2.text || e.text };
    $("#calc-fields").innerHTML = CALC_FIELDS.map(([k, label]) => `<label class="field">${esc(label)}
      <input data-calc="${k}" value="${esc(cand[k])}" spellcheck="false"></label>`).join("");
    $$("#calc-fields input").forEach((i) => i.addEventListener("input", renderCalc));
    renderCalc();
  }
  function renderCalc() {
    if (!$("#calc-element").options.length) return;
    const e = ELEMENTS.find((x) => x.key === $("#calc-element").value);
    const cand = Object.fromEntries($$("#calc-fields input").map((i) => [i.dataset.calc, i.value]));
    const { value, rows } = score(fingerprintOf(e), cand);
    const th = state.settings.threshold;
    const ok = value >= th;
    const p = Math.round(value * 100);
    const C = 2 * Math.PI * 44;
    $("#calc-score").innerHTML = `<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" fill="none" stroke="#eef1f5" stroke-width="10"/>
        <circle cx="50" cy="50" r="44" fill="none" stroke="${ok ? "#3b82c4" : "#d1453b"}" stroke-width="10" stroke-linecap="round"
          stroke-dasharray="${C * value} ${C}" transform="rotate(-90 50 50)"/>
        <text x="50" y="57" text-anchor="middle" font-size="22" font-weight="700" fill="#172033">${p}%</text></svg>
      <div class="verdict"><b>${ok ? "Would self-heal" : "Would not heal: the test fails"}</b><br>
        <span class="muted">Threshold ${Math.round(th * 100)}% (change it on the Run tests page)</span></div>`;
    $("#calc-breakdown").innerHTML = rows.map(([attr, w, s]) => `<tr><td>${esc(CALC_FIELDS.find((f) => f[0] === attr)?.[1] || attr)}</td>
      <td class="num">${w}</td><td>${s === null ? `<span class="muted">not used (original had none)</span>`
        : `<div class="bar"><span style="width:${Math.round(s * 100)}%"></span></div> ${Math.round(s * 100)}%`}</td></tr>`).join("");
  }

  // ------------------------------------------------------------------ start
  try {
    const saved = JSON.parse(localStorage.getItem("sq-settings") || "null");
    if (saved && ["v1", "v2", "custom"].includes(saved.variant)) state.settings = { ...state.settings, ...saved };
  } catch { /* ignore */ }
  syncSettingsUi();
  initCalc();
  route();
  startPolling();
})();
