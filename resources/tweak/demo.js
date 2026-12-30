// The simulated demo on the welcome page: a made-up app ("Fieldnotes") with a fake Tweak on top.
// A guided tour plays first; clicking the app hands it over to the viewer, who gets simulated answers
// and changes. Nothing here talks to the bridge.

const W = 1040;
const H = 620;

const FRAMES = [
  { d: 900, c: [520, 300] },
  { d: 800, c: [520, 300] },
  { d: 900, c: [470, 470], hov: "cards" },
  { d: 2000, c: [470, 470], hov: "cards", type: "cards", ask: true, txt: "Which component renders this?" },
  { d: 1600, c: [470, 470], toast: "Searching the code" },
  { d: 5200, c: [660, 330] },
  { d: 900, c: [150, 360], hov: "btn" },
  { d: 2600, c: [150, 360], hov: "btn", type: "btn", txt: "Add to cart on click, and show the count in the nav" },
  { d: 500, c: [150, 360] },
  { d: 900, c: [470, 470], hov: "cards" },
  { d: 2400, c: [470, 470], hov: "cards", type: "cards", txt: "Show each notebook’s price from products.json" },
  { d: 500, c: [470, 470] },
  { d: 900, c: [470, 470], toast: "Finding the code that renders it" },
  { d: 1300, c: [800, 470], toast: "Editing CartContext.js" },
  { d: 1300, c: [800, 470], toast: "Editing Nav.js" },
  { d: 1300, c: [800, 470], toast: "Editing ProductCard.js" },
  { d: 800, c: [800, 470], toast: "Waiting for the page to reload" },
  { d: 1800, c: [150, 360], toast: "4 files changed", done: true },
  { d: 1800, c: [150, 360] },
  { d: 900, c: [968, 72], hov: "nav" },
  { d: 2200, c: [968, 72], hov: "nav", type: "nav", ask: true, txt: "How does the cart count update?" },
  { d: 1600, c: [968, 72], toast: "Reading CartContext.js" },
  { d: 6200, c: [560, 330] },
];
const TOTAL = FRAMES.reduce((a, f) => a + f.d, 0);
const frameStart = (i) => FRAMES.slice(0, i).reduce((a, f) => a + f.d, 0);
const CHAPTERS = [
  ["Ask what renders it", 0, 5],
  ["Hand it tasks", 6, 12],
  ["Done, then try it", 13, 18],
  ["Ask how it works", 19, 22],
];
const NAME = { h1: "Headline", sub: "Intro text", btn: "Button", art: "Illustration", cards: "Product card", nav: "Cart icon" };
const TAG = { h1: "<h1>", sub: "<p>", btn: "<a.button>", art: "<div.hero-art>", cards: "<article.card>", nav: "<a.cart>" };
const SUG = {
  btn: ["Which component renders this?", "Add to cart on click", "How does this work?"],
  cards: ["Which component renders this?", "Show the price from products.json", "Where does this data come from?"],
  h1: ["Where does this copy come from?", "Which component renders this?", "Make it bolder"],
  sub: ["Where does this copy come from?", "Make it bigger"],
  art: ["Which component renders this?", "Make it purple"],
  nav: ["How does the cart count update?", "Show a count badge"],
};
const COLORS = { green: "#15803D", red: "#B91C1C", blue: "#1D4ED8", orange: "#EA580C", black: "#111827", purple: "#7C3AED", pink: "#DB2777", yellow: "#CA8A04", teal: "#0F766E", gray: "#6B7280", grey: "#6B7280", brown: "#92400E", navy: "#1E3A8A" };
const TINTS = { green: "#D6E8D2", red: "#F4D4D0", blue: "#D5DFF3", orange: "#F6DCC8", black: "#D4D4D8", purple: "#E3D7F5", pink: "#F5D5E4", yellow: "#F3E6BF", teal: "#CDE7E3", gray: "#E2E2E2", grey: "#E2E2E2", brown: "#E8D6C3", navy: "#D3DAEC" };
const SWATCHES = ["#E7EFE3", "#F6E3D3", "#DEE4F1"];
const PRODUCTS = [["Pocket ruled", "£12"], ["Dot grid A5", "£18"], ["Sketch, hardcover", "£24"]];

const base = () => ({
  btn: { bg: "#1F2937", size: 0, radius: 6, weight: 600, cart: false, added: false },
  h1: { color: "#1C1917", size: 0, weight: 500 },
  sub: { color: "#57534E", size: 0 },
  art: { bg: "#EADFCF", shape: "#C2703D", radius: 20 },
  cards: { prices: false, radius: 12, tint: null },
  nav: { badge: false, count: 0 },
});

