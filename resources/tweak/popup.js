// Toolbar popup: project, comments on this page, resolved history, shortcuts, and first-run connect.
const app = document.getElementById("app");
const STATE_TEXT = { draft: "Draft", queued: "Queued", working: "Working", failed: "Failed", answered: "Answered", resolved: "Resolved", done: "Done" };

let tab = null;
let data = null;
let view = "main"; // main | settings | shortcuts
let query = "";
let settings = null;
let listTab = "open";
let menuOpen = false;
let poll = 0;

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

const send = (msg) => chrome.runtime.sendMessage(msg);
const toTab = (msg) => chrome.tabs.sendMessage(tab.id, msg).then(() => true, () => false);

const gearIcon = () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({ width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "#8A8D93", "stroke-width": 2, "stroke-linecap": "round", "aria-hidden": "true" }))
    svg.setAttribute(k, v);
  svg.innerHTML = '<circle cx="12" cy="12" r="3"></circle><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"></path>';
  return svg;
};

const keyboardIcon = () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "#8A8D93");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = '<rect x="2" y="6" width="20" height="12" rx="2"></rect><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"></path>';
  return svg;
};

function header() {
  const dot = h("span", {
    class: `status ${data.connected ? "on" : "off"}`,
    role: "img",
    "aria-label": data.connected ? "Agent connected" : "Agent not connected",
  });
  return h(
    "div",
    { class: "head" },
    h("div", { class: "brand" }, h("span", { class: "logo", "aria-hidden": "true" }), "Tweak", dot),
    h("button", { class: "icon", "aria-label": "Settings", onclick: () => go("settings") }, gearIcon()),
  );
}

function projectPicker() {
  const p = data.project;
  const detected = data.detected;
  const label = p
    ? [h("span", { class: "project-name" }, p.name), p.branch ? h("span", { class: "mono" }, `${p.branch}${p.worktree ? " · worktree" : ""}`) : null]
    : [h("span", { class: "project-name" }, "No project")];
  const btn = h(
    "button",
    { class: "project-btn", "aria-haspopup": "menu", "aria-expanded": String(menuOpen), onclick: () => ((menuOpen = !menuOpen), render()) },
    ...label,
    h("span", { class: "chev", "aria-hidden": "true" }, "▾"),
  );
  const items = [];
  if (detected) {
    items.push(
      h(
        "button",
        { role: "menuitemradio", "aria-checked": String(!data.noProject), onclick: () => setNoProject(false) },
        h("span", {}, detected.name),
        detected.branch ? h("span", { class: "mono" }, detected.branch) : null,
        !data.noProject ? h("span", { class: "check" }, "✓") : null,
      ),
    );
  }
  items.push(
    h(
      "button",
      { role: "menuitemradio", "aria-checked": String(!p), onclick: () => setNoProject(true) },
      "No project",
      !p ? h("span", { class: "check" }, "✓") : null,
    ),
  );
  return h(
    "div",
    { class: "project" },
    btn,
    menuOpen ? h("div", { class: "menu", role: "menu" }, ...items) : null,
    !p ? h("div", { class: "note" }, detected ? "Comments can only Ask while no project is selected." : "This site isn't running on your machine, so comments can only Ask.") : null,
  );
}

async function setNoProject(value) {
  menuOpen = false;
  await send({ type: "setNoProject", url: tab.url, value });
  await load();
}

function commentRow(c) {
  return h(
    "button",
    { class: "row", onclick: () => focusComment(c) },
    h("span", { class: `pin ${c.status} ${c.mode === "ask" ? "ask" : ""}`, "aria-hidden": "true" }),
    h("span", { class: "row-text" }, c.text),
    h("span", { class: `row-state ${c.status}` }, STATE_TEXT[c.status] || c.status),
  );
}

async function focusComment(c) {
  if (c.pageUrl.split("#")[0] !== tab.url.split("#")[0]) {
    await chrome.tabs.update(tab.id, { url: c.pageUrl });
  } else {
    await toTab({ type: "focus", id: c.id });
  }
  window.close();
}

function list() {
  if (listTab === "open") {
    if (!data.open.length) return h("div", { class: "empty" }, "No comments on this page yet.");
    return data.open.map(commentRow);
  }
  if (!data.resolved.length) return h("div", { class: "empty" }, "Resolved comments from every page show up here.");
  const search = h("input", { class: "search", type: "search", placeholder: "Search all pages", "aria-label": "Search resolved comments", value: query });
  search.addEventListener("input", () => {
    query = search.value;
    const list = document.querySelector(".history");
    list.replaceChildren(...historyRows());
  });
  queueMicrotask(() => search.focus());
  return [search, h("div", { class: "history" }, historyRows())];
}

function dayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function historyRows() {
  const q = query.trim().toLowerCase();
  const hits = data.resolved.filter((c) => !q || [c.text, c.summary, c.answer, c.page].some((v) => v && v.toLowerCase().includes(q)));
  if (!hits.length) return [h("div", { class: "empty" }, "Nothing matches.")];
  const out = [];
  let last = null;
  for (const c of hits.slice(0, 200)) {
    let where = c.page;
    try {
      const u = new URL(c.page);
      where = u.host === new URL(tab.url).host ? u.pathname : u.host + u.pathname;
    } catch {}
    const label = `${dayLabel(c.resolvedAt || c.createdAt)} · ${where}`;
    if (label !== last) {
      last = label;
      out.push(h("div", { class: "group" }, label));
    }
    out.push(commentRow(c));
  }
  return out;
}

function mainView() {
  const drafts = data.open.filter((c) => c.status === "draft").length;
  const footer = h(
    "div",
    { class: "foot" },
    drafts
      ? h("button", { class: "primary", onclick: sendDrafts }, `Send ${drafts} draft${drafts > 1 ? "s" : ""}`)
      : h("button", { class: "primary", onclick: commentOnPage }, "Comment on this page"),
  );
  const tabBtn = (id, label) =>
    h("button", { class: "tab", role: "tab", "aria-selected": String(listTab === id), onclick: () => ((listTab = id), render()) }, label);
  return [
    header(),
    projectPicker(),
    h("div", { class: "tabs", role: "tablist" }, tabBtn("open", "Open"), tabBtn("resolved", "Resolved")),
    h("div", { class: "list" }, list()),
    footer,
  ];
}

async function sendDrafts() {
  await send({ type: "sendDrafts", url: tab.url });
  await load();
}

async function commentOnPage() {
  const ok = await toTab({ type: "pick" });
  if (!ok) return showUnavailable();
  window.close();
}

// The copy that comes with Circle: the Tweak app connects it to the agent.
const IN_CIRCLE = chrome.runtime.id === "jaheaecaindbjfpifhkofhblphhilanm";
const APP_PAGE = "https://dobrinov.github.io/tools/tweak/";

function connectView() {
  if (IN_CIRCLE && navigator.platform.startsWith("Mac")) {
    return [
      header(),
      h(
        "div",
        { class: "connect" },
        h("h1", {}, "Open the Tweak app"),
        h("p", {}, "It connects Circle to Claude Code on your Mac. With it open, you can also comment on anything else on your screen."),
      ),
      h("div", { class: "waiting" }, h("span", { class: "spin", "aria-hidden": "true" }), "Waiting for the connection…"),
      h("div", { class: "fine" }, "You can still leave comments. They are sent once you connect."),
      h(
        "div",
        { class: "foot" },
        h("button", { onclick: () => chrome.tabs.create({ url: APP_PAGE }).then(() => window.close()) }, "Get Tweak"),
        h("button", { class: "primary", onclick: commentOnPage }, "Comment on this page"),
      ),
    ];
  }
  const cmd = "npm run bridge";
  const copy = h("button", { onclick: () => navigator.clipboard.writeText(cmd).then(() => (copy.textContent = "Copied")) }, "Copy");
  return [
    header(),
    h(
      "div",
      { class: "connect" },
      h("h1", {}, "Connect your coding agent"),
      h("p", {}, "Run this in the Tweak folder and keep the terminal open. It lets Tweak talk to Claude Code and find which folder a localhost site runs from."),
    ),
    h("div", { class: "cmd" }, h("code", {}, cmd), copy),
    h("div", { class: "waiting" }, h("span", { class: "spin", "aria-hidden": "true" }), "Waiting for the connection…"),
    h("div", { class: "fine" }, "You can still leave comments. They are sent once you connect."),
    h("div", { class: "foot" }, h("button", { class: "primary", onclick: commentOnPage }, "Comment on this page")),
  ];
}

