// The pointer that shows what an AI agent is doing on a page: it goes to what
// the agent clicks, types and reads, and turns into something else for each
// thing it does: an arrow on its way, a hand to click, an hourglass while you're
// busy on the page, a question mark when stuck.
//
// Runs in an isolated world, in a closed shadow root that ignores the mouse.
// Its pictures are frames of 224 px, ten in a row. Circle fills in `__SHEET__`.
(() => {
  // Two requests can both find it missing.
  if (!document.documentElement || window.__circlePointer) return;
  // First frame, how many, and how many a second.
  const CLIPS = {
    think: [0, 16, 8],
    fly: [16, 9, 0],
    tap: [25, 10, 20],
    type: [35, 10, 16],
    read: [45, 14, 8],
    scroll: [59, 10, 14],
    rise: [69, 10, 14],
    load: [79, 12, 14],
    look: [91, 10, 10],
    wait: [101, 20, 9],
    rest: [121, 12, 5],
    done: [133, 13, 12],
    oops: [146, 14, 12],
  };
  // One movement each; the rest go round and round.
  const ONCE = ["tap", "done"];
  const [FRAME, COLUMNS, SIZE] = [224, 10, 112];
  // Where its tip is in the picture, as a share of it.
  const TIP = { tap: [0.426, 0.196], type: [0.5, 0.151] };
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const host = document.createElement("div");
  host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483646; pointer-events: none; contain: strict;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    .bot { position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px; will-change: transform; transition: opacity 0.25s; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .shadow { position: absolute; left: 34%; top: 97%; width: 32%; height: 7%; border-radius: 50%; background: radial-gradient(closest-side, rgb(20 25 50 / 0.32), transparent); }
    .tap { position: absolute; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 50%; border: 2.5px solid rgb(47 123 255 / 0.9); animation: tap 0.5s ease-out forwards; }
    .spark { position: absolute; width: 9px; height: 9px; margin: -4.5px 0 0 -4.5px; border-radius: 50%; background: rgb(79 125 255 / 0.75); animation: spark 0.55s ease-out forwards; }
    @keyframes spark { to { transform: translateY(10px) scale(0.1); opacity: 0; } }
    @keyframes tap { from { transform: scale(0.2); } to { transform: scale(1.3); opacity: 0; } }
  </style><div class="bot"><div class="shadow"></div><canvas width="${FRAME}" height="${FRAME}"></canvas></div>`;
  const bot = root.querySelector(".bot");
  const shadow = root.querySelector(".shadow");
  const canvas = root.querySelector("canvas");
  const paint = canvas.getContext("2d");

  const pictures = new Blob([Uint8Array.from(atob("__SHEET__"), (c) => c.charCodeAt(0))], { type: "image/webp" });
  let sheet = null;
  // Unpacked they take 30 MB, so only while it is on the page.
  const enter = () => {
    if (host.isConnected) return;
    document.documentElement.append(host);
    createImageBitmap(pictures).then((image) => {
      sheet?.close();
      sheet = image;
      drawn = "";
      if (!host.isConnected) exit();
    });
  };
  const exit = () => {
    host.remove();
    sheet?.close();
    sheet = null;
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
  let drawn = "";
  let frame = 0;
  let sparked = 0;

  const add = (kind, left, top) => {
    const mark = document.createElement("div");
    mark.className = kind;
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

  let shape = "";
  // It pops as it turns into something else.
  const turnInto = (clip) => {
    if (clip === shape) return;
    shape = clip;
    if (!calm.matches) canvas.animate({ transform: ["scale(0.55)", "scale(1.12)", "none"] }, { duration: 220, easing: "ease-out" });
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
        if (leaving) return exit();
        if (act) act.start = now;
        next = now + 3500 + Math.random() * 4000;
      }
    }
    if (flight) {
      const [first] = CLIPS.fly;
      turnInto("fly");
      if (now - sparked > 35) {
        sparked = now;
        add("spark", x + SIZE * (0.4 + 0.2 * Math.random()), y + SIZE * (0.5 + 0.25 * Math.random()));
      }
      draw(first + 4 + Math.round(lean * 4), false);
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
      const [first, count, speed] = CLIPS[clip];
      turnInto(clip);
      const at = Math.floor(((now - (act?.start || 0)) / 1000) * speed);
      if (ONCE.includes(act?.clip)) {
        draw(first + Math.min(at, count - 1), flip);
        if (act.clip === "tap" && at >= 4 && !act.shown) {
          act.shown = true;
          add("tap", act.x, act.y);
        }
      } else draw(calm.matches ? first : first + (at % count), act ? flip : false);
      if (!act && mood === "think" && now > next && !calm.matches) wander();
    }
    const bob = calm.matches || act?.clip === "tap" ? 0 : Math.sin(now / 420) * (mood === "rest" ? 1.5 : 4);
    bot.style.transform = `translate(${x}px, ${y + bob}px)`;
    shadow.style.transform = `translateY(${-bob}px) scale(${1 + bob / 30})`;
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