// Simulated agent: turns a task into a change of the made-up app.
export function applyEdit(el, text, m0) {
  const m = structuredClone(m0);
  const s = text.toLowerCase();
  const did = [];
  let files = [];
  const has = (re) => re.test(s);
  const cw = Object.keys(COLORS).find((c) => new RegExp(`\\b${c}\\b`).test(s));
  const bigger = has(/\b(big|bigger|larger|large|increase|prominent|huge)\b/);
  const smaller = has(/\b(small|smaller|tiny|decrease|subtle)\b/);
  const round = has(/\b(round|rounder|rounded|pill|soft|softer)\b/);
  const square = has(/\b(square|sharp|sharper|squarer)\b/);
  const bold = has(/\b(bold|bolder|heavier|stronger)\b/);
  const light = has(/\b(lighter|thinner|regular)\b/);
  const size = (o) => {
    if (bigger) { o.size = Math.min(2, o.size + 1); did.push("made it bigger"); }
    if (smaller) { o.size = Math.max(-1, o.size - 1); did.push("made it smaller"); }
  };
  if (el === "btn") {
    files = ["Hero.js"];
    if (has(/cart|basket|add/)) {
      m.btn.cart = true;
      m.nav.badge = true;
      did.push("added a cart store in a new CartContext.js", "made the button call addItem() on click", "put the item count on the cart icon");
      files = ["CartContext.js", "Hero.js", "Nav.js"];
    }
    if (cw) { m.btn.bg = COLORS[cw]; did.push(`set the background to ${cw}`); }
    size(m.btn);
    if (round) { m.btn.radius = 26; did.push("made it pill-shaped"); }
    if (square) { m.btn.radius = 0; did.push("squared the corners"); }
    if (bold) { m.btn.weight = 800; did.push("made the label bolder"); }
    if (!did.length) { m.btn.bg = "#15803D"; m.btn.radius = 26; did.push("made it green and pill-shaped"); }
  } else if (el === "nav") {
    files = ["Nav.js"];
    m.nav.badge = true;
    did.push("added a cart store and showed its item count on the icon");
    files = ["CartContext.js", "Nav.js"];
  } else if (el === "h1") {
    files = ["Hero.js"];
    if (cw) { m.h1.color = COLORS[cw]; did.push(`coloured it ${cw}`); }
    size(m.h1);
    if (bold) { m.h1.weight = 700; did.push("set the weight to 700"); }
    if (light) { m.h1.weight = 400; did.push("set the weight to 400"); }
    if (!did.length) { m.h1.color = "#9A3412"; did.push("warmed the colour to rust"); }
  } else if (el === "sub") {
    files = ["Hero.js"];
    if (cw) { m.sub.color = COLORS[cw]; did.push(`coloured it ${cw}`); }
    size(m.sub);
    if (!did.length) { m.sub.size = Math.min(2, m.sub.size + 1); did.push("bumped the size up a step"); }
  } else if (el === "art") {
    files = ["styles.css"];
    if (cw) { m.art.bg = TINTS[cw]; m.art.shape = COLORS[cw]; did.push(`changed the palette to ${cw}`); }
    if (round) { m.art.radius = 48; did.push("rounded the corners"); }
    if (square) { m.art.radius = 0; did.push("squared the corners"); }
    if (!did.length) { m.art.bg = "#D5DFF3"; m.art.shape = "#1D4ED8"; did.push("changed the palette to blue"); }
  } else if (el === "cards") {
    files = ["ProductCard.js"];
    if (has(/price|cost/)) { m.cards.prices = true; did.push("rendered price under the name, formatted as pounds"); }
    if (cw) { m.cards.tint = TINTS[cw]; did.push(`tinted the swatches ${cw}`); }
    if (round) { m.cards.radius = 22; did.push("rounded the corners"); }
    if (square) { m.cards.radius = 0; did.push("squared the corners"); }
    if (!did.length) { m.cards.prices = true; did.push("rendered price under the name, formatted as pounds"); }
  }
  const list = did.length > 1 ? `${did.slice(0, -1).join(", ")} and ${did[did.length - 1]}` : did[0];
  return { model: m, summary: `${list.charAt(0).toUpperCase()}${list.slice(1)}.`, files };
}

