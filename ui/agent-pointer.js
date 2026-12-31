// Shows what an AI agent is doing on a page, for whoever is looking:
//
// - A card at the bottom says what it does now, what it did last and for how
//   long it has been at it. It stays where it is.
// - A pointer goes to what the agent clicks or types in, which gets an outline.
//   Both are there only while the agent is at it: nothing on the page moves
//   that doesn't stand for something the agent does.
//
// Runs in an isolated world, in a closed shadow root that ignores the mouse.
// The shapes are in agent-figure.js, which Circle puts in front.
(() => {
  // Two requests can both find it missing.
  if (!document.documentElement || window.__circlePointer) return;
  const SIZE = 44;
  // The point of each shape, as a share of its size.
  const TIP = { fly: [0.22, 0.2], tap: [0.5, 0.05], type: [0.5, 0.5] };
  /** How long the pointer and the outline stay after the act. */
  const LINGER = 900;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const host = document.createElement("div");
  host.style.cssText = "all: initial; display: block; position: fixed; inset: 0; width: 100%; height: 100%; z-index: 2147483646; pointer-events: none; contain: strict;";
  host.setAttribute("aria-hidden", "true"); // the sidebar says it too
  host.popover = "manual";
  const root = host.attachShadow({ mode: "closed" });
  // Not a <style>, which the page's security policy may forbid.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    ${agentFigure.css}
    @media print { :host { display: none !important; } }
    .frame, .tip { position: absolute; left: 0; top: 0; opacity: 0; transition: opacity 0.2s; }
    .frame.on, .tip.on { opacity: 1; }
    .frame { box-sizing: border-box; border: 2px solid #3b7dff; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.7), 0 0 0 5px rgb(59 125 255 / 0.18); }
    .tip { width: ${SIZE}px; height: ${SIZE}px; will-change: transform; }
    .ring { position: absolute; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 50%; border: 2.5px solid #3b7dff; animation: ring 0.5s ease-out forwards; }
    @keyframes ring { from { transform: scale(0.2); } to { transform: scale(1.3); opacity: 0; } }
    .card {
      position: absolute; left: 50%; bottom: 20px; translate: -50% 0; box-sizing: border-box; max-width: min(460px, calc(100% - 32px)); padding: 9px 14px 9px 10px;
      border-radius: 14px; background: #232b3d; color: #fff; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.16), 0 6px 24px rgb(10 16 32 / 0.32);
      font: 500 13px/20px system-ui, sans-serif; transition: opacity 0.2s;
    }
    .card.high { top: 20px; bottom: auto; }
    /* The person's pointer is there: they see what's behind it. */
    .card.dim { opacity: 0.12; }
    .row { display: flex; align-items: center; gap: 8px; }
    .row[hidden] { display: none; }
    .row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .did { margin-bottom: 1px; font-size: 12px; line-height: 18px; color: rgb(255 255 255 / 0.62); }
    .icon { flex: none; width: 20px; height: 20px; }
    .did .icon { box-sizing: border-box; padding: 3px; }
    .card .figure { color: inherit; filter: none; }
    .card .figure .edge { display: none; }
    time { flex: none; margin-left: auto; padding-left: 10px; font-weight: 400; font-variant-numeric: tabular-nums; color: rgb(255 255 255 / 0.62); }
  `);
  root.adoptedStyleSheets = [sheet];
  root.append(
    agentFigure.build(`<div class="frame"></div><div class="tip"></div>
    <div class="card"><div class="row did" hidden><div class="icon">${agentFigure.svg("done")}</div><span></span></div>
    <div class="row now"><div class="icon"></div><span></span><time></time></div></div>`),
  );
  const [frame, tip, card, last, icon, now, clock] = [".frame", ".tip", ".card", ".did", ".now .icon", ".now span", "time"].map((s) => root.querySelector(s));

  let mood = { clip: "think", text: "" };
  let act = null; // what it's doing, until it's over
  let did = "";
  let since = performance.now();
  let timer = 0; // ends the act
  let parting = 0;
  let ticking = 0;

  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const fade = (el, frames, ms) => calm.matches || el.animate(frames, { duration: ms, easing: "ease-out" });

  // ----- the card ------------------------------------------------------------

  const tick = () => {
    const s = Math.max(0, Math.floor((performance.now() - since) / 1000));
    clock.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  const draw = () => {
    const { clip, text } = act || mood;
    if (icon.dataset.clip !== clip) {
      icon.dataset.clip = clip;
      icon.replaceChildren(agentFigure.build(agentFigure.svg(clip)));
    }
    now.textContent = text;
    // What it is doing isn't done yet.
    const before = act ? act.did : did;
    if (last.lastElementChild.textContent !== before) {
      last.lastElementChild.textContent = before;
      last.hidden = !before;
      if (before) fade(last, { opacity: [0, 1], translate: ["0 6px", "0 0"] }, 220);
    }
    tick();
  };

  const come = () => {
    clearTimeout(parting);
    parting = 0;
    const fresh = !host.isConnected;
    if (fresh) document.documentElement.append(host);
    try {
      // Over the page's dialogs, also ones that opened after it.
      const shown = host.matches(":popover-open");
      const covered = shown && [...document.querySelectorAll(":modal, :popover-open")].some((el) => el !== host);
      if (covered) host.hidePopover();
      if (covered || !shown) host.showPopover();
    } catch {}
    if (fresh) fade(card, { opacity: [0, 1], translate: ["-50% 8px", "-50% 0"] }, 200);
    ticking ||= setInterval(tick, 1000);
  };

  const exit = () => {
    release();
    clearInterval(ticking);
    ticking = 0;
    const gone = () => parting && host.remove();
    parting = setTimeout(gone, calm.matches ? 0 : 180);
    fade(card, { opacity: [1, 0] }, 200);
  };

  /** Goes to the other end of the page if it covers what matters now. */
  const clear = (box) => {
    const c = card.getBoundingClientRect();
    if (box.right < c.left - 12 || box.left > c.right + 12 || box.bottom < c.top - 12 || box.top > c.bottom + 12) return;
    card.classList.toggle("high");
    card.classList.remove("dim");
    fade(card, { opacity: [0, 1] }, 200);
  };

  addEventListener(
    "pointermove",
    (event) => {
      if (!event.isTrusted || !host.isConnected) return;
      const c = card.getBoundingClientRect();
      const [x, y] = [event.clientX, event.clientY];
      card.classList.toggle("dim", x > c.left - 24 && x < c.right + 24 && y > c.top - 24 && y < c.bottom + 24);
    },
    { capture: true, passive: true },
  );

  // On its way out, the page hears nothing more from Circle.
  addEventListener("beforeunload", () => {
    if (!host.isConnected || parting) return;
    mood = { clip: "load", text: "Waiting for the page" };
    draw();
  });

  // ----- the pointer and the outline -----------------------------------------

  let subject = null; // the element
  let point = null; // where the act happens, without an element
  let flight = null; // { from, start, ms }
  let at = null; // where the pointer's point is, while it shows
  let letting = 0;
  let drawing = 0;

  const boxOf = (el) => {
    const r = el?.isConnected ? el.getBoundingClientRect() : null;
    return r && r.width > 0 && r.height > 0 ? r : null;
  };

  const turnInto = (clip, again) => {
    if (tip.dataset.clip === clip && !again) return;
    tip.dataset.clip = clip;
    tip.replaceChildren(agentFigure.build(agentFigure.svg(clip)));
  };

  const ring = ([x, y]) => {
    const mark = document.createElement("div");
    mark.className = "ring";
    [mark.style.left, mark.style.top] = [`${x}px`, `${y}px`];
    root.prepend(mark);
    mark.addEventListener("animationend", () => mark.remove());
  };

  /** The outline stays on the element, and the pointer with it. */
  const step = (time) => {
    drawing = 0;
    if (!host.isConnected || !(subject || at)) return;
    const box = boxOf(subject);
    const fits = box && (box.width < innerWidth * 0.9 || box.height < innerHeight * 0.6);
    frame.classList.toggle("on", !!fits);
    if (fits) {
      frame.style.transform = `translate(${box.left - 4}px, ${box.top - 4}px)`;
      frame.style.width = `${box.width + 8}px`;
      frame.style.height = `${box.height + 8}px`;
    }
    if (at) {
      const to = box ? [box.left + box.width / 2, box.top + box.height / 2] : flight ? point : at;
      if (flight) {
        const t = clamp((time - flight.start) / flight.ms, 0, 1);
        const eased = 1 - (1 - t) ** 3;
        at = flight.from.map((from, i) => from + (to[i] - from) * eased);
        if (t === 1) {
          turnInto(flight.clip, true);
          if (flight.clip === "tap") setTimeout(() => at && ring(at), calm.matches ? 0 : 180);
          flight = null;
        }
      } else at = to;
      const [dx, dy] = TIP[tip.dataset.clip] || TIP.fly;
      tip.style.transform = `translate(${at[0] - dx * SIZE}px, ${at[1] - dy * SIZE}px)`;
    }
    follow();
  };
  const follow = () => {
    // A hidden tab has no frames to draw; it goes on when it shows again.
    drawing ||= requestAnimationFrame(step);
  };

  const release = () => {
    clearTimeout(letting);
    frame.classList.remove("on");
    tip.classList.remove("on");
    subject = point = flight = at = null;
  };

  /** Points to where an act happens, and says how long it takes to get there. */
  const pointTo = ({ clip, target, x, y }) => {
    clearTimeout(letting);
    let el = null;
    try {
      el = target === ":focus" ? document.activeElement : target && document.querySelector(target);
    } catch {}
    if (el === document.body || el === document.documentElement) el = null;
    if (!el && x == null) {
      release();
      return 0;
    }
    subject = el;
    if (el) frame.style.borderRadius = `${Math.max(6, (parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0) + 4)}px`;
    const box = boxOf(el);
    if (box && box.height < innerHeight / 2) clear(box);
    else if (x != null) clear({ left: x, right: x, top: y, bottom: y });
    let ms = 0;
    if (x == null) {
      tip.classList.remove("on");
      at = flight = null;
    } else {
      const c = card.getBoundingClientRect();
      const from = at || [c.left + c.width / 2, c.top];
      point = [x, y];
      ms = calm.matches ? 1 : clamp(Math.hypot(x - from[0], y - from[1]) * 0.6, 180, 340);
      flight = { from, start: performance.now(), ms, clip };
      at = from;
      turnInto("fly");
      tip.classList.add("on");
    }
    follow();
    return ms;
  };

  const over = () => {
    did = act.done || did;
    act = null;
    clearTimeout(timer);
    clearTimeout(letting);
    letting = setTimeout(release, LINGER);
    draw();
  };

  window.__circlePointer = {
    /**
     * `act`: { clip, text, done, target, x, y, ms } to begin something, for `ms` or
     * until told otherwise. `mood`: { clip, text } when there's no act.
     * `did`: what it did last. `elapsed`: how long it has been at work.
     */
    tell(next) {
      come();
      since = performance.now() - next.elapsed;
      ({ mood, did } = next);
      if (next.act) {
        clearTimeout(timer);
        act = { ...next.act, did };
        draw();
        const ms = pointTo(act);
        if (act.ms != null) timer = setTimeout(over, act.ms + ms);
      } else if (act && (act.ms == null || mood.clip !== "think")) over();
      else draw();
    },
    /** After showing `clip` and `text`, if any. */
    leave(clip, text) {
      if (!host.isConnected || parting) return;
      clearTimeout(timer);
      act = null;
      if (!clip || document.hidden) return exit();
      mood = { clip, text };
      did = "";
      release();
      draw();
      parting = setTimeout(exit, 1900);
    },
    /** Not in the agent's screenshots. */
    show(on) {
      host.style.visibility = on ? "" : "hidden";
    },
  };
})();
