// What is at a spot on the page: the element, its HTML, and the component and source
// file that render it (React, Vue, Svelte, Angular). Runs among the page's own scripts,
// since that is where frameworks keep those: as part of the dev helper (/tweak.js), and
// where Tweak's extension answers for the Mac app.
// window.__tweakInspect({rect, area}, toPage) takes a box on the screen and a function
// that turns a point on the screen into one on the page (with the page's scale).
(() => {
  const MAX_HTML = 4000;

  // ---- describing an element ----------------------------------------------------

  const cssEscape = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, "\\$&"));

  function selectorFor(el) {
    const parts = [];
    for (let cur = el; cur && cur.nodeType === 1 && parts.length < 5; cur = cur.parentElement) {
      if (cur.id) {
        parts.unshift(`#${cssEscape(cur.id)}`);
        break;
      }
      let part = cur.localName;
      const classes = [...cur.classList].filter((c) => !/^(css|sc|jsx|svelte)-|^_|[0-9a-f]{6,}/.test(c)).slice(0, 2);
      if (classes.length) part += classes.map((c) => `.${cssEscape(c)}`).join("");
      const parent = cur.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === cur.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (cur.localName === "body") break;
    }
    return parts.join(" > ");
  }

  const trimHTML = (el) => {
    const html = el.outerHTML || "";
    return html.length > MAX_HTML ? html.slice(0, MAX_HTML) + "\n…(trimmed)" : html;
  };

  // A stack frame URL from a dev server, as a project path.
  function fileFromURL(u) {
    if (!u) return null;
    if (u.startsWith("webpack-internal:///")) return u.replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, "").replace(/\?.*$/, "");
    try {
      const url = new URL(u);
      if (/node_modules|\/\.vite\/deps\/|\/_next\/static\/chunks\/(main|webpack|framework)/.test(url.pathname)) return null;
      return decodeURIComponent(url.pathname.replace(/^\/@fs/, ""));
    } catch {
      return null;
    }
  }

  function firstFrame(stack) {
    for (const line of String(stack || "").split("\n")) {
      const m = line.match(/\(?((?:https?|webpack-internal):\/\/[^\s)]+?):(\d+):(\d+)\)?\s*$/);
      if (!m) continue;
      const file = fileFromURL(m[1]);
      if (file && !/react(-dom)?[.-]|scheduler|jsx-runtime|jsx-dev-runtime/.test(file)) return { file, line: Number(m[2]), approx: true };
    }
    return null;
  }

  function react(el) {
    let node = el;
    let key;
    while (node && !(key = Object.keys(node).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")))) node = node.parentElement;
    if (!node) return null;
    const fiber = node[key];
    const nameOf = (t) => (t && (t.displayName || t.name || (t.render && (t.render.displayName || t.render.name)) || (t.type && nameOf(t.type)))) || null;
    const chain = [];
    for (let f = fiber; f && chain.length < 5; f = f.return) {
      if (typeof f.type === "function" || (f.type && typeof f.type === "object")) {
        const n = nameOf(f.type);
        if (n && !chain.includes(n)) chain.push(n);
      }
    }
    // Where the JSX for this element is written: _debugSource up to React 18, a stack in 19.
    let source = null;
    for (let f = fiber; f && !source; f = f.return) {
      if (f._debugSource) source = { file: f._debugSource.fileName, line: f._debugSource.lineNumber };
      else if (f._debugStack) source = firstFrame(f._debugStack.stack || f._debugStack);
    }
    return { framework: "React", component: chain[0] || null, chain, source };
  }

  function vue(el) {
    for (let node = el; node; node = node.parentElement) {
      const inst = node.__vueParentComponent;
      if (inst) {
        const chain = [];
        let file = null;
        for (let i = inst; i && chain.length < 5; i = i.parent) {
          const t = i.type || {};
          const n = t.name || t.__name || (t.__file && t.__file.split("/").pop().replace(/\.vue$/, ""));
          if (n) chain.push(n);
          if (!file && t.__file) file = t.__file;
        }
        return { framework: "Vue", component: chain[0] || null, chain, source: file ? { file } : null };
      }
      const v2 = node.__vue__;
      if (v2) {
        const o = v2.$options || {};
        return { framework: "Vue", component: o.name || null, chain: [o.name].filter(Boolean), source: o.__file ? { file: o.__file } : null };
      }
    }
    return null;
  }

  function svelte(el) {
    for (let node = el; node; node = node.parentElement) {
      const meta = node.__svelte_meta;
      if (meta && meta.loc) {
        const file = meta.loc.file;
        return { framework: "Svelte", component: file ? file.split("/").pop().replace(/\.svelte$/, "") : null, chain: [], source: { file, line: meta.loc.line } };
      }
    }
    return null;
  }

  function angular(el) {
    const ng = window.ng;
    if (!ng || !ng.getOwningComponent) return null;
    try {
      const c = ng.getComponent(el) || ng.getOwningComponent(el);
      if (!c) return null;
      return { framework: "Angular", component: c.constructor && c.constructor.name, chain: [], source: null };
    } catch {
      return null;
    }
  }

  function describe(el) {
    const info = react(el) || vue(el) || svelte(el) || angular(el) || { framework: null, component: null, chain: [], source: null };
    const r = el.getBoundingClientRect();
    return {
      selector: selectorFor(el),
      html: trimHTML(el),
      text: (el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 300),
      ...info,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
    };
  }

  // ---- finding what was pointed at ----------------------------------------------

  const overlap = (a, b) => {
    const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const inter = w * h;
    return inter / (a.width * a.height + b.width * b.height - inter || 1);
  };

  // macOS may report a box around a group rather than the innermost element: walk up
  // from the element at its middle to the one whose box matches best.
  function elementFor(rect) {
    const mid = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    let el = document.elementFromPoint(mid.x, mid.y);
    if (!el) return null;
    let best = el;
    let score = overlap(el.getBoundingClientRect(), rect);
    for (let cur = el.parentElement; cur && cur !== document.documentElement; cur = cur.parentElement) {
      const s = overlap(cur.getBoundingClientRect(), rect);
      if (s > score + 0.02) {
        best = cur;
        score = s;
      }
      if (cur.getBoundingClientRect().width > rect.width * 3) break;
    }
    return best;
  }

  window.__tweakInspect = (msg, toPage) => {
    if (document.visibilityState !== "visible") return { found: false, reason: "hidden" };
    const tl = toPage(msg.rect.x, msg.rect.y);
    const br = toPage(msg.rect.x + msg.rect.width, msg.rect.y + msg.rect.height);
    const rect = { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y };
    const mid = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    if (mid.x < 0 || mid.y < 0 || mid.x > innerWidth || mid.y > innerHeight) return { found: false, reason: "outside" };
    const el = elementFor(rect);
    if (!el) return { found: false, reason: "nothing" };
    const out = { found: true, url: location.href, ...describe(el) };
    if (msg.area) {
      // What lies mostly inside the box, outermost first.
      const items = [];
      for (const child of el.querySelectorAll("*")) {
        if (items.length >= 12) break;
        const r = child.getBoundingClientRect();
        if (r.width < 4 || r.height < 4) continue;
        const inside = overlap(r, rect) > 0 && r.left >= rect.x - 4 && r.top >= rect.y - 4 && r.right <= rect.x + rect.width + 4 && r.bottom <= rect.y + rect.height + 4;
        if (inside && !items.some((i) => i.el.contains(child))) items.push({ el: child, ...describe(child) });
      }
      out.items = items.map(({ el: _el, ...rest }) => ({ ...rest, html: rest.html.slice(0, 600) }));
    }
    return out;
  };
})();