// Simulated agent: answers questions about the made-up app's code. Returns [answer, files].
export function answerFor(el, text, m) {
  const s = text.toLowerCase();
  if (/component|react|render|which file|defined/.test(s)) {
    return {
      cards: [`ProductCard() renders it. ProductGrid() maps data/products.json to it and passes each product.${m.cards.prices ? " The card now shows the price." : " Every product has a price, but the card never renders it."}`, ["components/ProductCard.js", "components/ProductGrid.js"]],
      btn: [`Hero() renders it as an <a class="button">.${m.btn.cart ? " Its click handler calls addItem() from the cart store." : " It is a plain link to #shop with no click handler."}`, ["components/Hero.js"]],
      h1: ["Hero() renders it as a plain <h1>. The words are written in the component.", ["components/Hero.js"]],
      sub: ["Hero(), as the <p> under the headline.", ["components/Hero.js"]],
      art: ["Hero() renders an empty <div class=\"hero-art\">; the circle and notebooks are drawn by styles.css.", ["components/Hero.js", "styles.css"]],
      nav: [`Nav() renders it as <a class="cart">.${m.nav.badge ? " The count comes from the cart store." : " It is a static link to #cart."}`, ["components/Nav.js"]],
    }[el];
  }
  if (/font|typeface/.test(s)) {
    return el === "h1"
      ? [`Georgia at ${52 + m.h1.size * 6}px, weight ${m.h1.weight}, set on .hero h1.`, ["styles.css"]]
      : ["The system UI font, set on <body>.", ["styles.css"]];
  }
  if (/colou?r|hex/.test(s)) {
    const c = { btn: m.btn.bg, h1: m.h1.color, sub: m.sub.color, art: m.art.bg, cards: m.cards.tint || SWATCHES.join(", "), nav: "#1C1917" }[el];
    return [`It is ${c}, hard-coded in the stylesheet rather than a shared variable.`, ["styles.css"]];
  }
  if (/spac|padding|margin|gap/.test(s)) {
    return el === "cards"
      ? ["A 16px grid gap and 16px card padding, both on .grid and .card.", ["styles.css"]]
      : ["The hero text is a 20px-gap column; nothing on this element sets its own margin.", ["styles.css"]];
  }
  return {
    nav: m.nav.badge
      ? ["CartContext.js keeps the items in a small store and notifies subscribers. Nav() subscribes and re-renders the count; the hero button calls addItem(). Nothing is saved yet, so a reload empties the cart.", ["CartContext.js", "components/Nav.js"]]
      : ["There is no cart state yet. The icon is a static link to #cart. Ask for a count and I'll add a cart store.", ["components/Nav.js"]],
    cards: [`app.js fetches data/products.json and ProductGrid() maps each entry to a ProductCard(). ${m.cards.prices ? "Prices are stored in pence and formatted in the card." : "Every entry has a price in pence, but the card doesn't render it yet."}`, ["app.js", "data/products.json"]],
    btn: m.btn.cart
      ? ["Its click handler calls addItem() from CartContext.js, then the label switches to “Added” for two seconds.", ["components/Hero.js", "CartContext.js"]]
      : ["It is a link styled as a button, so it only jumps to #shop. There is no cart logic anywhere yet.", ["components/Hero.js"]],
    h1: ["Static copy written in Hero(). app.js puts Nav, Hero and ProductGrid together on load.", ["components/Hero.js", "app.js"]],
    sub: ["Static copy written in Hero().", ["components/Hero.js"]],
    art: ["Pure CSS: .hero-art holds three spans styled as a circle and two notebooks.", ["styles.css"]],
  }[el];
}

// ---- DOM helpers -------------------------------------------------------------

const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
};
const svg = (markup) => {
  const t = document.createElement("template");
  t.innerHTML = markup; // constant strings only
  return t.content.firstElementChild;
};
const CHECK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
const CLOSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const CART = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#1C1917" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 7h12l-1 13H7z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>';
const LIST = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.25 8.5c.9.3 1.5 1.1 1.5 2.1v4.3c0 1.1-.85 2.1-2 2.2l-1 .1v3l-3-3c-1.35 0-2.7-.06-4-.16a2.1 2.1 0 0 1-.83-.25m9.33-8.3a2.1 2.1 0 0 0-.47-.1 48.6 48.6 0 0 0-8.05 0c-1.13.1-1.98 1.06-1.98 2.2v4.28c0 .84.46 1.58 1.16 1.95m9.34-8.33V6.64c0-1.62-1.15-3.03-2.76-3.24A48.5 48.5 0 0 0 11.25 3c-2.12 0-4.2.14-6.24.4C3.4 3.6 2.25 5.02 2.25 6.64v6.22c0 1.62 1.15 3.03 2.76 3.24.58.07 1.16.14 1.74.19V21l4.16-4.16"/></svg>';
const CAMERA = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.83 6.18A2.3 2.3 0 0 1 5.19 7.23c-.38.05-.76.11-1.14.18C3 7.58 2.25 8.5 2.25 9.57V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.57c0-1.07-.75-1.99-1.8-2.16-.38-.07-.76-.13-1.14-.18a2.3 2.3 0 0 1-1.64-1.05l-.82-1.32a2.2 2.2 0 0 0-1.74-1.04 48.8 48.8 0 0 0-5.23 0 2.2 2.2 0 0 0-1.74 1.04l-.82 1.32Z"/><path d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0Z"/></svg>';
const CURSOR = '<svg class="d-cursor" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 2l15 9-6.5 1.6L9.5 19z" fill="#17181A" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
const PAUSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
const PLAY = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5l12 7-12 7z"/></svg>';
const RESET = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';

