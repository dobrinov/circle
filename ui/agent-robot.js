// The robot that shows what an AI agent is doing on a page: it goes to what the
// agent clicks, taps it, types, reads, and wanders about in between. It waves
// while the agent waits for you, and sleeps while you've paused it.
//
// Runs in an isolated world, in a closed shadow root that ignores the pointer.
// Its pictures are made from 3D models: frames of 224 px, ten in a row, the
// same moves for every figure to choose from in Settings. Circle fills in
// `__SHEET__` and `__HELPER__`.
(() => {
  if (!document.documentElement) return;
  // Another figure was chosen since.
  window.__circleRobot?.leave();
  const CLIPS = { hover: [0, 16, 7], fly: [16, 9, 0], tap: [25, 10, 20], type: [35, 8, 16], read: [43, 12, 8], wave: [55, 12, 10], rest: [67, 8, 4] };
  const [FRAME, COLUMNS, SIZE] = [224, 10, 112];
  // Where its hand is in the picture, as a share of it.
  const HAND = {
    robot: { tap: [0.22, 0.42], type: [0.24, 0.62] },
    pointer: { tap: [0.21, 0.25], type: [0.29, 0.18] },
    blocky: { tap: [0.17, 0.34], type: [0.32, 0.49] },
    dog: { tap: [0.21, 0.23], type: [0.22, 0.36] },
    agent: { tap: [0.23, 0.35], type: [0.36, 0.49] },
  }["__HELPER__"];
  // The others stand on their feet.
  const floats = ["robot", "pointer"].includes("__HELPER__");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const host = document.createElement("div");
  host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; contain: strict;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    .bot { position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px; will-change: transform; transition: opacity 0.25s; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .shadow { position: absolute; left: 34%; top: ${floats ? 97 : 80}%; width: 32%; height: 7%; border-radius: 50%; background: radial-gradient(closest-side, rgb(20 25 50 / 0.32), transparent); }
    .tap { position: absolute; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 50%; border: 2.5px solid rgb(60 215 235 / 0.9); animation: tap 0.5s ease-out forwards; }
    @keyframes tap { from { transform: scale(0.2); } to { transform: scale(1.3); opacity: 0; } }
  </style><div class="bot"><div class="shadow"></div><canvas width="${FRAME}" height="${FRAME}"></canvas></div>`;
  const bot = root.querySelector(".bot");
  const shadow = root.querySelector(".shadow");
  const canvas = root.querySelector("canvas");
  const paint = canvas.getContext("2d");

  let sheet = null;
  const bytes = Uint8Array.from(atob("__SHEET__"), (c) => c.charCodeAt(0));
  createImageBitmap(new Blob([bytes], { type: "image/webp" })).then((image) => (sheet = image));

  // It comes in from the sidebar.
  let [x, y] = [-SIZE, innerHeight * 0.35];
  let flight = null;
  let mood = "hover";
  let act = null; // { clip, until, flip, start }
  let flip = false;
  let next = performance.now() + 2500;
  let leaving = false;
  let drawn = "";
  let frame = 0;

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

  const draw = (index, mirrored) => {
    const key = `${index}${mirrored}`;
    if (!sheet || key === drawn) return;
    drawn = key;
    paint.setTransform(mirrored ? -1 : 1, 0, 0, 1, mirrored ? FRAME : 0, 0);
    paint.clearRect(0, 0, FRAME, FRAME);
    paint.drawImage(sheet, (index % COLUMNS) * FRAME, Math.floor(index / COLUMNS) * FRAME, FRAME, FRAME, 0, 0, FRAME, FRAME);
  };

  const step = (now) => {
    frame = 0;
    if (!host.isConnected) return;
    let lean = 0;
    if (flight) {
      const t = Math.min(1, (now - flight.start) / flight.ms);
      const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      const [dx, dy] = [flight.to[0] - flight.from[0], flight.to[1] - flight.from[1]];
      x = flight.from[0] + dx * eased;
      y = flight.from[1] + dy * eased - Math.sin(Math.PI * t) * Math.min(26, Math.abs(dx) * 0.08);
      lean = clamp(dx / 160, -1, 1) * Math.sin(Math.PI * t);
      if (t === 1) {
        flight = null;
        if (leaving) return host.remove();
        if (act) act.start = now;
        next = now + 3500 + Math.random() * 4000;
      }
    }
    if (flight) {
      const [first] = CLIPS.fly;
      draw(first + 4 + Math.round(lean * 4), false);
    } else {
      if (act && now > act.until) {
        act = null;
        next = now + 1800;
      }
      const [first, count, speed] = CLIPS[act?.clip || mood];
      const at = Math.floor(((now - (act?.start || 0)) / 1000) * speed);
      // A tap is one movement; the rest goes round and round.
      if (act?.clip === "tap") {
        draw(first + Math.min(at, count - 1), flip);
        if (at === 4 && !act.shown) {
          act.shown = true;
          const ring = document.createElement("div");
          ring.className = "tap";
          [ring.style.left, ring.style.top] = [`${act.x}px`, `${act.y}px`];
          root.append(ring);
          ring.addEventListener("animationend", () => ring.remove());
        }
      } else draw(calm.matches ? first : first + (at % count), act ? flip : false);
      if (!act && mood === "hover" && now > next && !calm.matches) wander();
    }
    const bob = calm.matches || !floats || act?.clip === "tap" ? 0 : Math.sin(now / 420) * (mood === "rest" ? 1.5 : 4);
    bot.style.transform = `translate(${x}px, ${y + bob}px)`;
    shadow.style.transform = `translateY(${-bob}px) scale(${1 + bob / 30})`;
    run();
  };
  const run = () => {
    // A hidden tab has no frames to draw; it goes on when it shows again.
    frame ||= requestAnimationFrame(step);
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

  window.__circleRobot = {
    is: (helper) => helper === "__HELPER__",
    /** `clip`, at a point of the page's view or where it is, for `ms`. */
    act(clip, px, py, ms) {
      leaving = false;
      mood = "hover";
      if (!host.isConnected) document.documentElement.append(host);
      const now = performance.now();
      act = { clip, x: px, y: py, start: now, until: now + (ms || 900) };
      const hand = HAND[clip];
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
      if (leaving) return;
      mood = name;
      if (name !== "hover") act = null;
      if (!host.isConnected) document.documentElement.append(host);
      if (x < 0 && !flight) wander();
      run();
    },
    leave() {
      if (!host.isConnected || leaving) return;
      leaving = true;
      act = null;
      if (calm.matches || document.hidden) return host.remove();
      goTo(-SIZE - 20, clamp(y, 0, innerHeight), 600);
      run();
    },
    /** Not in the agent's screenshots. */
    show(on) {
      host.style.visibility = on ? "" : "hidden";
    },
  };
})();
