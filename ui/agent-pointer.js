// The pointer that shows what an AI agent is doing on a page: it goes to what
// the agent clicks, types and reads, and turns into something else for each
// thing it does: an arrow on its way, a hand to click, an hourglass while you're
// busy on the page, a question mark when stuck.
//
// Runs in an isolated world, in a closed shadow root that ignores the mouse.
// What it looks like is in agent-figure.js, which Circle puts in front.
(() => {
  // Two requests can both find it missing.
  if (!document.documentElement || window.__circlePointer) return;
  const SIZE = 72;
  // Where the tip is in the figure, as a share of it.
  const TIP = { tap: [0.5, 0.05], type: [0.5, 0.11] };
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const host = document.createElement("div");
  host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; contain: strict;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    .bot { position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px; will-change: transform; }
    ${agentFigure.css}
    .ring { position: absolute; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 50%; border: 2.5px solid #3b7dff; animation: ring 0.5s ease-out forwards; }
    @keyframes ring { from { transform: scale(0.2); } to { transform: scale(1.3); opacity: 0; } }
  </style><div class="bot"></div>`;
  const bot = root.querySelector(".bot");

  const enter = () => {
    if (host.isConnected) return;
    document.documentElement.append(host);
  };
  const exit = () => {
    host.remove();
    leaving = false;
    x = -SIZE;
    flight = null;
  };

  // It comes in from the sidebar.
  let [x, y] = [-SIZE, innerHeight * 0.35];
  let flight = null;
  let mood = "think";
  let act = null; // { clip, until, flip, start }
  let flip = false;
  let next = performance.now() + 2500;
  let leaving = false;
  let farewell = false; // leaves after this act
  let frame = 0;

  /** Where it clicked. */
  const ring = (left, top) => {
    const mark = document.createElement("div");
    mark.className = "ring";
    [mark.style.left, mark.style.top] = [`${left}px`, `${top}px`];
    root.prepend(mark);
    mark.addEventListener("animationend", () => mark.remove());
  };

  const clamp = (value, low, high) => Math.max(low, Math.min(Math.max(low, high), value));
  const goTo = (tx, ty, ms) => {
    const far = Math.hypot(tx - x, ty - y);
    if (calm.matches) {
      [x, y] = [tx, ty];
      flight = null;
      return;
    }
    flight = { from: [x, y], to: [tx, ty], start: performance.now(), ms: ms || clamp(far * 0.9, 140, 380) };
  };
  const wander = () => {
    // Along the edges, where it covers the least.
    const side = Math.random();
    const [w, h] = [innerWidth - SIZE - 14, innerHeight - SIZE - 14];
    const [tx, ty] = side < 0.6 ? [w, h * (0.2 + 0.8 * Math.random())] : [w * (0.35 + 0.65 * Math.random()), h];
    goTo(clamp(tx, 0, w), clamp(ty, 0, h), 1100 + Math.random() * 700);
  };

  let shape = null;
  // It pops as it turns into something else. `once` tells two of the same
  // act apart, whose movements start over.
  const turnInto = (clip, mirrored, once) => {
    const next = `${clip} ${mirrored} ${once || ""}`;
    if (next === shape) return;
    const popped = shape?.split(" ")[0] !== clip;
    shape = next;
    bot.innerHTML = agentFigure.svg(clip);
    const figure = bot.firstElementChild;
    if (mirrored) figure.style.transform = "scaleX(-1)";
    if (popped && !calm.matches) bot.animate({ scale: ["0.6", "1.1", "1"] }, { duration: 220, easing: "ease-out" });
  };

  const step = (now) => {
    frame = 0;
    if (!host.isConnected) return;
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      const [dx, dy] = [flight.to[0] - flight.from[0], flight.to[1] - flight.from[1]];
      x = flight.from[0] + dx * eased;
      y = flight.from[1] + dy * eased - Math.sin(Math.PI * t) * Math.min(26, Math.abs(dx) * 0.08);
      if (t === 1) {
        flight = null;
        if (leaving) return exit();
        if (act) act.start = now;
        next = now + 3500 + Math.random() * 4000;
      }
    }
    if (flight) {
      turnInto("fly");
      // It looks up and to the left when it isn't turned.
      const [dx, dy] = [flight.to[0] - flight.from[0], flight.to[1] - flight.from[1]];
      bot.firstElementChild.style.setProperty("--aim", `${(Math.atan2(dy, dx) * 180) / Math.PI + 135}deg`);
    } else {
      if (act && now > act.until) {
        act = null;
        next = now + 1800;
        if (farewell) {
          farewell = false;
          go();
          return run();
        }
      }
      const clip = act?.clip || mood;
      turnInto(clip, act && flip, act?.start);
      if (act?.clip === "tap" && now - act.start > 200 && !act.shown) {
        act.shown = true;
        ring(act.x, act.y);
      }
      if (!act && mood === "think" && now > next && !calm.matches) wander();
    }
    const bob = calm.matches || act?.clip === "tap" ? 0 : Math.sin(now / 420) * (mood === "rest" ? 1 : 3);
    bot.style.transform = `translate(${x}px, ${y + bob}px)`;
    run();
  };
  const run = () => {
    // A hidden tab has no frames to draw; it goes on when it shows again.
    frame ||= requestAnimationFrame(step);
  };

  const go = () => {
    if (calm.matches || document.hidden) return exit();
    leaving = true;
    goTo(-SIZE - 20, clamp(y, 0, innerHeight), 600);
  };

  // Out of the way of the person's pointer, unless it is working.
  addEventListener(
    "pointermove",
    (event) => {
      if (!event.isTrusted || flight || act || leaving) return;
      const [cx, cy] = [x + SIZE / 2, y + SIZE / 2];
      const [dx, dy] = [cx - event.clientX, cy - event.clientY];
      const near = Math.hypot(dx, dy);
      if (near > 80) return;
      const push = 150 / (near || 1);
      let tx = clamp(x + (dx || 1) * push, 0, innerWidth - SIZE);
      const ty = clamp(y + dy * push, 0, innerHeight - SIZE);
      // Cornered: over to the other side.
      if (Math.hypot(tx - x, ty - y) < 60) tx = x < innerWidth / 2 ? x + 260 : x - 260;
      goTo(tx, ty, 260);
    },
    { capture: true, passive: true },
  );

  window.__circlePointer = {
    /** `clip`, at a point of the page's view or where it is, for `ms`. */
    act(clip, px, py, ms) {
      leaving = farewell = false;
      mood = "think";
      enter();
      const now = performance.now();
      act = { clip, x: px, y: py, start: now, until: now + (ms || 900) };
      const hand = TIP[clip];
      flip = false;
      if (hand && px != null) {
        // From the other side where there's no room on this one.
        flip = px + SIZE * (1 - hand[0]) > innerWidth;
        const tx = px - SIZE * (flip ? 1 - hand[0] : hand[0]);
        const ty = py - SIZE * hand[1];
        if (Math.hypot(tx - x, ty - y) > 3) goTo(tx, ty);
        if (flight) act.until += flight.ms;
      } else if (x < 0) wander();
      run();
    },
    mood(name) {
      if (leaving || farewell) return;
      // Off what the person is working on.
      const aside = name !== "think" && mood === "think";
      mood = name;
      if (name !== "think") act = null;
      enter();
      if (aside || (x < 0 && !flight)) wander();
      run();
    },
    /** After showing `clip`, if any. */
    leave(clip) {
      if (!host.isConnected || leaving || farewell) return;
      act = null;
      if (clip && !document.hidden && x >= 0) {
        this.act(clip, null, null, 1700);
        farewell = true;
      } else go();
      run();
    },
    /** Not in the agent's screenshots. */
    show(on) {
      host.style.visibility = on ? "" : "hidden";
    },
  };
})();