// ---- the demo ------------------------------------------------------------------

export function mountDemo(container, { autoplay = true } = {}) {
  const st = {
    mode: autoplay ? "auto" : "play",
    t: 0,
    paused: matchMedia("(prefers-reduced-motion: reduce)").matches,
    model: base(),
    pins: [],
    target: null,
    hover: null,
    text: "",
    ask: false,
    selected: null,
    toast: null,
  };
  const timers = new Set();
  const later = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    timers.add(id);
  };
  const clearTimers = () => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  };

  // ---- build the static parts once
  const tabAuto = h("button", { class: "d-tab", onclick: () => goAuto() }, "Watch the tour");
  const tabPlay = h("button", { class: "d-tab", onclick: () => goPlay() }, "Try it yourself");
  const hint = h("span", { class: "d-hint" });
  const resetBtn = h("button", { class: "d-reset", onclick: () => resetPlay() }, svg(RESET), "Reset app");
  const head = h(
    "div",
    { class: "d-head" },
    h("div", { class: "d-tabs", role: "group", "aria-label": "Demo mode" }, tabAuto, tabPlay),
    hint,
    h("span", { class: "d-flex" }),
    h("span", { class: "d-badge" }, h("span", { class: "d-badge-dot" }), "Demo: simulated agent"),
    resetBtn,
  );

  const site = {
    h1: h("h1", { class: "s-h1" }, "Paper that keeps up with your ideas."),
    sub: h("p", { class: "s-sub" }, "Notebooks made in small batches, with paper that takes fountain pens, pencils and second thoughts."),
    btn: h("span", { class: "s-btn" }),
    art: h("div", { class: "s-art" }),
    artShape: h("span", { class: "s-sun" }),
    cartBadge: h("span", { class: "s-cart-badge" }),
    cards: PRODUCTS.map(([name, price]) => {
      const swatch = h("span", { class: "s-swatch" });
      const priceEl = h("span", { class: "s-price" }, price);
      const card = h("div", { class: "s-card" }, swatch, h("span", { class: "s-card-row" }, h("span", { class: "s-card-name" }, name), priceEl));
      return { card, swatch, priceEl };
    }),
  };
  site.art.append(site.artShape, h("span", { class: "s-book dark" }), h("span", { class: "s-book light" }));

  const spots = {};
  for (const el of Object.keys(NAME)) {
    spots[el] = h("button", {
      class: "d-spot",
      "aria-label": `Comment on the ${NAME[el].toLowerCase()}`,
      onmouseenter: () => st.mode === "play" && ((st.hover = el), update()),
      onmouseleave: () => st.mode === "play" && st.hover === el && ((st.hover = null), update()),
      onclick: () => pick(el),
    });
  }

  const tbCount = h("span", { class: "d-tb-badge" });
  const tbDrafts = h("span", { class: "d-tb-text" });
  const tbSend = h("span", { class: "d-tb-send" }, "Send");
  const tbNow = h("span", { class: "d-tb-label now" }, "Sends right away");
  const toolbar = h(
    "div",
    { class: "d-toolbar", "aria-hidden": "true" },
    h("span", { class: "d-tb-btn comment" }, h("span", { class: "d-bubble" })),
    h("span", { class: "d-tb-btn" }, svg(LIST), tbCount),
    h("span", { class: "d-tb-btn" }, svg(CAMERA)),
    h("span", { class: "d-tb-label mono" }, "fieldnotes-web / feature/cart"),
    tbDrafts,
    tbSend,
    tbNow,
    h("span", { class: "d-tb-btn close" }, "×"),
  );

  const pinsLayer = h("div", { class: "d-pins" });
  const toastHead = h("span", { class: "d-toast-head" });
  const toastText = h("span", { class: "d-toast-text" });
  const toastDot = h("span", { class: "d-toast-dot" });
  const toast = h("div", { class: "d-toast", role: "status" }, toastDot, h("span", { class: "d-toast-body" }, toastHead, toastText));
  const composerHost = h("div");
  const cardHost = h("div");
  const cursor = svg(CURSOR);

  const stage = h(
    "div",
    { class: "d-stage" },
    h(
      "div",
      { class: "d-chrome" },
      h("span", { class: "d-dot" }),
      h("span", { class: "d-dot" }),
      h("span", { class: "d-dot" }),
      h("span", { class: "d-url" }, "localhost:5173"),
    ),
    h(
      "div",
      { class: "s-nav" },
      h("span", { class: "s-logo" }, "Fieldnotes"),
      h("span", { class: "s-links" }, h("span", {}, "Shop"), h("span", {}, "Journal"), h("span", {}, "Stockists"), h("span", { class: "s-cart" }, svg(CART), site.cartBadge)),
    ),
    site.h1,
    site.sub,
    site.btn,
    site.art,
    h("div", { class: "s-grid" }, site.cards.map((c) => c.card)),
    Object.values(spots),
    toolbar,
    pinsLayer,
    toast,
    composerHost,
    cardHost,
    cursor,
  );
  const wrap = h("div", { class: "d-wrap" }, stage);

  const pauseBtn = h("button", { class: "d-pause", onclick: () => ((st.paused = !st.paused), update()) });
  const chapterEls = CHAPTERS.map(([label, a]) => {
    const bar = h("span", { class: "d-ch-fill" });
    const text = h("span", { class: "d-ch-label" }, label);
    const btn = h("button", { class: "d-ch", onclick: () => ((st.t = frameStart(a)), (st.paused = false), update()) }, h("span", { class: "d-ch-bar" }, bar), text);
    return { btn, bar, text };
  });
  const chaptersRow = h("div", { class: "d-chapters" }, pauseBtn, h("div", { class: "d-ch-grid" }, chapterEls.map((c) => c.btn)));

  const small = h("p", { class: "d-small", hidden: true }, "The demo is easier to follow, and to try, on a wider screen.");
  const root = h("div", { class: "demo" }, head, wrap, small, chaptersRow);
  container.replaceChildren(root);

  // Scale the fixed-size stage to the width it's given.
  const ro = new ResizeObserver(() => {
    const s = Math.min(1, wrap.clientWidth / W);
    stage.style.transform = `scale(${s})`;
    small.hidden = s >= 0.6;
    wrap.style.height = `${Math.round(H * s)}px`;
  });
  ro.observe(wrap);

  // ---- actions
  function goAuto() {
    clearTimers();
    Object.assign(st, { mode: "auto", t: 0, paused: false, model: base(), pins: [], target: null, hover: null, selected: null, toast: null });
    update();
  }
  function goPlay() {
    if (st.mode === "play") return;
    resetPlay();
  }
  function resetPlay() {
    clearTimers();
    Object.assign(st, { mode: "play", model: base(), pins: [], target: null, hover: null, selected: null, toast: null, text: "", ask: false });
    update();
  }
  function pick(el) {
    if (st.mode === "auto") resetPlay();
    Object.assign(st, { target: el, hover: el, text: "", ask: false, selected: null });
    update();
    composerHost.querySelector("textarea")?.focus();
  }
  function send() {
    const text = st.text.trim();
    if (!text || !st.target) return;
    const el = st.target;
    const isAsk = st.ask;
    const id = `p${Date.now()}`;
    const lines = isAsk
      ? ["Searching the code", `Reading ${answerFor(el, text, st.model)[1][0] || "the page"}`]
      : ["Finding the code that renders it", ...applyEdit(el, text, st.model).files.map((f) => `Editing ${f}`), "Waiting for the page to reload"];
    st.pins = [...st.pins, { id, el, ask: isAsk, text, status: "working" }];
    Object.assign(st, { target: null, hover: null, text: "", selected: null, toast: { text: lines[0], kind: "work" } });
    update();
    lines.forEach((l, i) => later(() => ((st.toast = { text: l, kind: "work" }), update()), i * 900));
    later(() => {
      if (isAsk) {
        const [result, files] = answerFor(el, text, st.model);
        st.pins = st.pins.map((p) => (p.id === id ? { ...p, status: "answered", result, files } : p));
        Object.assign(st, { selected: id, toast: { text: "Answered", kind: "ask" } });
      } else {
        const r = applyEdit(el, text, st.model);
        st.model = r.model;
        st.pins = st.pins.map((p) => (p.id === id ? { ...p, status: "done", result: r.summary, files: r.files } : p));
        Object.assign(st, { selected: id, toast: { text: `${r.files.length} file${r.files.length > 1 ? "s" : ""} changed`, kind: "done" } });
      }
      update();
      later(() => {
        if (st.toast && st.toast.kind !== "work") {
          st.toast = null;
          update();
        }
      }, 2600);
    }, lines.length * 900 + 200);
  }

  // ---- view
  const frameAt = (t) => {
    let acc = 0;
    for (let i = 0; i < FRAMES.length; i++) {
      if (t < acc + FRAMES[i].d) return { i, ft: t - acc };
      acc += FRAMES[i].d;
    }
    return { i: FRAMES.length - 1, ft: 0 };
  };

  function view() {
    if (st.mode === "play") {
      return {
        model: st.model,
        pins: st.pins,
        hoverEl: st.hover,
        targetEl: st.target,
        composer: st.target ? { el: st.target, ask: st.ask } : null,
        toast: st.toast,
        selected: st.selected,
        cursor: null,
        toolbarOn: true,
        drafts: 0,
        sendHov: false,
      };
    }
    const { i, ft } = frameAt(st.t);
    const f = FRAMES[i];
    let model = base();
    if (i >= 17) model = applyEdit("cards", FRAMES[10].txt, applyEdit("btn", FRAMES[7].txt, model).model).model;
    if (i >= 18) {
      model.nav.count = 1;
      model.btn.added = true;
    }
    const edit = i < 17 ? "working" : "done"; // each task goes out on ↵ (Send right away)
    const pins = [];
    if (i >= 4) {
      const [result, files] = answerFor("cards", FRAMES[3].txt, base());
      pins.push({ id: "a", el: "cards", ask: true, status: i === 4 ? "working" : "answered", text: FRAMES[3].txt, result, files });
    }
    if (i >= 8) pins.push({ id: "b", el: "btn", ask: false, status: edit, text: FRAMES[7].txt });
    if (i >= 11) pins.push({ id: "c", el: "cards", ask: false, status: edit, text: FRAMES[10].txt });
    if (i >= 21) {
      const [result, files] = answerFor("nav", FRAMES[20].txt, model);
      pins.push({ id: "d", el: "nav", ask: true, status: i === 21 ? "working" : "answered", text: FRAMES[20].txt, result, files });
    }
    return {
      model,
      pins,
      hoverEl: f.hov || null,
      targetEl: f.type || null,
      composer: f.type ? { el: f.type, ask: !!f.ask, typed: f.txt.slice(0, Math.floor(f.txt.length * Math.min(1, ft / (f.d * 0.8)))) } : null,
      toast: f.toast ? { text: f.toast, kind: f.done ? "done" : "work" } : null,
      selected: i === 5 ? "a" : i === 22 ? "d" : null,
      cursor: f.c,
      toolbarOn: i >= 1,
      drafts: 0,
      sendHov: !!f.sendHov,
      frame: i,
    };
  }

  let pinsSig = "";
  let composerSig = "";
  let cardSig = "";

  function update() {
    const v = view();
    const m = v.model;
    const auto = st.mode === "auto";

    // head
    tabAuto.setAttribute("aria-pressed", String(auto));
    tabPlay.setAttribute("aria-pressed", String(!auto));
    const working = v.pins.some((p) => p.status === "working");
    hint.textContent = auto
      ? "Click anything in the app to take over."
      : !v.pins.length && !v.targetEl
        ? "Your turn: click anything, then ask about it or give it a task."
        : working
          ? "The agent is working."
          : "Click a pin to see the answer or what changed.";
    resetBtn.hidden = auto;
    chaptersRow.hidden = !auto;

    // the made-up app
    const ease = "transition: all .5s ease;";
    site.h1.style.cssText = `font-weight:${m.h1.weight};font-size:${52 + m.h1.size * 6}px;color:${m.h1.color};${ease}`;
    site.sub.style.cssText = `font-size:${17 + m.sub.size * 2}px;color:${m.sub.color};${ease}`;
    const label = m.btn.added ? "Added ✓" : m.btn.cart ? "Add to cart" : "Shop notebooks";
    site.btn.textContent = label;
    const btnH = 44 + m.btn.size * 8;
    site.btn.style.cssText = `height:${btnH}px;padding:0 ${22 + m.btn.size * 6}px;border-radius:${m.btn.radius}px;background:${m.btn.added ? "#15803D" : m.btn.bg};font-weight:${m.btn.weight};font-size:${15 + m.btn.size * 2}px;${ease}`;
    site.art.style.cssText = `border-radius:${m.art.radius}px;background:${m.art.bg};${ease}`;
    site.artShape.style.background = m.art.shape;
    site.cards.forEach((c, i) => {
      c.card.style.borderRadius = `${m.cards.radius}px`;
      c.swatch.style.cssText = `border-radius:${Math.max(0, m.cards.radius - 4)}px;background:${m.cards.tint || SWATCHES[i]};${ease}`;
      c.priceEl.hidden = !m.cards.prices;
    });
    site.cartBadge.hidden = !m.nav.badge;
    site.cartBadge.textContent = String(m.nav.count);
    site.cartBadge.classList.toggle("on", m.nav.count > 0);

    // hotspots, sized to what they cover
    const btnW = site.btn.offsetWidth || Math.round(label.length * (15 + m.btn.size * 2) * 0.56 + 2 * (22 + m.btn.size * 6));
    const rects = {
      h1: [56, 112, 600, Math.round((52 + m.h1.size * 6) * 1.05 * 2) + 16],
      sub: [56, 262, 456, Math.round((17 + m.sub.size * 2) * 1.5 * 2) + 16],
      btn: [56, 328, btnW + 16, btnH + 16],
      art: [632, 104, 352, 264],
      cards: [56, 388, 928, 156],
      nav: [954, 52, 44, 44],
    };
    for (const [el, r] of Object.entries(rects)) {
      const s = spots[el];
      Object.assign(s.style, { left: `${r[0]}px`, top: `${r[1]}px`, width: `${r[2]}px`, height: `${r[3]}px` });
      s.classList.toggle("target", el === v.targetEl);
      s.classList.toggle("hover", el === v.hoverEl && el !== v.targetEl);
      s.classList.toggle("play", !auto);
    }

    // toolbar
    toolbar.hidden = !v.toolbarOn;
    tbCount.hidden = !v.pins.length;
    tbCount.textContent = String(v.pins.length);
    tbDrafts.hidden = !v.drafts;
    tbDrafts.textContent = `${v.drafts} draft${v.drafts > 1 ? "s" : ""} ▴`;
    tbSend.hidden = !v.drafts;
    tbSend.classList.toggle("hot", v.sendHov);
    tbNow.hidden = false;
    if (auto && v.sendHov) {
      // Point the cursor at the real Send button, wherever the toolbar lays it out.
      const tb = toolbar.offsetLeft - toolbar.offsetWidth / 2;
      v.cursor = [tb + tbSend.offsetLeft + tbSend.offsetWidth / 2, toolbar.offsetTop + tbSend.offsetTop + tbSend.offsetHeight / 2];
    }

    // pins
    const pinPos = {};
    const counts = {};
    for (const p of v.pins) {
      const k = counts[p.el] || 0;
      counts[p.el] = k + 1;
      const r = rects[p.el];
      // Pins sit on a corner of what they're about: the cart icon's left, the product grid's top right
      // (its top left is right under the button), everything else's top left.
      pinPos[p.id] =
        p.el === "nav" ? [r[0] - 30 - k * 26, r[1] + 8] : p.el === "cards" ? [r[0] + r[2] - 20 - k * 26, r[1] - 12] : [r[0] - 6 + k * 26, r[1] - 12];
    }
    const sig = v.pins.map((p) => `${p.id}:${p.status}:${pinPos[p.id]}`).join("|") + (auto ? "a" : "p");
    if (sig !== pinsSig) {
      pinsSig = sig;
      pinsLayer.replaceChildren(
        ...v.pins.map((p) => {
          const [x, y] = pinPos[p.id];
          return h("button", {
            class: `d-pin ${p.status}${p.ask ? " ask" : ""}`,
            style: `left:${x}px;top:${y}px`,
            "aria-label": `${p.status === "working" ? "Working: " : ""}${p.text}`,
            onclick: () => {
              if (st.mode !== "play" || p.status === "working") return;
              st.selected = st.selected === p.id ? null : p.id;
              st.target = null;
              update();
            },
          });
        }),
      );
    }

    // toast
    toast.hidden = !v.toast;
    if (v.toast) {
      toast.dataset.kind = v.toast.kind;
      toastHead.textContent = v.toast.kind === "done" ? "Done" : "Claude Code";
      toastText.textContent = v.toast.text;
    }

    // composer
    const c = v.composer;
    const cSig = c ? `${st.mode}:${c.el}` : "";
    if (cSig !== composerSig) {
      composerSig = cSig;
      composerHost.replaceChildren(c ? buildComposer(c.el, rects[c.el]) : "");
    }
    if (c) {
      const box = composerHost.firstElementChild;
      box.querySelector(".d-seg-edit").setAttribute("aria-pressed", String(!c.ask));
      box.querySelector(".d-seg-ask").setAttribute("aria-pressed", String(c.ask));
      if (auto) box.querySelector(".d-typed").textContent = c.typed;
      else {
        const ta = box.querySelector("textarea");
        if (ta.value !== st.text) ta.value = st.text;
        ta.placeholder = c.ask ? "Ask about this code…" : "Give the agent a task…";
        box.querySelector(".d-c-send").disabled = !st.text.trim();
      }
    }

    // answer / result card
    const sp = v.pins.find((p) => p.id === v.selected && (p.status === "done" || p.status === "answered"));
    const kSig = sp ? `${sp.id}:${sp.status}:${st.mode}` : "";
    if (kSig !== cardSig) {
      cardSig = kSig;
      cardHost.replaceChildren(sp ? buildCard(sp, pinPos[sp.id], rects[sp.el], !auto) : "");
    }

    // cursor
    cursor.style.display = auto && v.cursor ? "" : "none";
    if (auto && v.cursor) {
      cursor.style.left = `${v.cursor[0]}px`;
      cursor.style.top = `${v.cursor[1]}px`;
      cursor._x = v.cursor[0];
      cursor._y = v.cursor[1];
    }

    // chapters
    const { i: fi } = frameAt(st.t);
    pauseBtn.replaceChildren(svg(st.paused ? PLAY : PAUSE));
    pauseBtn.setAttribute("aria-label", st.paused ? "Play the tour" : "Pause the tour");
    CHAPTERS.forEach(([, a, b], k) => {
      const s0 = frameStart(a);
      const s1 = frameStart(b + 1);
      const pct = st.t >= s1 ? 100 : st.t <= s0 ? 0 : Math.round(((st.t - s0) / (s1 - s0)) * 100);
      chapterEls[k].bar.style.width = `${pct}%`;
      chapterEls[k].text.classList.toggle("on", fi >= a && fi <= b);
    });
  }

  function buildComposer(el, r) {
    const auto = st.mode === "auto";
    // Beside the element, never over it. The product grid has no room beside it, so its box goes above, over the illustration.
    const x = el === "cards" ? W - 316 : Math.min(W - 316, r[0] + r[2] + 16);
    const y = el === "cards" ? 130 : Math.min(368, Math.max(60, r[1]));
    const setAsk = (ask) => {
      if (auto) return;
      st.ask = ask;
      update();
      composerHost.querySelector("textarea")?.focus();
    };
    const parts = [
      h(
        "div",
        { class: "d-c-head" },
        h("span", { class: "d-c-name" }, NAME[el]),
        h("span", { class: "d-c-tag" }, TAG[el]),
        h("span", { class: "d-flex" }),
        auto ? null : h("button", { class: "d-x", "aria-label": "Close", onclick: () => ((st.target = null), update()) }, svg(CLOSE)),
      ),
    ];
    if (auto) parts.push(h("div", { class: "d-typed-row" }, h("span", { class: "d-typed" }), h("span", { class: "d-caret" })));
    else {
      const ta = h("textarea", {
        rows: "2",
        "aria-label": "Task or question",
        oninput: (e) => {
          st.text = e.target.value;
          update();
        },
        onkeydown: (e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          } else if (e.key === "Tab") {
            e.preventDefault();
            setAsk(!st.ask);
          } else if (e.key === "Escape") {
            st.target = null;
            update();
          }
        },
      });
      parts.push(
        ta,
        h(
          "div",
          { class: "d-chips" },
          SUG[el].map((s) =>
            h(
              "button",
              {
                class: `d-chip${s.endsWith("?") ? " q" : ""}`,
                onclick: () => {
                  st.text = s;
                  st.ask = s.endsWith("?");
                  update();
                  ta.focus();
                },
              },
              s,
            ),
          ),
        ),
      );
    }
    parts.push(
      h(
        "div",
        { class: "d-c-foot" },
        h(
          "div",
          { class: "d-seg", role: "group", "aria-label": "Mode" },
          h("button", { class: "d-seg-edit", onclick: () => setAsk(false) }, "Edit"),
          h("button", { class: "d-seg-ask", onclick: () => setAsk(true) }, "Ask"),
        ),
        h("span", { class: "d-kbd" }, "Tab"),
        h("button", { class: "d-c-send", onclick: send }, "Send ", h("span", { class: "d-kbd light" }, "↵")),
      ),
    );
    return h("div", { class: "d-composer", style: `left:${x}px;top:${y}px` }, parts);
  }

  // Beside what it's about, so the change itself stays in view.
  function buildCard(p, [px, py], r, closable) {
    const x = p.el === "nav" || p.el === "cards" ? W - 356 : Math.min(W - 356, r[0] + r[2] + 16);
    const y = p.el === "nav" ? 100 : p.el === "cards" ? 120 : Math.min(300, Math.max(60, py));
    return h(
      "div",
      { class: `d-card ${p.status}`, style: `left:${x}px;top:${y}px` },
      h(
        "div",
        { class: "d-k-head" },
        svg(CHECK),
        p.status === "answered" ? "Answered" : "Done",
        h("span", { class: "d-flex" }),
        closable ? h("button", { class: "d-x", "aria-label": "Close", onclick: () => ((st.selected = null), update()) }, svg(CLOSE)) : null,
      ),
      h("div", { class: "d-k-asked" }, p.text),
      h("div", { class: "d-k-body" }, p.result),
      p.files?.length ? h("div", { class: "d-k-files" }, p.files.map((f) => h("span", {}, f))) : null,
    );
  }

  const tick = setInterval(() => {
    if (st.mode !== "auto" || st.paused || document.hidden || !root.isConnected) return;
    st.t = (st.t + 100) % TOTAL;
    update();
  }, 100);

  update();
  return {
    destroy() {
      clearInterval(tick);
      clearTimers();
      ro.disconnect();
    },
  };
}
