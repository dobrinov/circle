(() => {
  const $ = (id) => document.getElementById(id);
  let mac = navigator.platform.startsWith("Mac");
  let state = null;

  const GREETINGS = {
    night: ["Still up?", "Hello, night owl", "Burning the midnight oil", "The quiet hours"],
    morning: ["Good morning", "Rise and shine", "Morning, sunshine", "Hello, early bird", "A fresh start"],
    afternoon: ["Good afternoon", "Hey there", "Afternoon!", "Hello again", "Keep it rolling"],
    evening: ["Good evening", "Evening!", "Winding down?", "Hello, evening", "Golden hour"],
  };
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  // A new greeting each time the page appears, not on every update.
  function greet() {
    const h = new Date().getHours();
    $("greeting").textContent = pick(GREETINGS[h < 5 ? "night" : h < 12 ? "morning" : h < 18 ? "afternoon" : h < 23 ? "evening" : "night"]);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") {
      circle.justWelcomed = false;
      return;
    }
    greet();
    if (state) drawRecent();
  });

  function keys() {
    const mod = mac ? "⌘" : "Ctrl";
    const kbd = (list) => list.map((k) => `<kbd>${k}</kbd>`).join("");
    $("keys").innerHTML = kbd([mod, "K"]);
    $("end-keys").innerHTML = kbd(mac ? ["⇧", mod, "."] : [mod, "Shift", "."]);
  }

  function ago(seconds) {
    const minutes = Math.floor((Date.now() / 1000 - seconds) / 60);
    if (minutes < 1) return "Closed just now";
    if (minutes < 60) return `Closed ${minutes} min ago`;
    const day = (t) => new Date(t).setHours(0, 0, 0, 0);
    const days = Math.round((day(Date.now()) - day(seconds * 1000)) / 86400000);
    if (days < 1) return "Closed today";
    return days === 1 ? "Closed yesterday" : `Closed ${days} days ago`;
  }

  // The tabs closed last, then what is pinned here.
  function drawRecent() {
    const space = state.spaces[state.active_space];
    const pinned = [...space.pinned, ...space.folders.flatMap((f) => f.tabs)];
    const open = new Set([...space.tabs, ...pinned, ...state.favorites].map((t) => t.url));
    const seen = new Set();
    const closed = (state.archive || []).filter((a) => /^https?:/.test(a.url) && !open.has(a.url) && !seen.has(a.url) && seen.add(a.url));
    const cards = [
      ...closed.map((a) => ({ tab: a, how: `data-reopen="${circle.esc(a.url)}"`, note: ago(a.closed_at) })),
      ...pinned.map((t) => ({ tab: t, how: `data-go="${t.id}"`, note: "Pinned" })),
    ].slice(0, 3);
    // Right after the welcome, or with nothing to go back to: where to begin.
    const begin = circle.justWelcomed || !cards.length;
    $("starters").hidden = !begin;
    $("after").hidden = !circle.justWelcomed;
    $("recent").hidden = begin;
    circle.html(
      $("recent").querySelector(".cards"),
      cards.map(({ tab, how, note }) => `<button ${how} title="${circle.esc(`${circle.title(tab)}\n${tab.url}`)}">${circle.icon(tab, 24)}<b>${circle.esc(circle.title(tab))}</b><small>${note}</small></button>`).join(""),
    );
  }

  circle.render = (next) => {
    state = next;
    circle.welcome(state);
    mac = state.platform === "macos";
    const space = state.spaces[state.active_space];
    circle.setHue(space.private ? 268 : space.hue);
    document.body.classList.toggle("private", !!space.private);
    keys();
    if (!space.private) drawRecent();
  };

  $("spotlight").addEventListener("click", () => circle.action({ open_palette: "spotlight" }));
  $("starters").addEventListener("click", (event) => {
    const start = event.target.closest("button")?.dataset.start;
    if (start) circle.action(start);
  });
  $("end").addEventListener("click", () => circle.action("end_private"));
  $("recent").addEventListener("click", (event) => {
    const card = event.target.closest("button");
    if (!card) return;
    if (card.dataset.reopen) circle.send({ cmd: "reopen", url: card.dataset.reopen });
    else circle.send({ cmd: "activate", id: Number(card.dataset.go) });
  });
  greet();
  keys();
})();
