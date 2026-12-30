// Tweak overlay: drawn in a closed shadow root so the page's CSS can't reach it.
// Nothing is added to the page until Tweak is opened (⌥⇧C or the toolbar icon).
(() => {
  if (window.__tweak) return;
  window.__tweak = true;

  // An older copy of this script may still be on the page after the extension reloaded: ask it to leave.
  document.dispatchEvent(new CustomEvent("tweak:retire"));
  const life = new AbortController(); // aborting removes every page listener below
  const { signal } = life;

  const RESOLVED_LINGER_MS = 4000;
  const IN_CIRCLE = chrome.runtime.id === "jaheaecaindbjfpifhkofhblphhilanm"; // the copy that comes with Circle

  const state = {
    open: false,
    picking: false,
    showResolved: false,
    connected: false,
    project: null,
    noProject: false,
    comments: new Map(), // id -> comment
    composer: null, // {el, selector, rect}
    shooting: null, // {kind: "element"|"area", frame, target, stack, drag}
    listOpen: false,
    sendNow: true, // setting: send each comment as soon as it's added (the default), instead of batching drafts
    retouchPick: false, // the next picked element gets a Retouch box instead of a comment box
    retouches: [], // {id, selector, instruction, summary, ops, undo: [fn], status, reason, count}
  };

  let host, root, ui;

  // ---- helpers -------------------------------------------------------------

  const h = (tag, attrs = {}, ...children) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, "");
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c);
    return el;
  };

  const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

  // Heroicons "camera" (outline, 24px), MIT © Tailwind Labs — https://heroicons.com
  const CAMERA_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M6.827 6.175A2.31 2.31 0 0 1 5.186 7.23c-.38.054-.757.112-1.134.175C2.999 7.58 2.25 8.507 2.25 9.574V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9.574c0-1.067-.75-1.994-1.802-2.169a47.865 47.865 0 0 0-1.134-.175 2.31 2.31 0 0 1-1.64-1.055l-.822-1.316a2.192 2.192 0 0 0-1.736-1.039 48.774 48.774 0 0 0-5.232 0 2.192 2.192 0 0 0-1.736 1.039l-.821 1.316Z"/><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 12.75a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM18.75 10.5h.008v.008h-.008V10.5Z"/></svg>';
  // Heroicons "chat-bubble-left-right" (outline, 24px), MIT © Tailwind Labs — https://heroicons.com
  const COMMENTS_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M20.25 8.511c.884.284 1.5 1.128 1.5 2.097v4.286c0 1.136-.847 2.1-1.98 2.193-.34.027-.68.052-1.02.072v3.091l-3-3c-1.354 0-2.694-.055-4.02-.163a2.115 2.115 0 0 1-.825-.242m9.345-8.334a2.126 2.126 0 0 0-.476-.095 48.64 48.64 0 0 0-8.048 0c-1.131.094-1.976 1.057-1.976 2.192v4.286c0 .837.46 1.58 1.155 1.951m9.345-8.334V6.637c0-1.621-1.152-3.026-2.76-3.235A48.455 48.455 0 0 0 11.25 3c-2.115 0-4.198.137-6.24.402-1.608.209-2.76 1.614-2.76 3.235v6.226c0 1.621 1.152 3.026 2.76 3.235.577.075 1.157.14 1.74.194V21l4.155-4.155"/></svg>';
  // Builds an icon from one of the constant SVG strings above (never from page or agent text).
  const icon = (markup) => {
    const t = document.createElement("template");
    t.innerHTML = markup;
    const svg = t.content.firstElementChild;
    svg.classList.add("hicon");
    return svg;
  };
  const pageUrl = () => location.href.split("#")[0];
  // The practice app the bridge serves for the welcome page. Tweak opens by itself there.
  const inPlayground = ["127.0.0.1", "localhost"].includes(location.hostname) && location.port === "47321" && location.pathname.startsWith("/playground");
  const inFrame = window.top !== window;
  const pageKey = () => location.origin + location.pathname + location.search;

  function cssPath(el) {
    if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) return `#${CSS.escape(el.id)}`;
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.body && node !== document.documentElement) {
      if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const sibs = node.parentElement ? [...node.parentElement.children].filter((s) => s.tagName === node.tagName) : [];
      parts.unshift(sibs.length > 1 ? `${tag}:nth-of-type(${sibs.indexOf(node) + 1})` : tag);
      node = node.parentElement;
    }
    if (parts[0]?.startsWith("#")) return parts.join(" > ");
    return ["body", ...parts].join(" > ");
  }

  const find = (selector) => {
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  };

  const isTyping = (e) => {
    const path = e.composedPath();
    return path.some((n) => n instanceof HTMLElement && (n.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)));
  };

  const isOurs = (e) => e.composedPath().includes(host);

  const visible = (c) =>
    c.status !== "resolved" || state.showResolved || Date.now() - (c.resolvedAt || 0) < RESOLVED_LINGER_MS;

  // ---- mount ---------------------------------------------------------------

  function mount() {
    host = h("tweak-root");
    host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;";
    root = host.attachShadow({ mode: "closed" });
    root.append(h("style", {}, STYLE));
    ui = {
      hover: h("div", { class: "hover" }),
      pins: h("div", { class: "pins" }),
      layer: h("div", { class: "layer" }),
      toolbar: h("div", { class: "toolbar", role: "toolbar", "aria-label": "Tweak" }),
    };
    root.append(ui.hover, ui.pins, ui.layer, ui.toolbar);
    document.documentElement.append(host);
  }

  async function open() {
    if (!host) mount();
    host.style.display = "";
    state.open = true;
    await refresh();
  }

  function close() {
    if (state.shooting) endShot();
    state.listOpen = false;
    ui?.list?.remove();
    state.open = false;
    stopPicking();
    closeComposer();
    if (host) host.style.display = "none";
  }

  async function refresh() {
    const res = await send({ type: "getState", url: pageUrl() });
    if (!res) return;
    state.connected = res.connected;
    state.project = res.project;
    state.noProject = res.noProject;
    state.comments = new Map(res.comments.map((c) => [c.id, c]));
    ({ sendNow: state.sendNow = true } = await chrome.storage.local.get("sendNow"));
    render();
  }

  async function setSendNow(value) {
    state.sendNow = value;
    await send({ type: "setSetting", key: "sendNow", value });
    render();
  }

  // Keep in step when the setting changes in the popup or another tab.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && "sendNow" in changes) {
      state.sendNow = changes.sendNow.newValue ?? true;
      render();
    }
  });

  // ---- toolbar -------------------------------------------------------------

  function renderToolbar() {
    const mine = [...state.comments.values()].filter((c) => c.page === pageKey());
    const drafts = mine.filter((c) => c.status === "draft");
    const openCount = mine.filter((c) => c.status !== "resolved").length;
    const label = !state.connected
      ? h("span", { class: "tb-label warn", title: IN_CIRCLE ? "Open the Tweak app to connect Claude Code" : "Run `npm run bridge` in the Tweak folder" }, "Agent not connected")
      : state.project && !state.noProject
        ? h(
            "span",
            { class: "tb-label mono", title: `${state.project.folder}${state.project.worktree ? " (git worktree)" : ""}` },
            // Folder / branch, and whether it's a worktree.
            [state.project.name, state.project.branch].filter(Boolean).join(" / ") + (state.project.worktree ? " · worktree" : ""),
          )
        : h("span", { class: "tb-label", title: "Edit works only on sites running on your machine" }, "No project");

    const parts = [
      h(
        "button",
        { class: `tb-btn comment ${state.picking ? "on" : ""}`, "aria-label": "Comment (C)", title: "Comment (C)", onclick: () => (state.picking ? stopPicking() : startPicking()) },
        h("span", { class: "bubble" }),
      ),
      h(
        "button",
        {
          class: `tb-btn ${state.listOpen ? "on" : ""}`,
          "aria-label": `All comments on this page (L)${openCount ? `, ${openCount} open` : ""}`,
          "aria-expanded": String(state.listOpen),
          title: "All comments on this page (L)",
          onclick: toggleList,
        },
        icon(COMMENTS_ICON),
        openCount ? h("span", { class: "badge" }, String(openCount)) : null,
      ),
      h(
        "button",
        { class: "tb-btn", "aria-label": "Screenshot (S)", title: "Screenshot (S)", onclick: startShot },
        icon(CAMERA_ICON),
      ),
      label,
      ...retouchBar(),
      drafts.length
        ? h(
            "button",
            { class: "tb-text strong", "aria-expanded": String(state.listOpen), title: "Review drafts", onclick: toggleList },
            `${drafts.length} draft${drafts.length > 1 ? "s" : ""} ▴`,
          )
        : null,
      drafts.length ? h("button", { class: "tb-send", title: "Send all drafts (⌘↵)", onclick: sendDrafts }, "Send") : null,
      h("button", { class: "tb-btn close", "aria-label": "Hide Tweak (Esc)", title: "Hide Tweak (Esc)", onclick: close }, "×"),
    ];
    ui.toolbar.replaceChildren(...parts.filter(Boolean));
  }

  // ---- comment list ----------------------------------------------------------

  function toggleList() {
    state.listOpen = !state.listOpen;
    render();
  }

  const LIST_ORDER = { draft: 0, failed: 1, answered: 2, working: 3, queued: 4, done: 5, resolved: 6 };

  function renderList() {
    ui.list?.remove();
    ui.list = null;
    if (!state.listOpen || state.shooting) return;
    const mine = [...state.comments.values()].filter((c) => c.page === pageKey());
    const shown = mine
      .filter((c) => c.status !== "resolved" || state.showResolved)
      .sort((a, b) => LIST_ORDER[a.status] - LIST_ORDER[b.status] || (a.createdAt || 0) - (b.createdAt || 0));
    const resolvedCount = mine.filter((c) => c.status === "resolved").length;
    const drafts = mine.filter((c) => c.status === "draft").length;

    const rows = shown.map((c) =>
      h(
        "div",
        { class: "l-row" },
        h(
          "button",
          { class: "l-main", onclick: () => focusComment(c.id) },
          h("span", { class: `l-pin ${c.status} ${c.mode === "ask" ? "ask" : ""}`, "aria-hidden": "true" }),
          h("span", { class: "l-text" }, c.text),
          h("span", { class: `l-state ${c.status}` }, c.mode === "ask" && c.status === "draft" ? "Ask" : STATUS_TEXT[c.status]),
        ),
        c.status === "draft"
          ? h("button", { class: "l-x", "aria-label": `Remove draft: ${c.text}`, title: "Remove draft", onclick: () => act("removeComment", c.id) }, "×")
          : null,
      ),
    );
    const resolvedSwitch = h(
      "button",
      { class: "l-switch", role: "switch", "aria-checked": String(state.showResolved), onclick: () => ((state.showResolved = !state.showResolved), render()) },
      h("span", { class: "switch", "aria-hidden": "true" }),
      `Resolved${resolvedCount ? ` (${resolvedCount})` : ""}`,
    );
    ui.list = h(
      "div",
      { class: "list-panel", role: "dialog", "aria-label": "Comments on this page" },
      h("div", { class: "l-head" }, h("span", {}, "Comments on this page"), resolvedSwitch),
      rows.length
        ? h("div", { class: "l-rows" }, rows)
        : h("div", { class: "l-empty" }, mine.length ? "No open comments. Turn on Resolved to see the rest." : "No comments yet. Press C and click anything on the page."),
      h(
        "div",
        { class: "l-foot" },
        h(
          "button",
          {
            class: "l-switch send-now",
            role: "switch",
            "aria-checked": String(state.sendNow),
            title: state.sendNow ? "Each comment goes to the agent as soon as you add it" : "Comments wait as drafts until you press Send",
            onclick: () => setSendNow(!state.sendNow),
          },
          h("span", { class: "switch", "aria-hidden": "true" }),
          "Send right away",
        ),
        drafts ? h("button", { class: "tb-send small", onclick: sendDrafts }, `Send ${drafts} `, h("span", { class: "kbd" }, "⌘↵")) : null,
      ),
    );
    root.append(ui.list);
  }

  // Scrolls to a comment and opens its card.
  function focusComment(id) {
    const c = state.comments.get(id);
    if (!c) return;
    if (c.status === "resolved" && !state.showResolved) state.showResolved = true;
    state.listOpen = false;
    render();
    const el = find(c.selector);
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    setTimeout(() => {
      positionPins();
      const pin = ui.pins.querySelector(`[data-id="${id}"]`);
      if (pin) showCard(c, pin, true);
    }, 400);
  }

  async function sendDrafts() {
    const res = await send({ type: "sendDrafts", url: pageUrl() });
    if (res && !res.ok && res.error) toast(res.error);
    await refresh();
  }

  // ---- picking -------------------------------------------------------------

  // While picking, the page's cursor becomes a speech bubble whose pointed corner is the click point.
  function bubbleCursor(color) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M3 29V16A13 13 0 1 1 16 29Z" fill="${color}" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 29, crosshair`;
  }
  function setPageCursor(color) {
    let style = document.getElementById("tweak-cursor");
    if (!style) {
      style = document.createElement("style");
      style.id = "tweak-cursor";
      document.documentElement.append(style);
    }
    style.textContent = `html, html * { cursor: ${bubbleCursor(color)} !important; }`;
  }
  function clearPageCursor() {
    document.getElementById("tweak-cursor")?.remove();
  }

  function startPicking() {
    if (state.listOpen) {
      state.listOpen = false;
      ui.list?.remove();
    }
    closeComposer();
    state.picking = true;
    setPageCursor("#C2410C");
    document.addEventListener("mousemove", onPickMove, true);
    document.addEventListener("mousedown", onPickDown, true);
    document.addEventListener("mouseup", onPickUp, true);
    document.addEventListener("click", onPickClick, true);
    renderToolbar();
  }

  function stopPicking() {
    state.picking = false;
    pickDrag = null;
    clearPageCursor();
    if (ui) ui.hover.classList.remove("retouch", "marquee");
    document.removeEventListener("mousemove", onPickMove, true);
    document.removeEventListener("mousedown", onPickDown, true);
    document.removeEventListener("mouseup", onPickUp, true);
    document.removeEventListener("click", onPickClick, true);
    if (ui) ui.hover.style.display = "none";
    if (ui) renderToolbar();
  }

  // Pressing and dragging while picking draws a box around an area; a plain click picks one element.
  const DRAG_MIN = 6;
  let pickDrag = null; // {x1, y1, x2, y2, moved}
  let swallowClick = false;
  const dragRect = (d) => {
    const left = Math.min(d.x1, d.x2);
    const top = Math.min(d.y1, d.y2);
    return { left, top, right: Math.max(d.x1, d.x2), bottom: Math.max(d.y1, d.y2), width: Math.abs(d.x2 - d.x1), height: Math.abs(d.y2 - d.y1) };
  };

  function onPickDown(e) {
    if (isOurs(e) || e.button !== 0) return;
    e.preventDefault(); // no text selection or native drag while drawing
    pickDrag = { x1: e.clientX, y1: e.clientY, x2: e.clientX, y2: e.clientY, moved: false };
  }

  function onPickMove(e) {
    if (pickDrag) {
      pickDrag.x2 = e.clientX;
      pickDrag.y2 = e.clientY;
      if (!pickDrag.moved && Math.hypot(pickDrag.x2 - pickDrag.x1, pickDrag.y2 - pickDrag.y1) >= DRAG_MIN) pickDrag.moved = true;
      if (pickDrag.moved) {
        ui.hover.classList.add("marquee");
        placeBox(ui.hover, dragRect(pickDrag));
        return;
      }
    }
    if (isOurs(e)) return (ui.hover.style.display = "none");
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === host) return;
    placeBox(ui.hover, el.getBoundingClientRect());
  }

  function onPickUp(e) {
    const d = pickDrag;
    pickDrag = null;
    ui.hover.classList.remove("marquee");
    if (!d?.moved) return; // a click: onPickClick handles it
    e.preventDefault();
    e.stopPropagation();
    swallowClick = true; // the click that follows this mouseup
    setTimeout(() => (swallowClick = false));
    const rect = dragRect(d);
    if (rect.width < DRAG_MIN || rect.height < DRAG_MIN) return;
    const { only, anchor, area } = readArea(rect);
    stopPicking();
    if (state.retouchPick) {
      state.retouchPick = false;
      openRetouchComposer(only || anchor);
    } else openComposer(only || anchor, only ? null : area);
  }

  function onPickClick(e) {
    if (swallowClick) {
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isOurs(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === host) return;
    stopPicking();
    if (state.retouchPick) {
      state.retouchPick = false;
      openRetouchComposer(el);
    } else openComposer(el);
  }

  // ---- areas ---------------------------------------------------------------

  // Works out what a box drawn over the page means, from what the user can actually see in it:
  // it samples the box with hit tests, so only the topmost painted elements count (not ones hidden
  // behind overlays, clipped by a scroller, invisible or off screen).
  const MAX_AREA_ITEMS = 12;
  const INSIDE = 0.9; // an element counts as selected when this share of its visible part is in the box
  const visibleRect = (el) => {
    const r = el.getBoundingClientRect();
    const left = Math.max(0, r.left);
    const top = Math.max(0, r.top);
    const right = Math.min(window.innerWidth, r.right);
    const bottom = Math.min(window.innerHeight, r.bottom);
    return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  };
  const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const areaOf = (r) => r.width * r.height;
  // Share of the element's visible part that lies inside the box.
  const insideShare = (el, box) => {
    const v = visibleRect(el);
    return areaOf(v) ? overlap(v, box) / areaOf(v) : 0;
  };

  function readArea(box) {
    // Sample the box on a grid (at most 24×24) and keep what's on top at each point.
    const cols = Math.max(3, Math.min(24, Math.round(box.width / 16)));
    const rows = Math.max(3, Math.min(24, Math.round(box.height / 16)));
    const hits = new Map(); // element -> number of samples it was on top for
    for (let i = 0; i < cols; i += 1) {
      for (let j = 0; j < rows; j += 1) {
        const x = box.left + ((i + 0.5) * box.width) / cols;
        const y = box.top + ((j + 0.5) * box.height) / rows;
        const el = underCursor(x, y);
        if (el) hits.set(el, (hits.get(el) || 0) + 1);
      }
    }
    const samples = cols * rows;

    // The anchor is the smallest element that holds every visible thing in the box (and the box itself).
    let anchor = null;
    for (const el of hits.keys()) anchor = anchor ? commonAncestor(anchor, el) : el;
    anchor = anchor || document.body;
    while (anchor !== document.body && anchor.parentElement && overlap(anchor.getBoundingClientRect(), box) < areaOf(box) * 0.9) anchor = anchor.parentElement;

    // What's selected: for each hit, the outermost ancestor (below the anchor) that is mostly inside the box.
    const picked = new Set();
    const partly = new Map(); // element -> share of the box it covers, for hits that spill outside the box
    for (const [el, n] of hits) {
      let best = insideShare(el, box) >= INSIDE ? el : null;
      for (let p = el.parentElement; p && p !== anchor && p !== document.body; p = p.parentElement) {
        if (insideShare(p, box) >= INSIDE) best = p;
        else break;
      }
      if (best) picked.add(best);
      else partly.set(el, (partly.get(el) || 0) + n / samples);
    }
    let items = [...picked].filter((el) => ![...picked].some((o) => o !== el && o.contains(el)));
    items.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    // Partly covered: drop containers of what's selected (they're just the background around it),
    // then report the outermost such element (a card, not its heading and image too).
    for (const el of [...partly.keys()]) if (items.some((i) => el.contains(i))) partly.delete(el);
    for (const el of [...partly.keys()]) {
      const outer = [...partly.keys()].find((o) => o !== el && o.contains(el));
      if (outer) {
        partly.set(outer, partly.get(outer) + partly.get(el));
        partly.delete(el);
      }
    }
    const partial = [...partly]
      .filter(([el]) => !items.some((i) => i.contains(el)))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([el, share]) => ({ el, share }));

    // A box drawn snugly around a single element is just that element.
    if (items.length === 1 && !partial.length) {
      const v = visibleRect(items[0]);
      if (overlap(v, box) / Math.max(areaOf(v), areaOf(box)) > 0.8) return { only: items[0] };
    }

    const truncated = items.length > MAX_AREA_ITEMS;
    items = items.slice(0, MAX_AREA_ITEMS);
    const a = anchor.getBoundingClientRect();
    const snippet = (el, n) => {
      const html = el.outerHTML;
      return html.length > n ? `${html.slice(0, n)}…` : html;
    };
    return {
      anchor,
      area: {
        // The box relative to the anchor, so it follows the anchor when the page scrolls or reflows.
        dx: box.left - a.left,
        dy: box.top - a.top,
        width: box.width,
        height: box.height,
        viewport: { width: window.innerWidth, height: window.innerHeight, x: Math.round(box.left), y: Math.round(box.top) },
        items: items.map((el) => ({ selector: cssPath(el), html: snippet(el, 1200) })),
        truncated,
        partly: partial.map(({ el, share }) => ({ selector: cssPath(el), tag: describe(el), share: Math.round(share * 100) })),
        text: visibleText(anchor, box),
      },
    };
  }

  function commonAncestor(a, b) {
    let n = a;
    while (n && !n.contains(b)) n = n.parentElement;
    return n || document.body;
  }

  // The text the user can see inside the box: text nodes whose lines fall in it and aren't covered.
  function visibleText(anchor, box) {
    const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const out = [];
    let len = 0;
    let seen = 0;
    for (let node = walker.nextNode(); node && seen < 4000 && len < 1500; node = walker.nextNode()) {
      seen += 1;
      if (!node.textContent.trim()) continue;
      range.selectNodeContents(node);
      const parts = [...range.getClientRects()].filter((r) => overlap(r, box) > areaOf(r) * 0.5);
      if (!parts.length) continue;
      const r = parts[0];
      const top = underCursor(r.left + r.width / 2, r.top + r.height / 2);
      if (!top || !(top.contains(node) || node.parentElement?.contains(top))) continue;
      const t = node.textContent.replace(/\s+/g, " ").trim();
      out.push(t);
      len += t.length + 1;
    }
    const text = out.join(" ");
    return text.length > 1500 ? `${text.slice(0, 1500)}…` : text;
  }

  // Where a comment sits on screen now: its area if it has one, else its element. Null if gone.
  function targetRect(c) {
    const el = find(c.selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!c.area) return r;
    const left = r.left + c.area.dx;
    const top = r.top + c.area.dy;
    return { left, top, right: left + c.area.width, bottom: top + c.area.height, width: c.area.width, height: c.area.height };
  }

  function placeBox(box, r) {
    Object.assign(box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  // ---- composer ------------------------------------------------------------

  // `area` (optional) is a box the user drew: `el` is then the element that holds it (see readArea).
  function openComposer(el, area = null) {
    const selector = cssPath(el);
    const canEdit = Boolean(state.project);
    let mode = canEdit ? "edit" : "ask";
    const outline = h("div", { class: `outline ${area ? "area" : ""}` });
    const text = h("textarea", { class: "c-text", "aria-label": "Comment", rows: 3 });
    const askBtn = h("button", { class: "seg", onclick: () => setMode("ask") }, "Ask");
    const editBtn = h(
      "button",
      { class: "seg", disabled: !canEdit, "aria-describedby": canEdit ? null : "edit-why", onclick: () => setMode("edit") },
      canEdit ? null : h("span", { class: "lock", "aria-hidden": "true" }),
      "Edit",
    );
    const why = canEdit
      ? null
      : h("div", { class: "why", id: "edit-why", role: "tooltip" }, "Edit works only on sites running on your machine, where your agent can change the code.");
    const add = h(
      "button",
      { class: `c-add ${state.sendNow ? "accent" : ""}`, title: state.sendNow ? "Sends to the agent now" : "Adds a draft; send drafts together later", onclick: () => addDraft() },
      state.sendNow ? "Send " : "Add ",
      h("span", { class: "dim" }, "↵"),
    );
    const box = h(
      "div",
      { class: "composer card" },
      text,
      h("div", { class: "c-foot" }, h("div", { class: "segs", role: "group", "aria-label": "Mode (Tab to switch)" }, askBtn, editBtn, why), add),
    );
    function setMode(m) {
      if (m === "edit" && !canEdit) return;
      mode = m;
      askBtn.setAttribute("aria-pressed", String(m === "ask"));
      editBtn.setAttribute("aria-pressed", String(m === "edit"));
      outline.classList.toggle("ask", m === "ask");
      text.placeholder = m === "ask" ? (area ? "Ask about this area, or just press ↵" : "Ask about this, or just press ↵") : area ? "What should change here?" : "What should change?";
      text.focus();
    }
    text.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Tab") {
        e.preventDefault();
        setMode(mode === "ask" ? "edit" : "ask");
      } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        addDraft().then(sendDrafts);
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        addDraft();
      } else if (e.key === "Escape") closeComposer();
    });
    ui.layer.replaceChildren(outline, box);
    state.composer = { el, selector, area, outline, box, text };
    positionComposer();
    setMode(mode);

    async function addDraft() {
      // An empty question is fine; an empty change isn't.
      const value = text.value.trim() || (mode === "ask" ? "What is this?" : "");
      if (!value) return text.focus();
      const comment = {
        id: `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        text: value,
        mode,
        selector,
        // For an area the items inside it carry their own HTML; the holder could be the whole page.
        html: area ? "" : el.outerHTML.slice(0, 8000),
        area,
        pageUrl: pageUrl(),
      };
      const saved = await send({ type: "addDraft", comment });
      if (saved) state.comments.set(saved.id, saved);
      closeComposer();
      render();
      // The before picture must exist before the agent can change the page.
      if (saved && mode === "edit") await capture(targetRect(saved) || el, saved.id, "before");
      if (saved && state.sendNow) {
        const res = await send({ type: "sendOne", id: saved.id });
        if (res && res.ok === false && res.error) toast(res.error);
      }
    }
  }

  function positionComposer() {
    const c = state.composer;
    if (!c) return;
    const r = targetRect(c) || c.el.getBoundingClientRect();
    placeBox(c.outline, r);
    const w = 340;
    const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    const below = r.top + 24 + 150 < window.innerHeight;
    const top = below ? Math.max(8, Math.min(r.top + 24, window.innerHeight - 170)) : Math.max(8, r.top - 160);
    Object.assign(c.box.style, { left: `${left}px`, top: `${top}px` });
  }

  function closeComposer() {
    state.composer = null;
    if (ui) ui.layer.replaceChildren();
  }

  // ---- pins ----------------------------------------------------------------

  const STATUS_TEXT = { draft: "Draft", queued: "Queued", working: "Working", failed: "Failed", resolved: "Resolved", done: "Done", answered: "Answered" };

  function renderPins() {
    const list = [...state.comments.values()].filter((c) => c.page === pageKey() && visible(c));
    let n = 0;
    ui.pins.replaceChildren(
      ...list.map((c) => {
        n += 1;
        const el = find(c.selector);
        const pin = h("div", { class: `pin ${c.status} ${c.mode === "ask" ? "ask" : ""}`, role: "img", "aria-label": `Comment ${n}, ${STATUS_TEXT[c.status]}`, "data-id": c.id }, c.status === "draft" ? String(n) : "");
        if (!el) pin.classList.add("orphan");
        pin.addEventListener("mouseenter", () => (cardFor === c.id ? clearTimeout(hideTimer) : !stickyCardOpen() && showCard(c, pin)));
        pin.addEventListener("mouseleave", scheduleHideCard);
        pin.addEventListener("click", () => showCard(c, pin, true));
        return pin;
      }),
      ...state.retouches.map((r) => {
        const pin = h("div", { class: `pin retouch ${r.status}`, role: "img", "aria-label": `Retouch, ${r.status}`, "data-rid": r.id });
        if (!find(r.selector)) pin.classList.add("orphan");
        pin.addEventListener("mouseenter", () => (cardFor === r.id ? clearTimeout(hideTimer) : !stickyCardOpen() && showRetouchCard(r, pin)));
        pin.addEventListener("mouseleave", scheduleHideCard);
        pin.addEventListener("click", () => showRetouchCard(r, pin, true));
        return pin;
      }),
    );
    positionPins();
  }

  const FINISHED = new Set(["done", "resolved", "answered"]);

  function positionPins() {
    if (!ui) return;
    let orphanY = 16;
    for (const pin of ui.pins.children) {
      const c = pin.dataset.rid ? state.retouches.find((r) => r.id === pin.dataset.rid) : state.comments.get(pin.dataset.id);
      const r = c && (pin.dataset.rid ? find(c.selector)?.getBoundingClientRect() : targetRect(c));
      // A finished comment whose element is gone (often the agent's own edit changed the markup) has
      // nothing left to point at: it stays in the list (L) but gets no pin.
      pin.hidden = !r && !pin.dataset.rid && FINISHED.has(c?.status);
      if (pin.hidden) continue;
      if (r) {
        pin.style.left = `${Math.min(window.innerWidth - 34, Math.max(4, r.right - 13))}px`;
        pin.style.top = `${Math.min(window.innerHeight - 34, Math.max(4, r.top - 13))}px`;
      } else {
        pin.style.left = `${window.innerWidth - 40}px`;
        pin.style.top = `${orphanY}px`;
        orphanY += 34;
      }
    }
  }

  // A card opened by hovering a pin closes shortly after the mouse leaves both the pin and the card,
  // so there's time to cross the gap between them. Clicking or typing in it keeps it open;
  // clicking elsewhere on the page closes it.
  let cardFor = null;
  let cardSticky = false;
  let hideTimer = 0;

  function mountCard(card, sticky) {
    clearTimeout(hideTimer);
    cardSticky = sticky;
    card.addEventListener("mouseenter", () => clearTimeout(hideTimer));
    card.addEventListener("mouseleave", scheduleHideCard);
    card.addEventListener("pointerdown", () => (cardSticky = true));
    card.addEventListener("focusin", () => (cardSticky = true));
    ui.layer.replaceChildren(card);
  }

  function scheduleHideCard() {
    if (cardSticky) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      const card = ui.layer.querySelector(".card.thread");
      if (!card || cardSticky || state.composer || card.matches(":hover")) return;
      closeCard();
    }, 350);
  }

  // A card the user is working in (clicked, typing, or the Build it form) isn't replaced by hovering another pin.
  const stickyCardOpen = () => cardSticky && Boolean(ui.layer.querySelector(".card"));

  function closeCard() {
    clearTimeout(hideTimer);
    cardFor = null;
    cardSticky = false;
    if (!state.composer) ui.layer.replaceChildren();
  }

  function showCard(c, pin, sticky = false) {
    if (state.composer) return;
    cardFor = c.id;
    const body = [];
    if (c.reference) {
      let where = c.reference.url;
      try {
        const u = new URL(where);
        where = u.host + u.pathname;
      } catch {}
      body.push(h("div", { class: "k-ref" }, h("span", { class: "ref-thumb", "aria-hidden": "true" }), `Reference: ${where}`));
    }
    for (const turn of c.thread || []) body.push(turn.role === "agent" ? h("div", { class: "k-answer md" }, markdown(turn.text)) : h("div", { class: "k-text" }, turn.text));
    body.push(h("div", { class: "k-text" }, c.text));
    const actions = [];
    if (c.status === "working") {
      body.push(h("div", { class: "k-progress" }, h("span", { class: "spin" }), c.progress ? `${c.progress.text} · step ${c.progress.step} · ${c.progress.elapsed}s` : "Starting…"));
      actions.push(h("button", { class: "k-btn danger", onclick: () => act("stop", c.id) }, "Stop"));
    } else if (c.status === "failed") {
      body.push(h("div", { class: "k-reason" }, c.reason || "Failed."));
      actions.push(h("button", { class: "k-btn", onclick: () => act("removeComment", c.id) }, "Remove"));
      actions.push(h("button", { class: "k-btn strong", onclick: () => act("retry", c.id) }, "Retry"));
    } else if (c.status === "resolved" || c.status === "done") {
      if (c.summary) body.push(h("div", { class: "k-answer" }, c.summary));
      if (c.mode !== "ask" && c.hasBefore) body.push(beforeAfter(c));
      if (c.files?.length) body.push(h("div", { class: "k-files" }, c.files.map((f) => f.split("/").pop()).join(", ")));
      if (c.status === "done") actions.push(h("button", { class: "k-btn strong", onclick: () => act("resolve", c.id) }, "Resolve"));
    } else if (c.status === "answered") {
      body.push(h("div", { class: "k-answer md" }, markdown(c.answer || "")));
      const input = h("input", { class: "k-reply", placeholder: "Reply…", "aria-label": "Reply" });
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter" && input.value.trim()) send({ type: "reply", id: c.id, text: input.value.trim() }).then(refresh);
      });
      actions.push(
        input,
        h("button", { class: "k-btn", title: "Build this in one of your projects", onclick: () => openBuildIt(c, pin) }, "Build it"),
        h("button", { class: "k-btn strong", "aria-label": "Resolve", onclick: () => act("resolve", c.id) }, "Resolve"),
      );
    } else if (c.status === "draft") {
      actions.push(h("button", { class: "k-btn", onclick: () => act("removeComment", c.id) }, "Remove"));
    } else if (c.status === "queued") {
      body.push(h("div", { class: "k-reason" }, "Waiting for your agent. It will be sent when the bridge is back."));
    }
    const card = h(
      "div",
      { class: `card thread ${c.status === "answered" || (c.hasBefore && (c.status === "resolved" || c.status === "done")) ? "wide" : ""}` },
      h("div", { class: "k-head" }, h("span", { class: `dot ${c.status} ${c.mode === "ask" ? "ask" : ""}` }), `${c.mode === "ask" ? "Ask · " : ""}${STATUS_TEXT[c.status]}`),
      ...body,
      actions.length ? h("div", { class: "k-foot" }, ...actions) : null,
    );
    const r = pin.getBoundingClientRect();
    const w = card.classList.contains("wide") ? 400 : 320;
    const left = r.right + 8 + w > window.innerWidth - 8 ? r.left - w - 8 : r.right + 8;
    Object.assign(card.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, Math.min(r.top, window.innerHeight - 320))}px` });
    mountCard(card, sticky);
  }

  async function act(type, id) {
    const res = await send({ type, id });
    if (res && res.ok === false && res.error) toast(res.error);
    closeCard();
    await refresh();
  }

  // Small, safe Markdown: ``` code blocks, `inline code`, **bold**, paragraphs. Builds DOM nodes, never HTML strings.
  function markdown(src) {
    const out = [];
    const chunks = String(src).split(/```[\w-]*\n?/);
    chunks.forEach((chunk, i) => {
      if (i % 2 === 1) return out.push(h("pre", {}, chunk.replace(/\n$/, "")));
      for (const para of chunk.split(/\n{2,}/)) {
        if (!para.trim()) continue;
        const p = h("p");
        for (const part of para.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
          if (/^`[^`]+`$/.test(part)) p.append(h("code", {}, part.slice(1, -1)));
          else if (/^\*\*[^*]+\*\*$/.test(part)) p.append(h("strong", {}, part.slice(2, -2)));
          else if (part) p.append(part);
        }
        out.push(p);
      }
    });
    return out;
  }

  // ---- Build it -------------------------------------------------------------
  // Turns an Ask answer about any site into an Edit draft in one of your projects.

  async function openBuildIt(c, pin) {
    const projects = (await send({ type: "listProjects" })) || [];
    if (!projects.length) return toast("Open your app on localhost with Tweak once, so it shows up here.");
    const site = location.host;
    const select = h(
      "select",
      { class: "b-project", "aria-label": "Project" },
      projects.map((p) => h("option", { value: p.folder }, p.branch ? `${p.name} · ${p.branch}` : p.name)),
    );
    const text = h("textarea", { class: "c-text", "aria-label": "Instruction", rows: 3 });
    text.value = `Build this the way ${site} does it: ${c.thread?.[0]?.text || c.text}`;
    const add = h("button", { class: "c-add accent", onclick: () => go() }, "Add as Edit draft");
    const card = h(
      "div",
      { class: "card build" },
      h("div", { class: "b-label" }, "Build it in"),
      h("div", { class: "b-pick" }, select),
      text,
      h("div", { class: "k-ref" }, h("span", { class: "ref-thumb", "aria-hidden": "true" }), `${location.host}${location.pathname} · element + answer`),
      h("div", { class: "c-foot" }, h("span", { class: "ba-note" }, "Opens your app with the draft"), add),
    );
    text.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") ui.layer.replaceChildren();
    });
    const r = pin.getBoundingClientRect();
    const left = r.right + 8 + 380 > window.innerWidth - 8 ? r.left - 388 : r.right + 8;
    Object.assign(card.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, Math.min(r.top, window.innerHeight - 300))}px` });
    ui.layer.replaceChildren(card);
    cardFor = null;
    text.focus();

    async function go() {
      const instruction = text.value.trim();
      if (!instruction) return text.focus();
      const res = await send({
        type: "buildIt",
        folder: select.value,
        text: instruction,
        reference: {
          url: c.pageUrl,
          selector: c.selector,
          html: c.html,
          question: c.thread?.[0]?.text || c.text,
          answer: [...(c.thread || []).filter((t) => t.role === "agent").map((t) => t.text), c.answer].filter(Boolean).join("\n\n"),
        },
      });
      ui.layer.replaceChildren();
      if (!res?.ok) toast(res?.error || "Couldn't create the draft.");
    }
  }

  function toast(message, action) {
    if (!root) return;
    const t = h(
      "div",
      { class: `toast ${action ? "has-action" : ""}`, role: "status" },
      message,
      action ? h("button", { class: "toast-btn", onclick: () => (t.remove(), action.run()) }, action.label) : null,
    );
    root.append(t);
    setTimeout(() => t.remove(), action ? 8000 : 4000);
  }

  // ---- Retouch ----------------------------------------------------------------
  // Temporary changes to this tab only: the agent returns DOM operations and Tweak applies them here.

  function startRetouch() {
    if (!state.connected) return toast("Retouch needs your agent. Start the bridge with npm run bridge.");
    if (state.shooting) endShot();
    closeComposer();
    state.retouchPick = true;
    startPicking();
    setPageCursor("#0F766E");
    ui.hover.classList.add("retouch");
  }

  function openRetouchComposer(el) {
    const selector = cssPath(el);
    const outline = h("div", { class: "outline retouch" });
    const text = h("textarea", {
      class: "c-text",
      "aria-label": "What to change in this tab",
      placeholder: "Change it in this tab only, e.g. \u201cgreet Maya, zero overdue\u201d",
      rows: 3,
    });
    const apply = h("button", { class: "c-add teal", onclick: () => go() }, "Apply ", h("span", { class: "dim" }, "↵"));
    const box = h("div", { class: "composer card" }, text, h("div", { class: "c-foot" }, h("span", { class: "c-mode teal" }, "Retouch · this tab only"), apply));
    text.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        go();
      } else if (e.key === "Escape") closeComposer();
    });
    ui.layer.replaceChildren(outline, box);
    state.composer = { el, selector, outline, box, text };
    positionComposer();
    text.focus();

    async function go() {
      const instruction = text.value.trim();
      if (!instruction) return text.focus();
      closeComposer();
      const r = { id: `r_${Date.now().toString(36)}`, selector, instruction, status: "working", ops: [], undo: [], count: 0 };
      state.retouches.push(r);
      render();
      const res = await send({ type: "retouch", url: pageUrl(), html: el.outerHTML, instruction });
      if (!res?.ok) {
        r.status = "failed";
        r.reason = res?.error || "Retouch failed.";
      } else {
        const target = find(selector) || el;
        r.ops = res.ops;
        r.summary = res.summary;
        const out = applyOps(target, res.ops);
        r.undo = out.undo;
        r.count = out.applied;
        r.status = out.applied ? "done" : "failed";
        if (!out.applied) r.reason = "None of the changes matched the page.";
      }
      render();
    }
  }

  const URL_ATTRS = /^(href|src|action|formaction|xlink:href|srcdoc)$/i;
  const unsafeUrl = (v) => /^\s*(javascript|data:text\/html|vbscript):/i.test(v || "");

  // Parses HTML without running it, then drops scripts, frames, event handlers and javascript: links.
  function safeNodes(html) {
    const t = document.createElement("template");
    t.innerHTML = String(html || "");
    for (const bad of t.content.querySelectorAll("script, iframe, object, embed, link, meta, base, form")) bad.remove();
    for (const el of t.content.querySelectorAll("*")) {
      for (const a of [...el.attributes]) if (/^on/i.test(a.name) || (URL_ATTRS.test(a.name) && unsafeUrl(a.value))) el.removeAttribute(a.name);
    }
    return [...t.content.childNodes];
  }

  function targetsFor(root, selector) {
    if (!selector || selector === ":scope") return [root];
    try {
      const found = [...root.querySelectorAll(selector)];
      if (!found.length && root.matches(selector)) return [root];
      return found.slice(0, 50);
    } catch {
      return [];
    }
  }

  // Applies operations under `root` and returns how to undo each one.
  function applyOps(root, ops) {
    const undo = [];
    let applied = 0;
    for (const op of ops || []) {
      for (const el of targetsFor(root, op.selector)) {
        try {
          switch (op.action) {
            case "setText": {
              const old = [...el.childNodes];
              el.textContent = op.value ?? "";
              undo.push(() => el.replaceChildren(...old));
              break;
            }
            case "setHTML": {
              const old = [...el.childNodes];
              el.replaceChildren(...safeNodes(op.value));
              undo.push(() => el.replaceChildren(...old));
              break;
            }
            case "setAttribute": {
              const name = String(op.name || "");
              if (!name || /^on/i.test(name) || (URL_ATTRS.test(name) && unsafeUrl(op.value))) continue;
              const old = el.getAttribute(name);
              el.setAttribute(name, op.value ?? "");
              undo.push(() => (old === null ? el.removeAttribute(name) : el.setAttribute(name, old)));
              break;
            }
            case "setStyle":
            case "hide": {
              const prop = op.action === "hide" ? "display" : String(op.name || "");
              const value = op.action === "hide" ? "none" : op.value ?? "";
              if (!prop) continue;
              const old = el.style.getPropertyValue(prop);
              const prio = el.style.getPropertyPriority(prop);
              el.style.setProperty(prop, value, "important");
              undo.push(() => (old ? el.style.setProperty(prop, old, prio) : el.style.removeProperty(prop)));
              break;
            }
            case "remove": {
              const parent = el.parentNode;
              const next = el.nextSibling;
              if (!parent || el === root) continue;
              el.remove();
              undo.push(() => parent.insertBefore(el, next && next.parentNode === parent ? next : null));
              break;
            }
            case "insertHTML": {
              const nodes = safeNodes(op.value);
              const where = { beforebegin: "before", afterbegin: "prepend", beforeend: "append", afterend: "after" }[op.position] || "append";
              el[where](...nodes);
              undo.push(() => nodes.forEach((n) => n.remove()));
              break;
            }
            default:
              continue;
          }
          applied += 1;
        } catch {
          // A change that doesn't fit the page is skipped; the rest still apply.
        }
      }
    }
    return { undo, applied };
  }

  function undoRetouch(r) {
    for (const fn of [...r.undo].reverse()) {
      try {
        fn();
      } catch {}
    }
    r.undo = [];
  }

  function removeRetouch(r) {
    // Later changes may sit on top of this one, so undo those first and put them back after.
    const i = state.retouches.indexOf(r);
    const later = state.retouches.slice(i + 1).filter((x) => x.status === "done");
    for (const x of [...later].reverse()) undoRetouch(x);
    undoRetouch(r);
    state.retouches.splice(i, 1);
    for (const x of later) {
      const target = find(x.selector);
      if (target) x.undo = applyOps(target, x.ops).undo;
    }
    ui.layer.replaceChildren();
    render();
  }

  function resetRetouches() {
    for (const r of [...state.retouches].reverse()) undoRetouch(r);
    state.retouches = [];
    ui.layer.replaceChildren();
    render();
  }

  // Hold B: show the page without the Retouch changes, then put them back.
  let peeking = false;
  function peekRetouch(on) {
    if (on === peeking) return;
    peeking = on;
    const done = state.retouches.filter((r) => r.status === "done");
    if (on) for (const r of [...done].reverse()) undoRetouch(r);
    else
      for (const r of done) {
        const target = find(r.selector);
        if (target) r.undo = applyOps(target, r.ops).undo;
      }
  }

  function retouchBar() {
    const count = state.retouches.filter((r) => r.status === "done").reduce((n, r) => n + r.count, 0);
    const working = state.retouches.some((r) => r.status === "working");
    if (!count && !working) return [];
    return [
      h("span", { class: "sep", "aria-hidden": "true" }),
      h("span", { class: "tb-label teal" }, working ? "Retouching…" : `${count} edit${count === 1 ? "" : "s"}`),
      count ? h("button", { class: "tb-text", title: "Undo all Retouch changes", onclick: resetRetouches }, "Reset") : null,
    ];
  }

  function showRetouchCard(r, pin, sticky = false) {
    if (state.composer) return;
    cardFor = r.id;
    const body = [h("div", { class: "k-text" }, r.instruction)];
    const actions = [];
    if (r.status === "working") body.push(h("div", { class: "k-progress" }, h("span", { class: "spin teal" }), "Working out the changes…"));
    else if (r.status === "failed") {
      body.push(h("div", { class: "k-reason" }, r.reason));
      actions.push(h("button", { class: "k-btn", onclick: () => removeRetouch(r) }, "Remove"));
    } else {
      body.push(h("div", { class: "k-answer" }, r.summary || "Done."), h("div", { class: "ba-note pad" }, `${r.count} change${r.count === 1 ? "" : "s"} in this tab only. Hold B to see before.`));
      actions.push(h("button", { class: "k-btn strong", onclick: () => removeRetouch(r) }, "Undo"));
    }
    const card = h(
      "div",
      { class: "card thread" },
      h("div", { class: "k-head" }, h("span", { class: "dot retouch" }), "Retouch"),
      ...body,
      actions.length ? h("div", { class: "k-foot" }, ...actions) : null,
    );
    const rect = pin.getBoundingClientRect();
    const left = rect.right + 8 + 320 > window.innerWidth - 8 ? rect.left - 328 : rect.right + 8;
    Object.assign(card.style, { left: `${Math.max(8, left)}px`, top: `${Math.max(8, Math.min(rect.top, window.innerHeight - 220))}px` });
    mountCard(card, sticky);
  }

  // ---- screenshots -----------------------------------------------------------

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const underCursor = (x, y) => document.elementsFromPoint(x, y).find((n) => n !== host && n !== document.documentElement && n !== document.body);

  async function startShot() {
    stopPicking();
    closeComposer();
    const { frame = true } = await chrome.storage.local.get("frame");
    state.shooting = { kind: "element", frame, target: null, stack: [], drag: null };
    ui.toolbar.style.display = "none";
    ui.pins.style.display = "none";
    ui.shot = h("div", { class: "shot" });
    root.append(ui.shot);
    renderShot();
  }

  function endShot() {
    state.shooting = null;
    ui.shot?.remove();
    ui.shot = null;
    ui.toolbar.style.display = "";
    ui.pins.style.display = "";
  }

  function renderShot() {
    const st = state.shooting;
    if (!st) return;
    const dim = h("div", { class: "shot-dim" });
    const label = h("div", { class: "shot-label" });
    const catcher = h("div", { class: `catcher ${st.kind}` });
    catcher.addEventListener("mousemove", (e) => {
      if (st.kind === "element") {
        const el = underCursor(e.clientX, e.clientY);
        if (el && el !== st.target) {
          st.target = el;
          st.stack = [];
          drawTarget(dim, label);
        }
      } else if (st.drag) {
        st.drag.x2 = e.clientX;
        st.drag.y2 = e.clientY;
        drawArea(dim, label);
      }
    });
    catcher.addEventListener("mousedown", (e) => {
      if (st.kind !== "area") return;
      e.preventDefault();
      st.drag = { x1: e.clientX, y1: e.clientY, x2: e.clientX, y2: e.clientY };
      drawArea(dim, label);
    });
    catcher.addEventListener("mouseup", () => {
      if (st.kind !== "area" || !st.drag) return;
      const { x1, y1, x2, y2 } = st.drag;
      st.drag = null;
      const w = Math.abs(x2 - x1);
      const hgt = Math.abs(y2 - y1);
      if (w < 8 || hgt < 8) return drawArea(dim, label);
      shoot({ x: Math.min(x1, x2) + window.scrollX, y: Math.min(y1, y2) + window.scrollY, w, h: hgt }, "area");
    });
    catcher.addEventListener("click", () => st.kind === "element" && st.target && shootElement(st.target));

    const mode = (kind, text, icon) =>
      h(
        "button",
        { class: "tb-btn", "aria-pressed": String(st.kind === kind), "aria-label": text, title: text, onclick: () => setKind(kind) },
        h("span", { class: `ico ${icon}`, "aria-hidden": "true" }),
      );
    const frameBtn = h(
      "button",
      { class: "frame-btn", role: "switch", "aria-checked": String(st.frame), onclick: toggleFrame },
      h("span", { class: "switch", "aria-hidden": "true" }),
      "Frame",
    );
    const bar = h(
      "div",
      { class: "toolbar capbar", role: "toolbar", "aria-label": "Screenshot" },
      mode("area", "Area: drag over the page", "ico-area"),
      mode("element", "Element: click one (↑ parent, ↓ child)", "ico-element"),
      h("button", { class: "tb-btn", "aria-label": "Whole page", title: "Whole page", onclick: shootPage }, h("span", { class: "ico ico-page", "aria-hidden": "true" })),
      h("span", { class: "sep", "aria-hidden": "true" }),
      h(
        "button",
        { class: "retouch-btn", title: "Retouch the page first (R)", onclick: () => (endShot(), startRetouch()) },
        h("span", { class: "wand", "aria-hidden": "true" }),
        "Retouch",
      ),
      frameBtn,
      h("button", { class: "tb-btn close", "aria-label": "Cancel (Esc)", title: "Cancel (Esc)", onclick: endShot }, "×"),
    );
    ui.shot.replaceChildren(dim, label, catcher, bar);
    if (st.kind === "area") drawArea(dim, label);
    else if (st.target) drawTarget(dim, label);
    else dim.style.display = "none";
  }

  function setKind(kind) {
    state.shooting.kind = kind;
    state.shooting.drag = null;
    renderShot();
  }

  async function toggleFrame() {
    state.shooting.frame = !state.shooting.frame;
    await chrome.storage.local.set({ frame: state.shooting.frame });
    renderShot();
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase();
    if (el.id) return `${tag}#${el.id}`;
    const cls = [...el.classList].find((c) => /^[\w-]+$/.test(c));
    return cls ? `${tag}.${cls}` : tag;
  }

  function placeLabel(label, left, top, text) {
    label.replaceChildren(h("span", { class: "chip mono" }, text), state.shooting.kind === "element" ? h("span", { class: "chip" }, "↑ parent · ↓ child") : null);
    label.style.display = "flex";
    label.style.left = `${Math.max(8, left)}px`;
    label.style.top = `${top > 40 ? top - 34 : top + 8}px`;
  }

  function drawTarget(dim, label) {
    const el = state.shooting.target;
    const r = el.getBoundingClientRect();
    Object.assign(dim.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    placeLabel(label, r.left, r.top, `${describe(el)} · ${Math.round(r.width)}×${Math.round(r.height)}`);
  }

  function drawArea(dim, label) {
    const d = state.shooting.drag;
    if (!d) {
      // Whole screen dimmed until a drag starts.
      Object.assign(dim.style, { display: "block", left: "50%", top: "50%", width: "0px", height: "0px" });
      label.style.display = "none";
      return;
    }
    const left = Math.min(d.x1, d.x2);
    const top = Math.min(d.y1, d.y2);
    const w = Math.abs(d.x2 - d.x1);
    const hgt = Math.abs(d.y2 - d.y1);
    Object.assign(dim.style, { display: "block", left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${hgt}px` });
    placeLabel(label, left, top, `${Math.round(w)}×${Math.round(hgt)}`);
  }

  function shotKey(e) {
    const st = state.shooting;
    const key = e.key;
    if (key === "Escape") endShot();
    else if (st.kind === "element" && st.target && key === "ArrowUp") {
      const parent = st.target.parentElement;
      if (parent && parent !== document.documentElement) {
        st.stack.push(st.target);
        st.target = parent;
      }
    } else if (st.kind === "element" && st.target && key === "ArrowDown") {
      const child = st.stack.pop() || st.target.firstElementChild;
      if (child) st.target = child;
    } else if (key === "Enter" && st.target && st.kind === "element") return shootElement(st.target);
    else return false;
    if (state.shooting) renderShot();
    return true;
  }

  function shootElement(el) {
    const r = el.getBoundingClientRect();
    shoot({ x: r.left + window.scrollX, y: r.top + window.scrollY, w: r.width, h: r.height }, describe(el).replace(/^\w+[.#]/, ""));
  }

  function shootPage() {
    const doc = document.documentElement;
    shoot({ x: window.scrollX, y: 0, w: doc.clientWidth, h: Math.max(doc.scrollHeight, document.body?.scrollHeight || 0) }, location.hostname || "page");
  }

  // Elements that would repeat in every slice of a stitched capture.
  function hideFixed(hidden) {
    for (const el of document.body.querySelectorAll("*")) {
      const pos = getComputedStyle(el).position;
      if (pos === "fixed" || pos === "sticky") {
        hidden.push([el, el.style.visibility]);
        el.style.visibility = "hidden";
      }
    }
  }

  const loadImage = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });

  // Captures a region given in page coordinates, scrolling and stitching when it is taller than the window.
  async function grab(region) {
    const dpr = window.devicePixelRatio;
    const vh = window.innerHeight;
    const vw = document.documentElement.clientWidth;
    const sx0 = window.scrollX;
    const sy0 = window.scrollY;
    const left = Math.max(region.x, sx0);
    const right = Math.min(region.x + region.w, sx0 + vw);
    const top = Math.max(0, region.y);
    const height = Math.min(region.y + region.h - top, Math.floor(30000 / dpr)); // canvas size limit
    const bottom = top + height;
    const width = right - left;
    if (width < 2 || height < 2) throw new Error("Nothing to capture there.");
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    const fits = top >= sy0 && bottom <= sy0 + vh;
    const hidden = [];
    let y = top;
    let lastAt = 0;
    try {
      for (let slice = 0; y < bottom - 0.5 && slice < 200; slice++) {
        if (!fits) window.scrollTo({ left: sx0, top: y, behavior: "instant" });
        if (slice === 1) hideFixed(hidden);
        await nextFrame();
        const wait = 550 - (Date.now() - lastAt); // Chrome allows about two captures a second
        if (wait > 0) await sleep(wait);
        const res = await send({ type: "captureViewport" });
        lastAt = Date.now();
        if (!res?.ok) throw new Error(res?.error || "Chrome didn't allow the capture.");
        const img = await loadImage(res.data);
        const ratio = img.width / window.innerWidth;
        const vy = window.scrollY;
        const sliceTop = Math.max(y, vy);
        const sliceBottom = Math.min(bottom, vy + vh);
        if (sliceBottom <= sliceTop) break;
        ctx.drawImage(
          img,
          (left - window.scrollX) * ratio,
          (sliceTop - vy) * ratio,
          width * ratio,
          (sliceBottom - sliceTop) * ratio,
          0,
          Math.round((sliceTop - top) * dpr),
          canvas.width,
          Math.round((sliceBottom - sliceTop) * dpr),
        );
        y = sliceBottom;
        if (fits) break;
      }
    } finally {
      for (const [el, v] of hidden) el.style.visibility = v;
      window.scrollTo({ left: sx0, top: sy0, behavior: "instant" });
    }
    return canvas;
  }

  // Draws a browser window (dots and an address bar with the site) around the picture.
  function framed(src) {
    const d = window.devicePixelRatio;
    const pad = 40 * d;
    const bar = 36 * d;
    const canvas = document.createElement("canvas");
    canvas.width = src.width + pad * 2;
    canvas.height = src.height + bar + pad * 2;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#E4E2DC";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const win = [pad, pad, src.width, src.height + bar, 10 * d];
    ctx.save();
    ctx.shadowColor = "rgba(23,24,26,.22)";
    ctx.shadowBlur = 24 * d;
    ctx.shadowOffsetY = 8 * d;
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.roundRect(...win);
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(...win);
    ctx.clip();
    ctx.fillStyle = "#F1F0EC";
    ctx.fillRect(pad, pad, src.width, bar);
    ["#E0605A", "#E2B33F", "#5BB65A"].forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(pad + (18 + i * 18) * d, pad + bar / 2, 5.5 * d, 0, Math.PI * 2);
      ctx.fill();
    });
    const pillW = Math.min(420 * d, src.width - 160 * d);
    if (pillW > 60 * d) {
      const px = pad + (src.width - pillW) / 2;
      ctx.fillStyle = "#E3E2DD";
      ctx.beginPath();
      ctx.roundRect(px, pad + 7 * d, pillW, bar - 14 * d, 11 * d);
      ctx.fill();
      ctx.fillStyle = "#6B6E75";
      ctx.font = `500 ${12 * d}px Inter, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(location.host || location.href, px + pillW / 2, pad + bar / 2, pillW - 24 * d);
    }
    ctx.drawImage(src, pad, pad + bar);
    ctx.restore();
    return canvas;
  }

  async function shoot(region, label) {
    const frame = state.shooting?.frame;
    endShot();
    host.style.visibility = "hidden";
    let data;
    try {
      const canvas = await grab(region);
      data = (frame ? framed(canvas) : canvas).toDataURL("image/png");
    } catch (err) {
      host.style.visibility = "";
      return toast(err.message || "Couldn't take the screenshot.");
    }
    host.style.visibility = "";
    const day = new Date().toISOString().slice(0, 10);
    const res = await send({ type: "saveShot", name: `${label}-${day}.png`, data });
    if (!res?.ok) return toast("Couldn't save the screenshot.");
    showSaved(data, res);
  }

  function showSaved(data, res) {
    root.querySelector(".saved")?.remove();
    const copy = h(
      "button",
      {
        class: "icon-btn",
        "aria-label": "Copy image",
        title: "Copy image",
        onclick: async () => {
          try {
            const blob = await (await fetch(data)).blob();
            await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
            toast("Copied.");
          } catch {
            toast("This page doesn't allow copying images. Use the saved file instead.");
          }
        },
      },
      h("span", { class: "ico ico-copy", "aria-hidden": "true" }),
    );
    const finder = res.path
      ? h(
          "button",
          { class: "icon-btn", "aria-label": "Show in Finder", title: "Show in Finder", onclick: () => send({ type: "reveal", path: res.path }) },
          h("span", { class: "ico ico-folder", "aria-hidden": "true" }),
        )
      : null;
    const card = h(
      "div",
      { class: "saved", role: "status" },
      h("div", { class: "saved-preview" }, h("img", { src: data, alt: "Screenshot preview" })),
      h(
        "div",
        { class: "saved-row" },
        h("div", { class: "saved-text" }, h("strong", {}, `Saved to ${res.folder}`), h("span", { class: "saved-name" }, res.name)),
        copy,
        finder,
        h("button", { class: "icon-btn", "aria-label": "Close", title: "Close", onclick: () => card.remove() }, "×"),
      ),
    );
    root.append(card);
    let timer = setTimeout(() => card.remove(), 10000);
    card.addEventListener("mouseenter", () => clearTimeout(timer));
    card.addEventListener("mouseleave", () => (timer = setTimeout(() => card.remove(), 4000)));
  }

  // ---- before / after --------------------------------------------------------

  // Two frames so a style change has painted; the timeout covers tabs where frames are paused.
  const nextFrame = () =>
    Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), new Promise((r) => setTimeout(r, 120))]);

  // Screenshots the part of the element (or box) that is on screen, with Tweak's own UI hidden.
  async function capture(target, id, which) {
    // Tab screenshots are of the top page; inside a frame the element's box would point at the wrong place.
    if (inFrame) return false;
    const r = target instanceof Element ? target.getBoundingClientRect() : target;
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const width = Math.min(window.innerWidth, r.right) - x;
    const height = Math.min(window.innerHeight, r.bottom) - y;
    if (width < 4 || height < 4) return false;
    if (host) host.style.visibility = "hidden";
    await nextFrame();
    const res = await send({ type: "capture", id, which, rect: { x, y, width, height }, dpr: window.devicePixelRatio });
    if (host) host.style.visibility = "";
    return Boolean(res?.ok);
  }

  let afterBusy = false;
  let afterPending = 0;
  // Takes the "after" picture for finished Edit comments whose element is on screen.
  async function captureAfters() {
    if (afterBusy || document.visibilityState !== "visible") return;
    afterBusy = true;
    try {
      const list = (await send({ type: "pendingAfter", url: pageUrl() })) || [];
      let left = 0;
      for (const c of list) {
        const r = targetRect(c);
        if (!r || r.bottom < 0 || r.top > window.innerHeight) {
          left += 1;
          continue;
        }
        if (!(await capture(r, c.id, "after"))) left += 1;
        await new Promise((res) => setTimeout(res, 600)); // Chrome allows ~2 captures a second
      }
      afterPending = left;
    } finally {
      afterBusy = false;
    }
  }

  let lastMutationAt = 0;
  // After the agent finishes, wait for the page to change (hot reload), then take the "after" picture.
  async function onEditFinished(c) {
    // The playground has no dev server to hot-reload it: reload it straight away.
    if (inPlayground) return setTimeout(() => location.reload(), 300);
    const doneAt = Date.now();
    const deadline = doneAt + 4000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      if (lastMutationAt > doneAt && Date.now() - lastMutationAt > 800) break;
    }
    if (lastMutationAt > doneAt) return captureAfters();
    if (state.open) toast("Done. Reload to see the change.", { label: "Reload", run: () => location.reload() });
  }

  function beforeAfter(c) {
    let imgs = {};
    const img = h("img", { class: "ba-img", alt: "" });
    const note = h("div", { class: "ba-note" });
    const bBtn = h("button", { class: "seg", onclick: () => show("before") }, "Before");
    const aBtn = h("button", { class: "seg", onclick: () => show("after") }, "After");
    function show(which) {
      bBtn.setAttribute("aria-pressed", String(which === "before"));
      aBtn.setAttribute("aria-pressed", String(which === "after"));
      const src = imgs[which];
      img.style.display = src ? "" : "none";
      if (src) {
        img.src = src;
        img.alt = `${which === "before" ? "Before" : "After"}: ${c.text}`;
      }
      note.textContent =
        which === "after" && !src ? "The after picture is taken once the page shows the change. Reload if it hasn't." : "Hold B on the page to see it as it was.";
    }
    send({ type: "getImages", id: c.id }).then((r) => {
      imgs = r || {};
      show(imgs.after ? "after" : "before");
    });
    return h("div", { class: "ba" }, h("div", { class: "segs", role: "group", "aria-label": "Before or after" }, bBtn, aBtn), img, note);
  }

  // Hold B: lay the "before" pictures over the page where those elements are now.
  let beforeLayer = null;
  async function showBefores() {
    if (beforeLayer) return;
    beforeLayer = h("div", { class: "befores" });
    root.append(beforeLayer);
    const list = [...state.comments.values()].filter((c) => c.page === pageKey() && c.hasBefore && c.mode !== "ask" && c.status !== "draft");
    for (const c of list) {
      const r = targetRect(c);
      const imgs = await send({ type: "getImages", id: c.id });
      if (!r || !imgs?.before || !beforeLayer) continue;
      const size = c.beforeRect || { width: r.width, height: r.height };
      const img = h("img", { class: "before-img", alt: `Before: ${c.text}`, src: imgs.before });
      Object.assign(img.style, { left: `${Math.max(0, r.left)}px`, top: `${Math.max(0, r.top)}px`, width: `${size.width}px`, height: `${size.height}px` });
      beforeLayer.append(img);
    }
    if (!list.length && !state.retouches.length) toast("No changes with a before picture on this page yet.");
  }
  function hideBefores() {
    beforeLayer?.remove();
    beforeLayer = null;
  }

  function render() {
    if (!state.open) return;
    renderToolbar();
    renderPins();
    renderList();
  }

  // ---- events --------------------------------------------------------------

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "toggle") toggle();
    else if (msg.type === "pick") open().then(startPicking);
    else if (msg.type === "focus") open().then(() => focusComment(msg.id));
    else if (msg.type === "comment") {
      if (msg.comment.page !== pageKey()) return;
      const prev = state.comments.get(msg.comment.id);
      const finished = (s) => s === "resolved" || s === "done";
      if (msg.comment.mode !== "ask" && finished(msg.comment.status) && !finished(prev?.status) && !msg.comment.hasAfter) onEditFinished(msg.comment);
      if (!state.open) return;
      state.comments.set(msg.comment.id, msg.comment);
      render();
      if (cardFor === msg.comment.id) {
        const pin = ui.pins.querySelector(`[data-id="${msg.comment.id}"]`);
        if (pin) showCard(msg.comment, pin, true);
      }
      if (msg.comment.status === "resolved") setTimeout(render, RESOLVED_LINGER_MS + 50);
    } else if (msg.type === "bridge") refresh();
  });

  // ⌥⇧C toggles Tweak. Chrome's own shortcut sends "toggle"; this also catches the keys on the page,
  // for when Chrome hasn't assigned the shortcut (another extension may hold it).
  let lastToggle = 0;
  function toggle() {
    if (Date.now() - lastToggle < 400) return; // both paths fired for one key press
    lastToggle = Date.now();
    state.open ? close() : open();
  }
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.code === "KeyC" && e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        toggle();
      }
    },
    { capture: true, signal },
  );

  document.addEventListener(
    "keydown",
    (e) => {
      // Keys typed inside our own UI (the comment box) are handled there.
      if (!state.open || isOurs(e) || isTyping(e) || e.altKey) return;
      if (state.shooting) {
        if (shotKey(e)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "escape") {
        if (state.listOpen) toggleList();
        else if (state.composer) closeComposer();
        else if (state.picking) stopPicking();
        else close();
      } else if (key === "enter" && (e.metaKey || e.ctrlKey)) sendDrafts();
      else if (e.metaKey || e.ctrlKey) return;
      else if (key === "c") state.picking ? stopPicking() : startPicking();
      else if (key === "s") startShot();
      else if (key === "l") toggleList();
      else if (key === "r") startRetouch();
      else if (key === "h") {
        state.showResolved = !state.showResolved;
        render();
      } else if (key === "b") {
        if (!e.repeat) {
          if (state.retouches.some((r) => r.status === "done")) peekRetouch(true);
          if (state.comments.size) showBefores();
        }
      } else return;
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true, signal },
  );

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (state.open && !state.picking && !state.shooting && cardFor && !isOurs(e)) closeCard();
    },
    { capture: true, signal },
  );

  document.addEventListener(
    "keyup",
    (e) => {
      if (e.key.toLowerCase() === "b") {
        hideBefores();
        peekRetouch(false);
      }
    },
    { capture: true, signal },
  );
  window.addEventListener(
    "blur",
    () => {
      hideBefores();
      peekRetouch(false);
    },
    { signal },
  );

  let raf = 0;
  const reposition = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (!state.open) return;
      positionPins();
      positionComposer();
    });
  };
  window.addEventListener("scroll", reposition, { capture: true, signal });
  window.addEventListener("resize", reposition, { signal });
  const observer = new MutationObserver((records) => {
    if (records.some((m) => m.target !== host)) lastMutationAt = Date.now();
    reposition();
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });

  // "After" pictures: on load (after a reload), when the tab comes back, and when a pending element scrolls into view.
  setTimeout(captureAfters, 1500);
  document.addEventListener("visibilitychange", () => setTimeout(captureAfters, 500), { signal });
  let scrollTimer = 0;
  window.addEventListener(
    "scroll",
    () => {
      if (!afterPending) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(captureAfters, 400);
    },
    { capture: true, signal },
  );

  // ---- reload --------------------------------------------------------------

  // When the extension reloads, the new copy of this script asks this one to step aside.
  document.addEventListener(
    "tweak:retire",
    () => {
      try {
        if (state.open) sessionStorage.setItem("tweak:reopen", "1");
      } catch {}
      try {
        close();
      } catch {}
      host?.remove();
      observer.disconnect();
      life.abort();
    },
    { signal },
  );
  // Reopen once the rest of this script (STYLE below) has loaded.
  setTimeout(() => {
    if (inPlayground) return open();
    try {
      if (!sessionStorage.getItem("tweak:reopen")) return;
      sessionStorage.removeItem("tweak:reopen");
    } catch {
      return;
    }
    open();
  });

  // ---- style ---------------------------------------------------------------

  const STYLE = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif; }
  button { font: inherit; cursor: pointer; }
  .hover, .outline { position: fixed; display: none; border: 2px solid #C2410C; border-radius: 6px; pointer-events: none; }
  .hover { background: rgba(194,65,12,.06); }
  .outline { display: block; }
  .pins, .layer { position: fixed; inset: 0; pointer-events: none; }
  .pin { position: fixed; width: 26px; height: 26px; border-radius: 13px 13px 13px 3px; pointer-events: auto; cursor: pointer;
    display: flex; align-items: center; justify-content: center; font: 700 12px Inter, system-ui, sans-serif; color: #fff;
    box-shadow: 0 2px 6px rgba(23,24,26,.25); transition: transform .12s; }
  .pin:hover { transform: scale(1.1); }
  .pin.draft { background: #fff; border: 2px solid #C2410C; color: #C2410C; }
  .pin.queued { background: #A9ABB0; }
  .pin.working { background: #2563EB; box-shadow: 0 0 0 4px rgba(37,99,235,.2); animation: pulse 1.6s ease-in-out infinite; }
  .pin.failed { background: #DC2626; }
  .pin.resolved, .pin.done { background: #15803D; }
  .pin.draft.ask { border-color: #F59E0B; color: #B45309; }
  /* An answer is waiting: an amber ring keeps growing out of the pin and fading. */
  .pin.answered { background: #F59E0B; animation: answered-ring 1.8s ease-out infinite; }
  @keyframes answered-ring {
    0% { box-shadow: 0 2px 6px rgba(23,24,26,.25), 0 0 0 0 rgba(245,158,11,.6); }
    100% { box-shadow: 0 2px 6px rgba(23,24,26,.25), 0 0 0 14px rgba(245,158,11,0); }
  }
  .outline.ask { border-color: #F59E0B; }
  .segs { position: relative; display: flex; background: #F3F3F1; border-radius: 8px; padding: 2px; }
  .seg { height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent; font-size: 12px; font-weight: 500; color: #5C5F66; display: flex; align-items: center; gap: 4px; }
  .seg[aria-pressed="true"] { background: #fff; color: #17181A; font-weight: 600; box-shadow: 0 1px 2px rgba(23,24,26,.12); }
  .seg:disabled { color: #A9ABB0; cursor: not-allowed; }
  .lock { width: 9px; height: 8px; border: 2px solid #A9ABB0; border-radius: 2px; position: relative; margin-top: 3px; }
  .lock::before { content: ""; position: absolute; left: 0; top: -6px; width: 5px; height: 5px; border: 2px solid #A9ABB0; border-bottom: 0; border-radius: 4px 4px 0 0; }
  .why { display: none; position: absolute; left: 0; top: 36px; width: 230px; background: #17181A; color: #fff; font-size: 12px; line-height: 1.45; padding: 8px 10px; border-radius: 8px; z-index: 1; }
  .segs:hover .why { display: block; }
  .dot.answered { background: #F59E0B; }
  .thread.wide { width: 400px; }
  .md p { margin: 0 0 8px; }
  .md code { font: 500 12.5px ui-monospace, 'JetBrains Mono', monospace; background: #F3F3F1; padding: 1px 4px; border-radius: 4px; }
  .md pre { margin: 0 0 8px; background: #F6F6F4; border-radius: 8px; padding: 10px 12px; font: 12px/1.6 ui-monospace, 'JetBrains Mono', monospace; white-space: pre; overflow-x: auto; max-height: 220px; }
  .k-answer.md { max-height: 320px; overflow-y: auto; }
  .k-reply { flex: 1; height: 32px; border: 0; outline: none; padding: 0 8px; font: 400 13px Inter, system-ui, sans-serif; color: #17181A; }
  .pin.orphan { opacity: .6; }
  @keyframes pulse { 50% { box-shadow: 0 0 0 7px rgba(37,99,235,.08); } }
  @media (prefers-reduced-motion: reduce) { .pin.working, .pin.answered { animation: none; } }
  .card { position: fixed; width: 320px; background: #fff; color: #17181A; border-radius: 14px 14px 14px 4px; pointer-events: auto;
    box-shadow: 0 12px 40px rgba(23,24,26,.18), 0 0 0 1px rgba(23,24,26,.06); font-size: 14px; line-height: 1.45; overflow: hidden; }
  .composer { width: 340px; overflow: visible; }
  .c-text { display: block; width: 100%; border: 0; outline: none; resize: none; padding: 14px 16px 4px; font: 400 14px/1.45 Inter, system-ui, sans-serif; color: #17181A; background: transparent; }
  .c-foot { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 12px; }
  .c-mode { font: 600 12px Inter, system-ui, sans-serif; color: #5C5F66; background: #F3F3F1; padding: 6px 10px; border-radius: 6px; }
  .c-add { height: 32px; padding: 0 12px; border-radius: 8px; border: 0; background: #F3F3F1; font-weight: 600; font-size: 12px; color: #17181A; }
  .dim { color: #5C5F66; font-weight: 500; }
  .thread { padding-bottom: 0; }
  .k-head { display: flex; align-items: center; gap: 8px; padding: 12px 16px 0; font-size: 12px; font-weight: 600; color: #5C5F66; }
  .dot { width: 8px; height: 8px; border-radius: 4px; background: #A9ABB0; }
  .dot.draft { background: #fff; box-shadow: inset 0 0 0 2px #C2410C; }
  .dot.working { background: #2563EB; } .dot.failed { background: #DC2626; } .dot.resolved, .dot.done { background: #15803D; }
  .k-text { padding: 6px 16px 12px; color: #5C5F66; }
  .k-answer { padding: 0 16px 8px; }
  .k-files { padding: 0 16px 12px; font: 500 12px ui-monospace, 'JetBrains Mono', monospace; color: #8A8D93; }
  .k-reason { padding: 0 16px 12px; color: #991B1B; font-size: 13px; }
  .k-progress { display: flex; align-items: center; gap: 8px; padding: 0 16px 12px; font-size: 13px; }
  .spin { width: 12px; height: 12px; border-radius: 6px; border: 2px solid #BFDBFE; border-top-color: #2563EB; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .k-foot { display: flex; justify-content: flex-end; gap: 4px; padding: 8px; border-top: 1px solid #ECECE9; }
  .k-btn { height: 32px; padding: 0 10px; border-radius: 8px; border: 0; background: transparent; font-size: 12px; font-weight: 500; color: #5C5F66; }
  .k-btn:hover { background: #F3F3F1; }
  .k-btn.strong { color: #17181A; font-weight: 600; }
  .k-btn.danger { color: #B91C1C; }
  .toolbar { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); display: flex; align-items: center; gap: 2px; padding: 4px;
    background: #17181A; border-radius: 12px; box-shadow: 0 8px 24px rgba(0,0,0,.25); pointer-events: auto; }
  .tb-btn { width: 44px; height: 44px; border: 0; border-radius: 9px; background: transparent; display: flex; align-items: center; justify-content: center; color: #8A8D93; font-size: 20px; }
  .tb-btn:hover { background: #2A2C31; }
  .tb-btn.comment { background: #C2410C; }
  .tb-btn.comment.on { box-shadow: inset 0 0 0 2px #fff; }
  .tb-btn.close { width: 36px; font-size: 18px; }
  .bubble { width: 16px; height: 16px; border-radius: 8px 8px 8px 2px; background: #fff; }
  .tb-label { padding: 0 10px; font-size: 12px; font-weight: 500; color: #C4C6CB; white-space: nowrap; }
  .tb-label.mono { font-family: ui-monospace, 'JetBrains Mono', monospace; }
  .tb-label.strong { color: #fff; font-size: 13px; }
  .tb-label.warn { color: #FCA5A5; }
  .tb-send { height: 44px; padding: 0 14px; border: 0; border-radius: 9px; background: #fff; color: #17181A; font-size: 13px; font-weight: 600; }
  .ba { padding: 0 16px 12px; display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
  .ba-img { max-width: 100%; max-height: 220px; border-radius: 8px; box-shadow: 0 0 0 1px #ECECE9; background: #fff; }
  .ba-note { font-size: 12px; color: #8A8D93; }
  .befores { position: fixed; inset: 0; pointer-events: none; }
  .before-img { position: fixed; box-shadow: 0 0 0 2px #C2410C, 0 8px 24px rgba(23,24,26,.2); background: #fff; }
  .toast.has-action { display: flex; align-items: center; gap: 12px; pointer-events: auto; }
  .toast-btn { height: 28px; padding: 0 10px; border: 0; border-radius: 6px; background: #fff; color: #17181A; font-size: 12px; font-weight: 600; }
  .hicon { width: 20px; height: 20px; color: #C4C6CB; }
  .tb-btn:hover .hicon { color: #fff; }
  .shot { position: fixed; inset: 0; pointer-events: none; }
  .catcher { position: fixed; inset: 0; pointer-events: auto; cursor: pointer; }
  .catcher.area { cursor: crosshair; }
  .shot-dim { position: fixed; border-radius: 4px; box-shadow: 0 0 0 2px #fff, 0 0 0 9999px rgba(23,24,26,.45); pointer-events: none; }
  .shot-label { position: fixed; display: none; gap: 6px; pointer-events: none; }
  .chip { background: rgba(255,255,255,.95); color: #3F4147; font-size: 12px; font-weight: 500; padding: 5px 8px; border-radius: 6px; }
  .chip.mono { font-family: ui-monospace, 'JetBrains Mono', monospace; color: #17181A; background: #fff; }
  .capbar .tb-btn[aria-pressed="true"] { background: #3A3C41; }
  .sep { width: 1px; height: 24px; background: #3A3C41; margin: 0 6px; }
  .ico { display: block; width: 18px; height: 18px; position: relative; }
  .ico-area { border: 2px dashed #C4C6CB; border-radius: 2px; }
  .ico-element { width: 18px; height: 13px; border: 2px solid #C4C6CB; border-radius: 3px; }
  .ico-page { width: 13px; height: 18px; border: 2px solid #C4C6CB; border-radius: 3px; }
  [aria-pressed="true"] > .ico { border-color: #fff; }
  .frame-btn { height: 44px; padding: 0 10px; border: 0; border-radius: 9px; background: transparent; color: #fff; font-size: 13px; font-weight: 500; display: flex; align-items: center; gap: 8px; }
  .switch { width: 28px; height: 16px; border-radius: 8px; background: #3A3C41; position: relative; }
  .switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 6px; background: #fff; transition: left .12s; }
  .frame-btn[aria-checked="true"] .switch { background: #C2410C; }
  .frame-btn[aria-checked="true"] .switch::after { left: 14px; }
  .saved { position: fixed; right: 24px; bottom: 24px; width: 360px; background: #fff; border-radius: 14px; overflow: hidden; pointer-events: auto;
    box-shadow: 0 16px 48px rgba(23,24,26,.24), 0 0 0 1px rgba(23,24,26,.06); }
  .saved-preview { background: #E4E2DC; padding: 16px; display: flex; justify-content: center; }
  .saved-preview img { max-width: 100%; max-height: 200px; border-radius: 4px; }
  .saved-row { display: flex; align-items: center; gap: 4px; padding: 12px 8px 12px 16px; }
  .saved-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
  .saved-name { font: 12px ui-monospace, 'JetBrains Mono', monospace; color: #8A8D93; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .icon-btn { width: 36px; height: 36px; border: 0; border-radius: 8px; background: transparent; color: #3F4147; font-size: 18px; display: flex; align-items: center; justify-content: center; }
  .icon-btn:hover { background: #F3F3F1; }
  .ico-copy { width: 12px; height: 12px; border: 2px solid #3F4147; border-radius: 2px; box-shadow: 3px -3px 0 -1px #fff, 3px -3px 0 1px #3F4147; }
  .ico-folder { width: 16px; height: 12px; border: 2px solid #3F4147; border-radius: 2px 3px 3px 3px; }
  .pin[hidden] { display: none; }
  .hover.marquee, .outline.area { border-style: dashed; border-radius: 2px; background: rgba(194,65,12,.08); }
  .hover.retouch, .outline.retouch { border-color: #0F766E; }
  .hover.retouch { background: rgba(15,118,110,.06); }
  .c-mode.teal { color: #0F766E; background: #F0FDFA; }
  .c-add.teal { background: #0F766E; color: #fff; }
  .c-add.teal .dim { color: #CCFBF1; }
  .pin.retouch { background: #0F766E; }
  .pin.retouch.working { box-shadow: 0 0 0 4px rgba(15,118,110,.2); animation: pulse-teal 1.6s ease-in-out infinite; }
  .pin.retouch.failed { background: #DC2626; }
  @keyframes pulse-teal { 50% { box-shadow: 0 0 0 7px rgba(15,118,110,.08); } }
  .dot.retouch { background: #0F766E; }
  .spin.teal { border-color: #CCFBF1; border-top-color: #0F766E; }
  .ba-note.pad { padding: 0 16px 12px; }
  .tb-label.teal { color: #5EEAD4; }
  .tb-text { height: 44px; padding: 0 10px; border: 0; border-radius: 9px; background: transparent; color: #C4C6CB; font-size: 13px; font-weight: 500; }
  .tb-text:hover { background: #2A2C31; }
  .retouch-btn { height: 44px; padding: 0 10px; border: 0; border-radius: 9px; background: transparent; color: #C4C6CB; font-size: 13px; font-weight: 500; display: flex; align-items: center; gap: 8px; }
  .retouch-btn:hover { background: #2A2C31; }
  .wand { width: 14px; height: 3px; background: #5EEAD4; border-radius: 2px; transform: rotate(-45deg); position: relative; }
  .wand::after { content: "✦"; position: absolute; right: -7px; top: -9px; font-size: 9px; color: #5EEAD4; transform: rotate(45deg); }
  .k-ref { display: flex; align-items: center; gap: 8px; margin: 0 16px 12px; padding: 6px 8px; border-radius: 8px; background: #F6F6F4; font-size: 12px; color: #5C5F66; }
  .ref-thumb { width: 28px; height: 18px; flex: none; border-radius: 4px; background: linear-gradient(135deg, #1D1B2C, #3A2E7A); }
  .build { width: 380px; }
  .b-label { padding: 14px 16px 0; font-size: 12px; font-weight: 600; color: #8A8D93; }
  .b-pick { padding: 6px 8px 0; }
  .b-project { width: 100%; height: 36px; border: 0; border-radius: 8px; background: #F6F6F4; padding: 0 8px; font: 600 14px Inter, system-ui, sans-serif; color: #17181A; }
  .c-add.accent { background: #C2410C; color: #fff; }
  .c-add.accent .dim { color: #FED7AA; }
  .tb-btn { position: relative; }
  .tb-btn.on { background: #3A3C41; }
  .tb-btn.on .hicon { color: #fff; }
  .badge { position: absolute; top: 6px; right: 5px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #C2410C; color: #fff;
    font-size: 10px; font-weight: 700; line-height: 16px; text-align: center; box-shadow: 0 0 0 2px #17181A; }
  .tb-text.strong { color: #fff; font-size: 13px; font-weight: 600; }
  .list-panel { position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%); width: 420px; max-height: min(480px, calc(100vh - 120px)); display: flex; flex-direction: column;
    background: #fff; color: #17181A; border-radius: 14px; pointer-events: auto; box-shadow: 0 16px 48px rgba(23,24,26,.2), 0 0 0 1px rgba(23,24,26,.06); overflow: hidden; }
  .l-head { display: flex; align-items: center; justify-content: space-between; padding: 12px 12px 6px 16px; font-size: 13px; font-weight: 600; color: #5C5F66; }
  .l-switch { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 6px; border: 0; border-radius: 6px; background: transparent; font-size: 12px; font-weight: 500; color: #5C5F66; }
  .l-switch .switch { background: #D4D5D8; }
  .l-switch[aria-checked="true"] .switch { background: #15803D; }
  .l-switch.send-now[aria-checked="true"] .switch { background: #C2410C; }
  .l-foot { min-height: 50px; }
  .l-switch[aria-checked="true"] .switch::after { left: 14px; }
  .l-rows { overflow-y: auto; padding: 2px 8px 8px; }
  .l-row { display: flex; align-items: center; border-radius: 8px; }
  .l-row:hover { background: #F6F6F4; }
  .l-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 9px 8px; border: 0; background: transparent; text-align: left; color: inherit; font-size: 14px; }
  .l-text { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .l-state { font-size: 12px; color: #8A8D93; }
  .l-state.working { color: #1D4ED8; } .l-state.failed { color: #B91C1C; } .l-state.answered { color: #B45309; } .l-state.resolved, .l-state.done { color: #15803D; }
  .l-pin { width: 16px; height: 16px; flex: none; border-radius: 8px 8px 8px 2px; background: #A9ABB0; }
  .l-pin.draft { background: transparent; box-shadow: inset 0 0 0 2px #C2410C; }
  .l-pin.draft.ask { box-shadow: inset 0 0 0 2px #F59E0B; }
  .l-pin.working { background: #2563EB; } .l-pin.failed { background: #DC2626; } .l-pin.answered { background: #F59E0B; } .l-pin.resolved, .l-pin.done { background: #15803D; }
  .l-x { width: 28px; height: 28px; margin-right: 4px; border: 0; border-radius: 6px; background: transparent; color: #8A8D93; font-size: 16px; visibility: hidden; }
  .l-row:hover .l-x, .l-x:focus-visible { visibility: visible; }
  .l-x:hover { background: #ECECE9; color: #17181A; }
  .l-empty { padding: 20px 16px 24px; font-size: 13px; color: #8A8D93; }
  .l-foot { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 16px; border-top: 1px solid #ECECE9; }
  .tb-send.small { height: 34px; background: #17181A; color: #fff; display: flex; align-items: center; gap: 6px; }
  .kbd { font: 500 11px ui-monospace, 'JetBrains Mono', monospace; color: #A9ABB0; }
  .toast { position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%); max-width: 420px; background: #17181A; color: #fff;
    padding: 10px 14px; border-radius: 10px; font-size: 13px; line-height: 1.4; pointer-events: none; box-shadow: 0 8px 24px rgba(0,0,0,.25); }
  `;
})();