function settingsView() {
  const row = (label, sub, control) =>
    h("div", { class: "setting" }, h("div", { class: "setting-text" }, h("span", {}, label), sub ? h("span", { class: "sub" }, sub) : null), control);
  const toggle = (key) =>
    h("button", {
      class: "toggle",
      role: "switch",
      "aria-checked": String(Boolean(settings[key])),
      "aria-label": key,
      onclick: async () => {
        settings[key] = !settings[key];
        await send({ type: "setSetting", key, value: settings[key] });
        render();
      },
    });
  const saveTo = h(
    "select",
    { class: "select", "aria-label": "Save screenshots to" },
    ["Desktop", "Downloads"].map((v) => h("option", { value: v, selected: settings.saveTo === v }, v)),
  );
  saveTo.addEventListener("change", () => send({ type: "setSetting", key: "saveTo", value: saveTo.value }).then(() => (settings.saveTo = saveTo.value)));
  const agent = settings.bridge ? `Connected · bridge ${settings.bridge.version}` : "Not connected";
  return [
    h(
      "div",
      { class: "head back" },
      h("button", { class: "icon", "aria-label": "Back", onclick: () => go("main") }, "‹"),
      h("div", { class: "brand" }, "Settings"),
    ),
    h(
      "div",
      { class: "settings" },
      row("Agent", agent, h("span", { class: "value" }, settings.bridge?.agent || "Claude Code")),
      row("Save screenshots to", settings.saveTo === "Desktop" ? "Needs the bridge; otherwise Downloads" : null, saveTo),
      row("Browser frame", "On by default", toggle("frame")),
      row("Send right away", settings.sendNow ? "Each comment goes to the agent when you add it" : "Comments wait as drafts until you press Send", toggle("sendNow")),
      row("Resolve automatically", "When the agent says it's done", toggle("autoResolve")),
      h("div", { class: "divider" }),
      h("button", { class: "setting link", onclick: () => go("shortcuts") }, h("span", {}, "Keyboard shortcuts"), h("kbd", {}, "⌥⇧C ›")),
      h(
        "button",
        { class: "setting link", onclick: () => chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") }).then(() => window.close()) },
        h("span", {}, "Welcome tour and practice app"),
        h("kbd", {}, "›"),
      ),
    ),
  ];
}

function shortcutsView() {
  const keys = [
    ["Comment", "C"],
    ["Switch Ask / Edit", "Tab"],
    ["Add to batch", "↵"],
    ["Send all drafts", "⌘↵"],
    ["All comments on this page", "L"],
    ["Screenshot", "S"],
    ["Retouch the page", "R"],
    ["Hold to see before", "B"],
    ["Show resolved", "H"],
    ["Close", "Esc"],
  ];
  return [
    h(
      "div",
      { class: "head back" },
      h("button", { class: "icon", "aria-label": "Back", onclick: () => go("settings") }, "‹"),
      h("div", { class: "brand" }, "Shortcuts"),
    ),
    h(
      "div",
      { class: "keys" },
      h("div", { class: "key first" }, h("span", {}, "Show / hide Tweak"), h("kbd", {}, "⌥⇧C")),
      keys.map(([label, key]) => h("div", { class: "key" }, h("span", {}, label), h("kbd", {}, key))),
      h(
        "p",
        { class: "note", style: "padding: 12px 0 0" },
        IN_CIRCLE
          ? "⌥⇧C opens Tweak on the page. When the Tweak app is open, it answers the shortcut instead, here and in every other app."
          : "⌥⇧C works while the page has focus. To use it from anywhere, set a key at chrome://extensions/shortcuts.",
      ),
    ),
  ];
}

function showUnavailable() {
  app.replaceChildren(
    ...[
      header(),
      h("div", { class: "empty" }, "Tweak can't run on this page. Try it on a regular website, or reload the page if you just installed Tweak."),
    ],
  );
}

async function go(v) {
  if (v === "settings") settings = await send({ type: "getSettings" });
  view = v;
  render();
}

function render() {
  if (!data) return;
  // Don't redraw under the user's typing or an open settings page on the timed refresh.
  const nodes = view === "shortcuts" ? shortcutsView() : view === "settings" ? settingsView() : data.connected ? mainView() : connectView();
  app.replaceChildren(...nodes.flat());
}

async function load() {
  const state = await send({ type: "getPopupState", url: tab.url });
  const changed = JSON.stringify(state) !== JSON.stringify(data);
  data = state;
  if (changed && view === "main" && !(listTab === "resolved" && query)) render();
  clearTimeout(poll);
  poll = setTimeout(load, data.connected ? 3000 : 1500);
}

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !/^https?:/.test(tab.url)) {
    data = { connected: false };
    return showUnavailable();
  }
  await load();
})();
