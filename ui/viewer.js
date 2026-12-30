// Shows JSON and Markdown files nicely: a tree or table, or the formatted page,
// with search and the file as it is ("Raw").
//
// Runs in an isolated world over the plain text Chromium shows for such files,
// in a closed shadow root. Nothing in the file is trusted: its text goes in as
// text, and formatted Markdown through `clean`, which only lets known elements
// and web addresses pass. Circle calls it with what the file is ("json" or
// "md") and the space's hue. `marked` is in ui/vendor.
(kind, hue) => {
  if (window.__circleViewer) return true;
  const source = document.body?.querySelector("pre")?.textContent;
  if (source == null) return false;

  const ROW = 26; // height of a row in the tree and table
  const LINE = 20; // and of a line of the file
  const BIG = 5e6; // files this long start as Raw
  const MANY = 4000; // lines, after which only those in view are drawn
  const PAINTED = 5000; // matches that get marked at once
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const CSS_TEXT = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .v { --p: #fff; --p2: #f4f5f8; --line: rgb(20 24 40 / .12); --t: #1b1f2a; --m: #5a6172; --acc: hsl(${hue} 60% 40%); --on: #fff;
      --sel: hsl(${hue} 70% 94%); --key: #3450d6; --str: #1e7b3c; --num: #855600; --bool: #a8237a; --hit: #ffe08a; --cur: #ff9f43;
      position: fixed; inset: 0; z-index: 2147483000; display: flex; flex-direction: column; background: var(--p); color: var(--t);
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color-scheme: light; -webkit-font-smoothing: antialiased; }
    @media (prefers-color-scheme: dark) { .v { --p: #141821; --p2: #0e1118; --line: rgb(255 255 255 / .12); --t: #e6e8ee; --m: #9aa1b2;
      --acc: hsl(${hue} 75% 74%); --on: #0e1118; --sel: hsl(${hue} 30% 24%); --key: #b5c3ff; --str: #9be3b0; --num: #f5c987; --bool: #f7a6da;
      --hit: #6b5312; --cur: #a85d0c; color-scheme: dark; } }
    button { font: inherit; color: inherit; background: none; border: 0; padding: 0; text-align: left; cursor: default; }
    :focus-visible { outline: 2px solid var(--acc); outline-offset: -2px; }
    [hidden] { display: none !important; }
    .mono { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; }
    ::highlight(circle-hit) { background-color: var(--hit); color: inherit; }
    ::highlight(circle-cur) { background-color: var(--cur); color: inherit; }

    header { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--line); }
    header h1 { margin: 0 6px 0 2px; font-size: 14px; font-weight: 650; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .search { flex: 1 1 220px; max-width: 420px; display: flex; align-items: center; gap: 4px; height: 34px; padding: 0 4px 0 11px; border-radius: 8px; border: 1px solid var(--line); background: var(--p2); }
    .search:focus-within { border-color: var(--acc); }
    .search svg { flex: none; width: 14px; height: 14px; margin-right: 3px; fill: none; stroke: var(--m); stroke-width: 2.2; stroke-linecap: round; }
    .search input { flex: 1; min-width: 0; height: 100%; border: 0; outline: none; background: transparent; color: var(--t); font: inherit; }
    .search output { color: var(--m); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .search button { width: 26px; height: 26px; border-radius: 6px; text-align: center; }
    .search button:hover, .link:hover, .crumb:hover { background: var(--sel); }
    .end { margin-left: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .views { display: flex; gap: 2px; padding: 3px; border-radius: 9px; background: var(--p2); border: 1px solid var(--line); }
    .views button { height: 26px; padding: 0 13px; border-radius: 6px; font-weight: 600; font-size: 12.5px; color: var(--m); }
    .views button[aria-pressed="true"] { background: var(--acc); color: var(--on); }
    .views button:disabled { opacity: .45; }
    .btn { height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line); font-weight: 600; font-size: 12.5px; text-align: center; }
    .btn:hover { background: var(--p2); }
    .btn.main { background: var(--acc); color: var(--on); border-color: transparent; }
    .bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 2px; min-height: 38px; padding: 4px 12px; border-bottom: 1px solid var(--line); font-size: 12.5px; }
    .crumb { padding: 4px 7px; border-radius: 6px; color: var(--m); max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .crumb:last-of-type { color: var(--t); font-weight: 600; }
    .sep { color: var(--m); }
    .bar .tools { margin-left: auto; display: flex; gap: 2px; }
    .link { padding: 5px 9px; border-radius: 6px; color: var(--m); }
    .bad { padding: 9px 14px; background: hsl(38 90% 50% / .16); border-bottom: 1px solid var(--line); }

    .main { flex: 1; min-height: 0; display: flex; }
    .pane { flex: 1 1 0; min-width: 0; overflow: auto; position: relative; overscroll-behavior: contain; }
    .pane + .pane { border-left: 1px solid var(--line); }
    .pane:focus { outline: none; }
    .space { position: relative; min-width: 100%; }
    .row { position: absolute; left: 8px; right: 8px; height: ${ROW}px; display: flex; align-items: center; gap: 8px; padding-right: 10px; border-radius: 6px; white-space: pre; }
    .row:hover { background: var(--p2); }
    .row[aria-selected="true"] { background: var(--sel); }
    .row .arrow { flex: 0 0 12px; font-size: 9px; color: var(--m); }
    .row .k { flex: none; max-width: 45%; overflow: hidden; text-overflow: ellipsis; color: var(--key); }
    .row .k.i { color: var(--m); }
    .row .swatch { flex: none; width: 13px; height: 13px; border-radius: 4px; border: 1px solid var(--line); }
    .row .x { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .o, .a, .z { color: var(--m); } .s { color: var(--str); } .n { color: var(--num); } .b { color: var(--bool); }
    aside { flex: 0 0 284px; padding: 18px; border-left: 1px solid var(--line); overflow: auto; display: flex; flex-direction: column; gap: 14px; }
    aside h2 { margin: 3px 0 0; font-size: 15px; overflow-wrap: anywhere; }
    aside small { font-size: 12px; color: var(--m); }
    aside p { margin: 0; font-size: 15px; line-height: 1.45; overflow-wrap: anywhere; white-space: pre-wrap; user-select: text; }
    aside .swatch { height: 84px; border-radius: 10px; border: 1px solid var(--line); }
    aside .acts { display: flex; flex-direction: column; gap: 6px; }
    a { color: var(--acc); }

    table.data { table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: 13px; }
    .data th { position: sticky; top: 0; z-index: 1; padding: 0; background: var(--p2); border-bottom: 1px solid var(--line); }
    .data th button { width: 100%; padding: 9px 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .data td { height: 34px; padding: 0 14px; border-bottom: 1px solid var(--line); overflow: hidden; text-overflow: ellipsis; white-space: pre; font-variant-numeric: tabular-nums; }
    .data .r, .data .r button { text-align: right; }
    .data tbody tr.d:hover td { background: var(--p2); }
    .data tr.f td { height: auto; padding: 0; border: 0; }
    .none { padding: 20px 14px; margin: 0; color: var(--m); }

    .raw { padding: 12px 0 24px; font-size: 12.5px; line-height: ${LINE}px; tab-size: 4; user-select: text; cursor: text; width: max-content; min-width: 100%; }
    .raw.wrap { width: auto; }
    .l { display: flex; min-height: ${LINE}px; }
    .l::before { content: attr(data-n); flex: 0 0 var(--gutter); padding-right: 16px; text-align: right; color: var(--m); }
    .l span { white-space: pre; padding-right: 16px; }
    .wrap .l span { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; }
    .part { content-visibility: auto; }
    .raw.far .l { position: absolute; left: 0; }
    .raw.whole { padding: 12px 16px 24px; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; width: auto; }

    nav { flex: 0 0 224px; padding: 18px 10px; border-right: 1px solid var(--line); overflow: auto; display: flex; flex-direction: column; gap: 2px; }
    nav button { flex: none; padding: 7px 10px; border-radius: 7px; color: var(--m); overflow-wrap: anywhere; }
    nav button:hover { background: var(--p2); }
    nav button[aria-current="true"] { background: var(--sel); color: var(--t); font-weight: 600; }
    article { max-width: 764px; margin: 0 auto; padding: 40px 32px 90px; font-size: 15.5px; line-height: 1.6; overflow-wrap: break-word; user-select: text; cursor: auto; }
    article > :first-child { margin-top: 0; }
    article h1 { margin: 34px 0 14px; font-size: 32px; line-height: 1.2; letter-spacing: -.02em; }
    article h2 { margin: 34px 0 10px; font-size: 22px; line-height: 1.3; }
    article h3 { margin: 26px 0 8px; font-size: 17.5px; }
    article h4, article h5, article h6 { margin: 22px 0 6px; font-size: 15.5px; }
    article p, article ul, article ol, article dl { margin: 0 0 14px; }
    article ul, article ol { padding-left: 26px; }
    article li { margin: 4px 0; }
    article li > ul, article li > ol { margin: 4px 0; }
    article li.task { list-style: none; margin-left: -22px; }
    article li.task input { margin: 0 8px 0 0; vertical-align: -1px; }
    article blockquote { margin: 18px 0; padding: 14px 18px; border-radius: 10px; background: var(--p2); }
    article blockquote > :last-child, article td > :last-child { margin-bottom: 0; }
    article blockquote.alert { background: var(--sel); }
    article .alert > b:first-child { display: block; margin-bottom: 4px; }
    article code, article kbd, article samp { font: .88em ui-monospace, "SF Mono", Menlo, Consolas, monospace; background: var(--p2); padding: 2px 5px; border-radius: 5px; }
    article kbd { border: 1px solid var(--line); }
    article .code { margin: 0 0 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--p2); }
    article .code div { display: flex; justify-content: space-between; align-items: center; padding: 5px 6px 0 14px; min-height: 32px; color: var(--m); font-size: 12px; user-select: none; }
    article pre { margin: 0; padding: 4px 14px 14px; overflow-x: auto; font-size: 13px; line-height: 1.55; tab-size: 4; }
    article pre code { font-size: 13px; background: none; padding: 0; }
    article .wide { overflow-x: auto; margin: 4px 0 18px; }
    article table { border-collapse: separate; border-spacing: 0; font-size: 14px; border: 1px solid var(--line); border-radius: 10px; }
    article th { background: var(--p2); text-align: left; }
    article th, article td { padding: 9px 14px; border-bottom: 1px solid var(--line); vertical-align: top; }
    article tr:last-child td { border-bottom: 0; }
    article img { max-width: 100%; height: auto; vertical-align: middle; }
    article hr { border: 0; border-top: 1px solid var(--line); margin: 30px 0; }
    article details { margin: 0 0 14px; }
    @media (max-width: 820px) { aside, nav { display: none; } article { padding: 28px 20px 60px; } }
    @media print {
      :host([data-kind="json"]) { display: none; }
      .v { position: static; display: block; } header, nav, .bar { display: none; }
      .main, .pane { display: block; overflow: visible; } article { max-width: none; padding: 0; }
    }`;

  // ----- small things ------------------------------------------------------

  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue;
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (key === "style") for (const [k, v] of Object.entries(value)) node.style.setProperty(k, v);
      else node.setAttribute(key, value === true ? "" : value);
    }
    node.append(...children.filter((c) => c != null));
    return node;
  };
  const sheet = (text) => {
    const s = new CSSStyleSheet();
    s.replaceSync(text);
    return s;
  };
  const svg = (path) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    node.setAttribute("viewBox", "0 0 24 24");
    node.setAttribute("aria-hidden", "true");
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", path);
    node.append(p);
    return node;
  };
  /** Pages in a sandbox (GitHub's raw files) get no timers, but animations end. */
  const later = (timer, ms, run) => {
    timer?.cancel();
    const next = host.animate([], { duration: ms });
    next.onfinish = run;
    return next;
  };
  const count = (n, one, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
  const copy = async (button, text) => {
    // The page may not be allowed the clipboard (http, or a sandbox).
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = el("textarea", { style: { position: "fixed", opacity: "0" } });
      area.value = text;
      root.append(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    const label = (button.dataset.label ||= button.textContent);
    button.textContent = "Copied";
    button.timer = later(button.timer, 1400, () => (button.textContent = label));
  };
  const lineStarts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  // The end of the last line isn't a line of its own.
  if (lineStarts.length > 1 && lineStarts.at(-1) === source.length) lineStarts.pop();
  const lineOf = (offset) => {
    let [low, high] = [0, lineStarts.length - 1];
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const lineText = (i) => source.slice(lineStarts[i], i + 1 < lineStarts.length ? lineStarts[i + 1] - 1 : source.length).replace(/[\r\n]+$/, "");
  const pattern = (query) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const findAll = (text, query) => {
    const out = [];
    for (const m of text.matchAll(pattern(query))) out.push([m.index, m.index + m[0].length]);
    return out;
  };
  const rangeOf = (node, from, to) => {
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    return range;
  };
  const paint = (hits, current) => {
    CSS.highlights.set("circle-hit", new Highlight(...hits.slice(0, PAINTED)));
    const top = new Highlight(...(current ? [current].flat() : []));
    top.priority = 1;
    CSS.highlights.set("circle-cur", top);
  };
  /** Draws only the rows in view of a long list. */
  const longList = (pane, space, height, draw, after) => {
    let rows = 0;
    const list = {
      show(n = rows) {
        rows = n;
        space.style.height = `${rows * height}px`;
        const first = Math.max(0, Math.floor(pane.scrollTop / height) - 12);
        const last = Math.min(rows, Math.ceil((pane.scrollTop + pane.clientHeight) / height) + 12);
        const nodes = [];
        for (let i = first; i < last; i++) {
          const node = draw(i);
          node.style.top = `${i * height}px`;
          nodes.push(node);
        }
        space.replaceChildren(...nodes);
        after?.();
      },
      reveal(i) {
        const top = i * height;
        if (top < pane.scrollTop || top + height > pane.scrollTop + pane.clientHeight) pane.scrollTop = top - pane.clientHeight / 3;
      },
    };
    pane.addEventListener("scroll", () => list.show(), { passive: true });
    new ResizeObserver(() => list.show()).observe(pane);
    return list;
  };

  // ----- the file as it is ---------------------------------------------------

  const makeRaw = () => {
    const pane = el("div", { class: "pane", tabindex: "0", "aria-label": "Raw file" });
    const longest = lineStarts.reduce((most, start, i) => Math.max(most, (lineStarts[i + 1] ?? source.length) - start), 0);
    const far = lineStarts.length > MANY || source.length > BIG;
    // One endless line can't be drawn in part; the browser breaks it up best.
    const whole = far && longest > 20_000;
    const box = el("div", { class: `raw mono${whole ? " whole" : far ? " far" : " wrap"}`, style: { "--gutter": `${Math.max(52, String(lineStarts.length).length * 8 + 28)}px` } });
    pane.append(box);
    const line = (i) => el("div", { class: "l", "data-n": i + 1 }, el("span", {}, lineText(i) || " "));
    let [hits, current, list] = [[], -1, null];
    const mark = () => {
      if (whole) return paint(hits.slice(0, PAINTED).map(([a, b]) => rangeOf(box.firstChild, a, b)), hits[current] && rangeOf(box.firstChild, ...hits[current]));
      const lines = new Map();
      for (const node of far ? box.children : box.querySelectorAll(".l")) lines.set(Number(node.dataset.n) - 1, node.firstChild.firstChild);
      const ranges = [];
      let top = null;
      const [from, to] = far ? [lineStarts[Math.min(...lines.keys())] ?? 0, lineStarts[Math.max(...lines.keys()) + 1] ?? source.length] : [0, source.length];
      hits.forEach(([a, b], i) => {
        if (a < from || a >= to || (ranges.length >= PAINTED && i !== current)) return;
        const n = lineOf(a);
        const node = lines.get(n);
        const end = Math.min(b - lineStarts[n], node?.length ?? 0);
        if (!node || a - lineStarts[n] >= end) return;
        const range = rangeOf(node, a - lineStarts[n], end);
        ranges.push(range);
        if (i === current) top = range;
      });
      paint(ranges, top);
    };
    if (whole) box.textContent = source;
    else if (far) {
      box.style.width = `max(100%, ${longest * 7.6 + 90}px)`;
      list = longList(pane, box, LINE, line, () => active === raw && mark());
    } else {
      // In parts, so that those out of view cost nothing.
      for (let i = 0; i < lineStarts.length; i += 200) {
        const part = el("div", { class: "part", style: { "contain-intrinsic-height": `auto ${200 * LINE}px` } });
        for (let k = i; k < Math.min(i + 200, lineStarts.length); k++) part.append(line(k));
        box.append(part);
      }
    }
    return {
      panes: [pane],
      box,
      canWrap: !far,
      shown: () => list?.show(lineStarts.length),
      search(query) {
        hits = query ? findAll(source, query) : [];
        return hits.length;
      },
      go(i) {
        current = i;
        if (list && hits[i]) list.reveal(lineOf(hits[i][0]));
        if (list) list.show();
        else mark();
        if (hits[i] && !list) scrollTo(pane, whole ? rangeOf(box.firstChild, ...hits[i]) : box.querySelector(`[data-n="${lineOf(hits[i][0]) + 1}"]`));
      },
      line: (n) => box.querySelector(`[data-n="${n + 1}"]`),
    };
  };
  const scrollTo = (pane, target) => {
    const [a, b] = [target.getBoundingClientRect(), pane.getBoundingClientRect()];
    if (a.top < b.top + 8 || a.bottom > b.bottom - 8) pane.scrollTop += a.top - b.top - pane.clientHeight / 3;
  };

  // ----- JSON ------------------------------------------------------------------

  /** Keeps what JSON.parse loses: long numbers, the order of keys, and keys
      that are there twice. */
  const parseJson = (text) => {
    let at = 0;
    const fail = (what) => {
      const n = lineOf(Math.min(at, text.length));
      throw new Error(`${what} on line ${n + 1}, column ${at - lineStarts[n] + 1}`);
    };
    const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    const space = () => {
      for (;;) {
        const c = text.charCodeAt(at);
        if (c === 32 || c === 10 || c === 13 || c === 9) at++;
        else return;
      }
    };
    const string = () => {
      const start = at;
      let end = at;
      for (;;) {
        end = text.indexOf('"', end + 1);
        if (end < 0) fail("Unfinished text");
        let slashes = 0;
        while (text.charCodeAt(end - 1 - slashes) === 92) slashes++;
        if (slashes % 2 === 0) break;
      }
      const piece = text.slice(start, end + 1);
      try {
        // eslint-disable-next-line no-control-regex
        const value = /[\\\u0000-\u001f]/.test(piece) ? JSON.parse(piece) : piece.slice(1, -1);
        at = end + 1;
        return value;
      } catch {
        return fail("Text with a character that isn't allowed");
      }
    };
    const value = (up, key, index) => {
      space();
      const node = { up, key, index, type: "", v: null, kids: null, open: false };
      const c = text[at];
      if (c === "{" || c === "[") {
        const [close, list] = c === "{" ? ["}", false] : ["]", true];
        node.type = list ? "a" : "o";
        node.kids = [];
        at++;
        space();
        if (text[at] === close) at++;
        else
          for (;;) {
            let name = null;
            if (!list) {
              space();
              if (text[at] !== '"') fail("Expected a name in quotes");
              name = string();
              space();
              if (text[at] !== ":") fail("Expected “:”");
              at++;
            }
            node.kids.push(value(node, name, node.kids.length));
            space();
            if (text[at] === ",") at++;
            else if (text[at] === close) {
              at++;
              break;
            } else fail(at >= text.length ? "The file ends too early," : `Expected “,” or “${close}”`);
          }
      } else if (c === '"') {
        node.type = "s";
        node.v = string();
      } else if (text.startsWith("true", at) || text.startsWith("false", at)) {
        node.type = "b";
        node.v = text[at] === "t" ? "true" : "false";
        at += node.v.length;
      } else if (text.startsWith("null", at)) {
        node.type = "z";
        node.v = "null";
        at += 4;
      } else {
        NUMBER.lastIndex = at;
        const m = NUMBER.exec(text);
        if (!m) fail(at >= text.length ? "The file ends too early," : `Unexpected “${String.fromCodePoint(text.codePointAt(at))}”`);
        node.type = "n";
        node.v = m[0];
        at = NUMBER.lastIndex;
      }
      return node;
    };
    if (text.charCodeAt(0) === 0xfeff) at = 1;
    const top = value(null, null, 0);
    space();
    if (at < text.length) fail("Something follows the end of the data");
    return top;
  };

  const name = decodeName();
  function decodeName() {
    const last = location.pathname.split("/").filter(Boolean).pop() || location.host;
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  }
  const label = (node) => (!node.up ? name : node.up.type === "a" ? `[${node.index}]` : node.key);
  const pathOf = (node) => {
    let path = "";
    for (let n = node; n.up; n = n.up) path = (n.up.type === "a" ? `[${n.index}]` : /^[A-Za-z_$][\w$]*$/.test(n.key) ? `.${n.key}` : `[${JSON.stringify(n.key)}]`) + path;
    return path.replace(/^\./, "");
  };
  const sizeOf = (node) => (node.type === "a" ? count(node.kids.length, "item") : count(node.kids.length, "key"));
  const plain = (node, pad = "") => {
    if (!node.kids) return node.type === "s" ? JSON.stringify(node.v) : node.v;
    const [a, b] = node.type === "a" ? "[]" : "{}";
    if (!node.kids.length) return a + b;
    const inner = `${pad}  `;
    return `${a}\n${node.kids.map((k) => inner + (node.type === "o" ? `${JSON.stringify(k.key)}: ` : "") + plain(k, inner)).join(",\n")}\n${pad}${b}`;
  };
  const isTable = (node) => node.type === "a" && node.kids.length > 0 && node.kids.every((k) => k.type === "o");
  const colorOf = (node) => (node.type === "s" && /^(#[0-9a-f]{3,8}|(rgb|hsl)a?\([^()]{3,40}\))$/i.test(node.v) && CSS.supports("color", node.v) ? node.v : null);
  const linkOf = (node) => (node.type === "s" && /^https?:\/\/\S+$/i.test(node.v) && URL.canParse(node.v) ? node.v : null);
  const dateOf = (node) => {
    if (node.type !== "s" || !/^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?$/.test(node.v)) return null;
    const timed = node.v.length > 10;
    const date = new Date(node.v);
    if (Number.isNaN(date.getTime())) return null;
    const day = { weekday: "long", day: "numeric", month: "long", year: "numeric" };
    // A day alone is the same day everywhere.
    return [timed ? "Date and time" : "Date", date.toLocaleString("en-GB", timed ? { ...day, hour: "2-digit", minute: "2-digit", timeZoneName: "short" } : { ...day, timeZone: "UTC" })];
  };

  const makeTree = (top) => {
    const pane = el("div", { class: "pane mono", role: "tree", tabindex: "0", "aria-label": name, style: { padding: "8px 0" } });
    const space = el("div", { class: "space" });
    const side = el("aside", { "aria-label": "Selected value" });
    pane.append(space);
    let [rows, chosen, hits, current] = [[], top, [], -1];
    top.open = true;
    // Opens what fits, one level after another.
    let room = 40 - (top.kids?.length || 0);
    for (let level = top.kids || []; level.length && room > 0; ) {
      const below = [];
      for (const node of level)
        if (node.kids?.length && node.kids.length <= room && (node.up.type === "o" || node.index === 0)) {
          node.open = true;
          room -= node.kids.length;
          below.push(...node.kids);
        }
      level = below;
    }
    const layOut = () => {
      rows = [];
      const stack = [[top, 0]];
      while (stack.length) {
        const [node, depth] = stack.pop();
        rows.push([node, depth]);
        if (node.open && node.kids) for (let i = node.kids.length - 1; i >= 0; i--) stack.push([node.kids[i], depth + 1]);
      }
      list.show(rows.length);
    };
    const hint = (node) => {
      const first = node.type === "o" && node.kids.find((k) => /^(name|title|label|id|key)$/i.test(k.key) && !k.kids);
      return first ? `  ${first.v.slice(0, 80)}` : "";
    };
    const draw = (i) => {
      const [node, depth] = rows[i];
      const color = colorOf(node);
      const text = node.kids ? (node.type === "a" ? `[ ${sizeOf(node)} ]` : `{ ${sizeOf(node)} }`) + (node.open ? "" : hint(node)) : node.v;
      const row = el(
        "div",
        { class: "row", role: "treeitem", id: `r${i}`, "aria-level": depth + 1, "aria-selected": String(node === chosen), "aria-expanded": node.kids ? String(node.open) : null, style: { "padding-left": `${6 + Math.min(depth, 40) * 20}px` } },
        el("span", { class: "arrow", "aria-hidden": "true" }, node.kids?.length ? (node.open ? "▼" : "▶") : ""),
        el("span", { class: node.up?.type === "a" ? "k i" : "k" }, node.up?.type === "a" ? String(node.index) : label(node)),
        color ? el("span", { class: "swatch", "aria-hidden": "true", style: { background: color } }) : null,
        // Longer ones are cut off by the window anyway; the side shows them.
        el("span", { class: `x ${node.type}` }, text.slice(0, 600).replace(/\s+/g, " ")),
      );
      row.node = node;
      return row;
    };
    const mark = () => {
      if (active !== tree) return;
      const ranges = [];
      let top = null;
      if (query)
        for (const row of space.children) {
          for (const part of row.querySelectorAll(row.node.kids ? ".k:not(.i)" : ".k:not(.i), .x")) {
            if (!row.node.up || !part.firstChild) continue;
            const found = findAll(part.textContent, query).map(([a, b]) => rangeOf(part.firstChild, a, b));
            ranges.push(...found);
            if (row.node === hits[current]) top = [...(top || []), ...found];
          }
        }
      paint(ranges, top);
      const i = rows.findIndex(([node]) => node === chosen);
      if (i >= 0) pane.setAttribute("aria-activedescendant", `r${i}`);
    };
    const list = longList(pane, space, ROW, draw, mark);
    const choose = (node, reveal) => {
      chosen = node;
      for (let n = node.up; n; n = n.up) n.open = true;
      layOut();
      if (reveal) {
        list.reveal(rows.findIndex(([n]) => n === node));
        list.show();
      }
      describe();
      crumbs(node, (n) => choose(n, true), [
        ["Expand all", () => openAll(true)],
        ["Collapse all", () => openAll(false)],
      ]);
    };
    const openAll = (open) => {
      const stack = [top];
      while (stack.length) {
        const node = stack.pop();
        if (!node.kids) continue;
        node.open = open || node === top;
        stack.push(...node.kids);
      }
      choose(open ? chosen : top, true);
    };
    const describe = () => {
      const node = chosen;
      const [color, link, date] = [colorOf(node), linkOf(node), dateOf(node)];
      const what = date?.[0] || (color ? "Color" : link ? "Link" : { o: "Object", a: "List", s: "Text", n: "Number", b: "Yes or no", z: "Nothing (null)" }[node.type]);
      const names = node.type === "o" ? node.kids.slice(0, 40).map((k) => k.key).join(", ") : "";
      const text = node.kids ? sizeOf(node) + (names ? `: ${names}` : "") : (date?.[1] ?? node.v);
      side.replaceChildren(
        ...[
          el("div", {}, el("small", {}, what), el("h2", { class: "mono" }, pathOf(node) || name)),
          color ? el("div", { class: "swatch", style: { background: color } }) : null,
          el("p", {}, text.length > 20_000 ? `${text.slice(0, 20_000)}…` : text || "(empty)"),
          date ? el("small", { class: "mono" }, node.v) : null,
          link ? el("a", { href: link, rel: "noreferrer" }, "Open link") : null,
          isTable(node) ? el("button", { class: "btn main", onclick: () => showTable(node) }, "View as table") : null,
          el(
            "div",
            { class: "acts" },
            node.up ? el("button", { class: "btn", onclick: (e) => copy(e.currentTarget, pathOf(node)) }, "Copy path") : null,
            el("button", { class: "btn", onclick: (e) => copy(e.currentTarget, node.kids ? plain(node) : node.v) }, "Copy value"),
          ),
        ].filter(Boolean),
      );
    };
    space.addEventListener("click", (event) => {
      const node = event.target.closest(".row")?.node;
      if (!node) return;
      if (node.kids && node.up) node.open = !node.open;
      choose(node);
    });
    pane.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const i = rows.findIndex(([n]) => n === chosen);
      const page = Math.max(1, Math.floor(pane.clientHeight / ROW) - 2);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1, PageDown: i + page, PageUp: i - page }[event.key];
      if (to != null) choose(rows[Math.max(0, Math.min(rows.length - 1, to))][0], true);
      else if (event.key === "ArrowRight" && chosen.kids?.length) {
        if (chosen.open) choose(chosen.kids[0], true);
        else (chosen.open = true), choose(chosen, true);
      } else if (event.key === "ArrowLeft") {
        if (chosen.open && chosen.kids?.length && chosen.up) (chosen.open = false), choose(chosen, true);
        else if (chosen.up) choose(chosen.up, true);
      } else if ((event.key === "Enter" || event.key === " ") && chosen.kids && chosen.up) (chosen.open = !chosen.open), choose(chosen, true);
      else return;
      event.preventDefault();
    });
    return {
      panes: [pane, side],
      shown: () => choose(chosen),
      choose,
      get chosen() {
        return chosen;
      },
      search(text) {
        hits = [];
        current = -1;
        if (text) {
          const re = new RegExp(pattern(text).source, "iu");
          const stack = [top];
          while (stack.length) {
            const node = stack.pop();
            if ((node.key != null && re.test(node.key)) || (!node.kids && re.test(node.v))) hits.push(node);
            if (node.kids) for (let i = node.kids.length - 1; i >= 0; i--) stack.push(node.kids[i]);
          }
        }
        return hits.length;
      },
      go(i) {
        current = i;
        if (hits[i]) choose(hits[i], true);
        else list.show();
      },
    };
  };

  const makeTable = () => {
    const HIGH = 34;
    const pane = el("div", { class: "pane", tabindex: "0", "aria-label": "Table" });
    let [of, columns, items, sorted, down, re] = [null, [], [], null, false, null];
    const table = el("table", { class: "data" });
    const none = el("p", { class: "none", hidden: true }, "Nothing here matches your search.");
    pane.append(table, none);
    const cell = (item, key) => item.kids.find((k) => k.key === key);
    const show = (node) => (!node ? "" : node.kids ? (node.type === "a" && node.kids.every((k) => !k.kids) ? node.kids.map((k) => k.v).join(", ") : sizeOf(node)) : node.v);
    const pick = () => {
      items = of.kids.filter((item) => !re || columns.some((c) => re.test(show(cell(item, c.key)))));
      if (sorted == null) return;
      const value = (item) => {
        const node = cell(item, sorted);
        return !node || node.type === "z" ? null : node.type === "n" ? Number(node.v) : show(node);
      };
      const order = new Intl.Collator(undefined, { numeric: true }).compare;
      items = items
        .map((item) => [value(item), item])
        .sort(([a], [b]) => {
          // Empty ones go last either way.
          if (a == null || b == null) return (a == null) - (b == null);
          const by = typeof a === "number" && typeof b === "number" ? a - b : order(String(a), String(b));
          return down ? -by : by;
        })
        .map(([, item]) => item);
    };
    const filler = (height) => el("tr", { class: "f", "aria-hidden": "true" }, el("td", { colspan: columns.length + 1, style: { height: `${height}px` } }));
    const draw = () => {
      if (!of) return;
      const first = Math.max(0, Math.floor(pane.scrollTop / HIGH) - 10);
      const last = Math.min(items.length, first + Math.ceil(pane.clientHeight / HIGH) + 24);
      const body = el("tbody");
      if (first) body.append(filler(first * HIGH));
      for (const item of items.slice(first, last)) {
        const row = el("tr", { class: "d" }, el("td", { class: "r z" }, String(item.index)));
        for (const c of columns) {
          const node = cell(item, c.key);
          row.append(el("td", { class: `${node?.type || "z"}${c.number ? " r" : ""}`, title: show(node).slice(0, 500) }, show(node).slice(0, 300).replace(/\s+/g, " ")));
        }
        row.addEventListener("dblclick", () => (view("Tree"), tree.choose(item, true)));
        body.append(row);
      }
      if (last < items.length) body.append(filler((items.length - last) * HIGH));
      table.tBodies[0]?.remove();
      table.append(body);
      none.hidden = items.length > 0;
      if (active !== grid) return;
      const ranges = [];
      if (query) for (const td of body.querySelectorAll(".d td:not(:first-child)")) if (td.firstChild) ranges.push(...findAll(td.textContent, query).map(([a, b]) => rangeOf(td.firstChild, a, b)));
      paint(ranges, null);
    };
    const head = () => {
      const cols = [el("col", { style: { width: "64px" } }), ...columns.map((c) => el("col", { style: { width: `${c.width}px` } }))];
      const names = columns.map((c) => {
        const on = sorted === c.key;
        const button = el("button", { title: `Sort by ${c.key}`, onclick: () => ([down, sorted] = [on && !down, on && down ? null : c.key], pick(), head(), draw()) }, `${c.key}${on ? (down ? " ↓" : " ↑") : ""}`);
        return el("th", { scope: "col", class: c.number ? "r" : null, "aria-sort": on ? (down ? "descending" : "ascending") : "none" }, button);
      });
      table.replaceChildren(el("colgroup", {}, ...cols), el("thead", {}, el("tr", {}, el("th", { scope: "col", "aria-label": "Position" }), ...names)));
      table.style.width = `${columns.reduce((sum, c) => sum + c.width, 64)}px`;
      table.style.minWidth = "100%";
    };
    pane.addEventListener("scroll", draw, { passive: true });
    new ResizeObserver(draw).observe(pane);
    const grid = {
      panes: [pane],
      open(node) {
        if (of !== node) {
          [of, sorted, down] = [node, null, false];
          const seen = new Map();
          for (const item of node.kids.slice(0, 2000)) for (const k of item.kids) seen.set(k.key, (seen.get(k.key) || 0) + 1);
          const sample = node.kids.slice(0, 200);
          columns = [...seen.keys()].slice(0, 60).map((key) => {
            const cells = sample.map((item) => cell(item, key)).filter(Boolean);
            const longest = Math.max(key.length + 2, ...cells.map((c) => show(c).length));
            return { key, width: Math.max(90, Math.min(340, longest * 7.6 + 30)), number: cells.length > 0 && cells.every((c) => c.type === "n" || c.type === "z") };
          });
          pane.scrollTop = 0;
        }
        pick();
        head();
      },
      shown() {
        crumbs(of, (n) => (view("Tree"), tree.choose(n, true)), []);
        draw();
      },
      search(text) {
        re = text ? new RegExp(pattern(text).source, "iu") : null;
        pick();
        pane.scrollTop = 0;
        return items.length;
      },
      go: draw,
      says: (n) => `${n.toLocaleString("en")} of ${of.kids.length.toLocaleString("en")}`,
    };
    return grid;
  };

  /** The list a table would show: the chosen one, or the nearest around or in it. */
  const tableFor = (node) => {
    for (let n = node; n; n = n.up) if (isTable(n)) return n;
    const queue = [node.kids ? node : top];
    for (let i = 0; i < queue.length && i < 5000; i++) {
      if (isTable(queue[i])) return queue[i];
      if (queue[i].kids) queue.push(...queue[i].kids.slice(0, 100));
    }
    return node === top ? null : tableFor(top);
  };
  const showTable = (node) => {
    table.open(node);
    view("Table");
  };

  // ----- Markdown ----------------------------------------------------------------

  const TAGS = new Set("a abbr b blockquote br caption center cite code col colgroup dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p picture pre q s samp small source span strike strong sub summary sup table tbody td tfoot th thead tr tt u ul var".split(" "));
  const GONE = new Set("script style template iframe frame object embed applet noscript svg math form select textarea button video audio link meta base title head".split(" "));
  const KEPT = ["title", "alt", "width", "height", "align", "start", "colspan", "rowspan", "open", "media"];
  const safeUrl = (value, forImage) => {
    let url;
    try {
      url = new URL(value, location.href);
    } catch {
      return null;
    }
    const known = ["http:", "https:", ...(forImage ? [] : ["mailto:", "tel:"]), ...(location.protocol === "file:" ? ["file:"] : [])];
    if (known.includes(url.protocol)) return url.href;
    return forImage && /^data:image\/(png|jpe?g|gif|webp|avif)[;,]/i.test(value) ? value : null;
  };
  /** A copy of `from` with only what's known to be harmless. */
  const clean = (from, into) => {
    let line = null;
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) into.append(node.data);
      else if (node.nodeType === Node.COMMENT_NODE) line = /^circle-line (\d+)$/.exec(node.data)?.[1] ?? line;
      else if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = node.localName;
        if (GONE.has(tag)) continue;
        if (!TAGS.has(tag)) {
          clean(node, into);
          continue;
        }
        if (tag === "input" && node.getAttribute("type") !== "checkbox") continue;
        const made = document.createElement(tag);
        for (const key of KEPT) if (node.hasAttribute(key)) made.setAttribute(key, node.getAttribute(key));
        if (line != null) made.dataset.line = line;
        line = null;
        // Kept apart, for #links; the page's own ids can't be confused with them.
        const anchor = node.id || (tag === "a" && node.getAttribute("name"));
        if (anchor) made.dataset.anchor = anchor.toLowerCase();
        if (tag === "a" && node.hasAttribute("href")) {
          const href = node.getAttribute("href");
          const url = href.startsWith("#") ? href : safeUrl(href);
          if (url) made.setAttribute("href", url);
          made.rel = "noreferrer";
        } else if (tag === "img") {
          const url = safeUrl(node.getAttribute("src") || "", true);
          made.loading = "lazy";
          made.referrerPolicy = "no-referrer";
          if (url && node.getAttribute("src")) made.src = url;
        } else if (tag === "source") {
          const set = (node.getAttribute("srcset") || "").split(",").map((part) => part.trim().split(/\s+/));
          const urls = set.map(([url, size]) => [safeUrl(url || "", true), size].filter(Boolean).join(" "));
          if (set[0][0] && set.every(([url]) => safeUrl(url, true))) made.srcset = urls.join(", ");
        } else if (tag === "input") {
          made.type = "checkbox";
          made.checked = node.hasAttribute("checked");
          made.disabled = true;
        } else if (tag === "code") {
          const language = /(?:^|\s)language-([\w+#.-]{1,30})/.exec(node.className)?.[1];
          if (language) made.dataset.language = language;
        }
        clean(node, made);
        into.append(made);
      }
    }
    return into;
  };

  const makePage = () => {
    // Details about the page at its top, as many tools write them.
    const front = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
    const article = el("article");
    let line = front ? front[0].split("\n").length - 1 : 0;
    let html = "";
    const tokens = marked.lexer(source.slice(front?.[0].length || 0), { gfm: true });
    for (const token of tokens) {
      const one = Object.assign([token], { links: tokens.links });
      html += `<!--circle-line ${line}-->${marked.parser(one, { gfm: true })}`;
      line += token.raw.split("\n").length - 1;
    }
    clean(new DOMParser().parseFromString(html, "text/html").body, article);
    if (front) {
      const pre = el("pre", { "data-line": "0" }, el("code", {}, front[1]));
      article.prepend(pre);
    }

    for (const pre of article.querySelectorAll("pre")) {
      const code = pre.querySelector("code");
      const box = el("div", { class: "code", "data-line": pre.dataset.line });
      delete pre.dataset.line;
      pre.replaceWith(box);
      box.append(el("div", {}, el("span", {}, code?.dataset.language || ""), el("button", { class: "link", onclick: (e) => copy(e.currentTarget, pre.textContent.replace(/\n$/, "")) }, "Copy")), pre);
    }
    for (const table of article.querySelectorAll("table")) {
      const box = el("div", { class: "wide", "data-line": table.dataset.line });
      table.replaceWith(box);
      box.append(table);
    }
    for (const box of article.querySelectorAll("li input")) {
      const item = box.closest("li");
      if (item.textContent.trim() && (box.parentElement === item || box.parentElement === item.firstElementChild)) item.classList.add("task");
    }
    for (const quote of article.querySelectorAll("blockquote")) {
      const first = quote.querySelector("p")?.firstChild;
      const m = first?.nodeType === Node.TEXT_NODE && /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/.exec(first.data);
      if (!m) continue;
      first.data = first.data.slice(m[0].length);
      quote.classList.add("alert");
      quote.prepend(el("b", {}, m[1][0] + m[1].slice(1).toLowerCase()));
    }

    const heads = [...article.querySelectorAll("h1, h2, h3, h4")].filter((h) => h.textContent.trim());
    const used = new Map();
    for (const h of article.querySelectorAll("h1, h2, h3, h4, h5, h6")) {
      const slug = h.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
      const n = used.get(slug) || 0;
      used.set(slug, n + 1);
      h.dataset.slug = n ? `${slug}-${n}` : slug;
    }
    const pane = el("div", { class: "pane", tabindex: "0", "aria-label": "Page" }, article);
    const least = Math.min(...heads.map((h) => Number(h.localName[1])));
    const nav = el(
      "nav",
      { "aria-label": "On this page", hidden: heads.length < 2 },
      ...heads.map((h) => el("button", { style: { "padding-left": `${10 + (Number(h.localName[1]) - least) * 14}px` }, onclick: () => goTo(h) }, h.textContent)),
    );
    const goTo = (target) => {
      const top = pane.scrollTop + target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16;
      pane.scrollTo({ top, behavior: calm.matches ? "auto" : "smooth" });
    };
    const anchor = (hash) => {
      let id = hash.replace(/^#/, "");
      try {
        id = decodeURIComponent(id);
      } catch {}
      id = id.toLowerCase();
      return id && [...article.querySelectorAll("[data-slug], [data-anchor]")].find((n) => n.dataset.slug === id || n.dataset.anchor === id || n.dataset.anchor === `user-content-${id}`);
    };
    article.addEventListener("click", (event) => {
      const hash = event.target.closest("a")?.getAttribute("href");
      if (!hash?.startsWith("#") || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      const target = anchor(hash);
      if (target) goTo(target);
      else if (hash === "#" || hash === "#top") goTo(article);
    });
    const spy = () => {
      const top = pane.getBoundingClientRect().top + 48;
      let at = 0;
      heads.forEach((h, i) => h.getBoundingClientRect().top <= top && (at = i));
      if (pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2 && heads.at(-1)?.getBoundingClientRect().top < pane.getBoundingClientRect().bottom) at = heads.length - 1;
      [...nav.children].forEach((b, i) => {
        if (i === at && b.getAttribute("aria-current") !== "true") b.scrollIntoView({ block: "nearest" });
        b.setAttribute("aria-current", String(i === at));
      });
    };
    pane.addEventListener("scroll", spy, { passive: true });

    // Text runs over several elements; a match may too.
    let [hits, current] = [[], -1];
    const lookFor = (query) => {
      const parts = [];
      let text = "";
      const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
      let block = null;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest(".code > div")) continue;
        const own = node.parentElement.closest("p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, div, summary, dt, dd");
        if (own !== block) text += "\u0000";
        block = own;
        parts.push([text.length, node]);
        text += node.data;
      }
      const at = (offset) => {
        let [low, high] = [0, parts.length - 1];
        while (low < high) {
          const mid = (low + high + 1) >> 1;
          if (parts[mid][0] <= offset) low = mid;
          else high = mid - 1;
        }
        return [parts[low][1], offset - parts[low][0]];
      };
      return findAll(text, query).map(([a, b]) => {
        const range = document.createRange();
        range.setStart(...at(a));
        const [node, last] = at(b - 1);
        range.setEnd(node, last + 1);
        return range;
      });
    };
    return {
      nav,
      pane,
      article,
      anchor,
      goTo,
      panes: [nav, pane],
      shown: spy,
      search(query) {
        hits = query ? lookFor(query) : [];
        return hits.length;
      },
      go(i) {
        current = i;
        paint(hits, hits[current]);
        if (!hits[i]) return;
        const closed = hits[i].startContainer.parentElement.closest("details:not([open])");
        if (closed) closed.open = true;
        scrollTo(pane, hits[i]);
      },
    };
  };
  /** The file and the page side by side, scrolling together. */
  const makeSplit = (page) => {
    let lead = null;
    const [left, right] = [raw.panes[0], page.pane];
    const marks = [...page.article.querySelectorAll("[data-line]")].filter((n) => n.parentElement === page.article);
    const follow = (from) => {
      if (active !== split || lead !== from || !marks.length) return;
      const [a, b] = [left.getBoundingClientRect().top, right.getBoundingClientRect().top];
      const points = marks.map((m) => [raw.line(Number(m.dataset.line)), m]).filter(([l]) => l).map(([l, m]) => [l.getBoundingClientRect().top - a + left.scrollTop, m.getBoundingClientRect().top - b + right.scrollTop]);
      points.push([left.scrollHeight, right.scrollHeight]);
      const [x, y, to] = from === left ? [0, 1, right] : [1, 0, left];
      const i = Math.max(1, points.findIndex((p) => p[x] > from.scrollTop));
      const [p, q] = [points[i - 1] || [0, 0], points[i] || points.at(-1)];
      const share = q[x] > p[x] ? Math.max(0, Math.min(1, (from.scrollTop - p[x]) / (q[x] - p[x]))) : 0;
      to.scrollTop = p[y] + (q[y] - p[y]) * share;
    };
    for (const pane of [left, right]) {
      for (const kind of ["pointerenter", "wheel", "keydown", "focusin"]) pane.addEventListener(kind, () => (lead = pane), { passive: true });
      pane.addEventListener("scroll", () => follow(pane), { passive: true });
    }
    return {
      panes: [page.nav, left, right],
      shown: page.shown,
      search: page.search,
      go(i) {
        lead = right;
        page.go(i);
      },
    };
  };

  // ----- together --------------------------------------------------------------

  const host = el("div", { "data-kind": kind });
  const root = host.attachShadow({ mode: "closed" });
  root.adoptedStyleSheets = [sheet(CSS_TEXT)];
  const input = el("input", { type: "text", placeholder: kind === "json" ? "Search keys and values" : "Search this page", "aria-label": "Search", spellcheck: "false", autocomplete: "off" });
  const total = el("output", { "aria-live": "polite" });
  const step = [
    el("button", { "aria-label": "Previous match", title: "Previous (⇧Enter)", onclick: () => move(-1) }, "↑"),
    el("button", { "aria-label": "Next match", title: "Next (Enter)", onclick: () => move(1) }, "↓"),
  ];
  const buttons = el("div", { class: "views", role: "group", "aria-label": "View as" });
  const bar = el("div", { class: "bar mono" });
  const note = el("div", { class: "bad", role: "status", hidden: true });
  const main = el("div", { class: "main" });
  const copyAll = el("button", { class: "btn", onclick: () => copy(copyAll, source) }, "Copy");
  const v = el("div", { class: "v" });
  v.append(el("header", {}, el("h1", { title: name }, name), el("div", { class: "search" }, svg("M20 20l-4-4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0z"), input, total, ...step), el("div", { class: "end" }, buttons, copyAll)), note, bar, main);
  root.append(v);

  let [query, matches, at, active] = ["", 0, 0, null];
  let [raw, tree, table, page, split, top] = [null, null, null, null, null, null];

  const crumbs = (node, go, tools) => {
    const chain = [];
    for (let n = node; n; n = n.up) chain.unshift(n);
    // The middle of a deep one is the least telling.
    const shown = chain.length > 8 ? [...chain.slice(0, 2), null, ...chain.slice(-5)] : chain;
    const parts = shown.flatMap((n, i) => [i ? el("span", { class: "sep", "aria-hidden": "true" }, "›") : null, n ? el("button", { class: "crumb", onclick: () => go(n) }, label(n) || '""') : el("span", { class: "sep" }, "…")]);
    bar.replaceChildren(...parts.filter(Boolean), el("div", { class: "tools" }, ...tools.map(([text, run]) => el("button", { class: "link", onclick: run }, text))));
    bar.hidden = false;
  };
  const wrapTool = () => {
    const wrap = el("button", { class: "link", onclick: () => ((wrap.textContent = raw.box.classList.toggle("wrap") ? "Don't wrap lines" : "Wrap lines"), raw.shown()) }, raw.box.classList.contains("wrap") ? "Don't wrap lines" : "Wrap lines");
    bar.replaceChildren(el("span", { class: "sep" }, `${count(lineStarts.length, "line")}, ${size(new Blob([source]).size)}`), el("div", { class: "tools" }, ...(raw.canWrap ? [wrap] : [])));
    bar.hidden = false;
  };
  const size = (bytes) => (bytes < 1000 ? count(bytes, "byte") : bytes < 1e6 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

  const say = () => {
    const on = query !== "";
    total.textContent = !on ? "" : active.says ? active.says(matches) : matches ? `${(at + 1).toLocaleString("en")} of ${matches.toLocaleString("en")}` : "None";
    for (const button of step) button.hidden = !on || !!active.says;
  };
  const search = () => {
    matches = active.search(query);
    at = 0;
    active.go(matches ? 0 : -1);
    say();
  };
  const move = (by) => {
    if (!matches) return;
    at = (at + by + matches) % matches;
    active.go(at);
    say();
  };
  let soon = null;
  input.addEventListener("input", () => {
    soon = later(soon, source.length > 3e5 ? 250 : 60, () => ((query = input.value), search()));
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (query !== input.value) {
        soon?.cancel();
        query = input.value;
        search();
      } else move(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      soon?.cancel();
      input.value = query = "";
      search();
      active.panes.find((p) => p.tabIndex === 0)?.focus();
    }
  });

  const parse = () => {
    if (top) return true;
    try {
      top = parseJson(source);
      tree = makeTree(top);
      table = makeTable();
      return true;
    } catch (error) {
      note.textContent = error instanceof RangeError ? "This file is nested too deeply to show as a tree." : `This isn't valid JSON. ${error.message}.`;
      note.hidden = false;
      return false;
    }
  };
  const views = {
    Tree: () => (parse() ? tree : null),
    Table: () => {
      if (!parse()) return null;
      const list = tableFor(tree.chosen);
      if (list) table.open(list);
      return list && table;
    },
    Preview: () => (page ||= makePage()),
    Split: () => (split ||= ((page ||= makePage()), makeSplit(page))),
    Raw: () => raw,
  };
  const view = (name) => {
    const next = name === "Table" && active === tree && tree && isTable(tree.chosen) ? (table.open(tree.chosen), table) : views[name]();
    if (!next) return false;
    active = next;
    main.replaceChildren(...active.panes);
    for (const button of buttons.children) button.setAttribute("aria-pressed", String(button.textContent === name));
    if (name === "Raw") wrapTool();
    else if (kind === "md") bar.hidden = true;
    active.shown?.();
    search();
    return true;
  };
  for (const name of kind === "json" ? ["Tree", "Table", "Raw"] : ["Preview", "Split", "Raw"]) buttons.append(el("button", { onclick: () => view(name) }, name));

  // The text underneath stays for whatever reads the page.
  const under = kind === "json" ? "@media screen { body { display: none !important; } }" : "body { display: none !important; }";
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet(`${under} html { overflow: hidden !important; } @media print { html { overflow: visible !important; } }`)];
  document.documentElement.append(host);

  raw = makeRaw();
  const [Nice] = kind === "json" ? ["Tree"] : ["Preview"];
  // A long file shows sooner as it is.
  if (source.length > BIG || !view(Nice)) view("Raw");
  if (kind === "json" && !note.hidden) for (const button of buttons.children) button.disabled = button.textContent !== "Raw";
  if (top && !tableFor(top)) buttons.children[1].disabled = true;
  active.panes.find((p) => p.tabIndex === 0)?.focus({ preventScroll: true });
  if (page) {
    const target = page.anchor(location.hash);
    if (target) page.pane.scrollTop += target.getBoundingClientRect().top - page.pane.getBoundingClientRect().top - 16;
    addEventListener("hashchange", () => {
      const to = page.anchor(location.hash);
      if (to) page.goTo(to);
    });
  }

  window.__circleViewer = {
    /** ⌘F. */
    find() {
      input.focus();
      input.select();
      return true;
    },
  };
  return true;
}
