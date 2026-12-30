// Notices what the person does in a tab an AI agent is working in, so the
// agent can wait for them and hear about it. Runs in an isolated world, out
// of the page's sight. It tells Circle which field or button it was, never
// what was typed. The agent's own clicks and keys show up here as well:
// Circle knows when it made those and leaves them out.
(() => {
  if (window.__circleWatch) return;
  window.__circleWatch = true;
  const page = Math.random().toString(36).slice(2, 10);
  const ids = new WeakMap();
  let count = 0;
  const idOf = (el) => {
    if (!ids.has(el)) ids.set(el, `${page}-${++count}`);
    return ids.get(el);
  };
  const tell = (kind, el, label) => {
    try {
      circleWatch(JSON.stringify({ kind, id: el ? idOf(el) : "", label: label || "", at: Date.now() }));
    } catch {}
  };

  const CONTROL =
    'a[href],button,input,textarea,select,summary,label,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox],[onclick]';
  const isText = (el) =>
    el.isContentEditable ||
    el.matches("textarea,[role=textbox]") ||
    (el.matches("input") && !/^(button|submit|reset|checkbox|radio|file|image|color|range)$/.test(el.type));
  const clean = (text) => String(text || "").trim().replace(/\s+/g, " ").slice(0, 60);
  const labelOf = (el) => {
    const by = (el.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .map((id) => (id && document.getElementById(id)?.textContent) || "")
      .join(" ");
    const named = by.trim() || el.getAttribute("aria-label") || el.labels?.[0]?.textContent;
    // What a field holds is the person's; a button's value is its name.
    if (isText(el) || el.matches("select")) return clean(named || el.placeholder || el.title || el.name);
    return clean(named || el.innerText || (el.matches("input") && el.value) || el.title || el.querySelector("img[alt]")?.alt);
  };

  const last = new Map();
  /** At most one report of the same thing every `ms`. */
  const often = (key, ms) => {
    const now = Date.now();
    if (now - (last.get(key) || 0) < ms) return true;
    last.set(key, now);
    return false;
  };
  const target = (event) => {
    const el = event.composedPath()[0];
    return el instanceof Element ? el : el?.parentElement;
  };
  const on = (type, handler) =>
    window.addEventListener(type, (event) => event.isTrusted && handler(event), { capture: true, passive: true });

  on("pointerdown", (event) => {
    const control = target(event)?.closest(CONTROL);
    if (!control) return tell("look");
    tell(isText(control) ? "focus" : "click", control, labelOf(control));
  });
  on("input", (event) => {
    const el = target(event);
    // Checkboxes and the like were clicked.
    if (!el || !(isText(el) || el.matches("select"))) return;
    if (!often(`type ${idOf(el)}`, 400)) tell(el.matches("select") ? "choose" : "type", el, labelOf(el));
  });
  on("keydown", (event) => {
    if (event.key === "Enter") tell("enter");
    else if (!/^(Shift|Control|Alt|Meta|CapsLock|Fn)$/.test(event.key) && !often("keys", 400)) tell("look");
  });
  on("wheel", () => often("wheel", 400) || tell("look"));
  // A page within the page, such as a captcha or a card form: only that the
  // person went into it can be seen from here.
  on("blur", (event) => {
    if (event.target !== window) return;
    setTimeout(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLIFrameElement)) return;
      let host = "";
      try {
        host = new URL(el.src, location.href).host;
      } catch {}
      tell("frame", el, clean(el.title) || host);
    });
  });
})();
