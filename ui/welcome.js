// The welcome a new install shows where a page would be: four short steps,
// each of which can be skipped. It works on the real sidebar beside it, so
// every choice shows there at once.
(() => {
  const el = document.getElementById("welcome");
  const COLORS = ["#4A6CFF", "#3484D1", "#2A9BA3", "#45C75B"];
  const HUES = [["Blue", 231], ["Violet", 268], ["Pink", 330], ["Coral", 12], ["Amber", 38], ["Green", 150], ["Teal", 188]];
  const LOOKS = [["system", "Same as my computer"], ["light", "Light"], ["dark", "Dark"]];
  let state = null;
  let shown = null; // the step on screen
  let importer = null;
  let tried = false;
  let renaming = null;
  const $ = (id) => document.getElementById(id);
  const mod = () => (state.platform === "macos" ? "⌘" : "Ctrl");
  const space = () => state.spaces[state.active_space];
  const go = (step) => {
    rename();
    if (step === null) circle.justWelcomed = true;
    circle.send({ cmd: "welcome", step, tried });
  };

  const ring = (size, width, done) =>
    `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 120 120" role="img" aria-label="${done} of 4 steps done">${COLORS.map(
      (color, i) => `<circle class="${i < done ? "on" : ""}" cx="60" cy="60" r="${58 - width / 2}" stroke="${color}" stroke-width="${width}" pathLength="100" stroke-dasharray="22 78" transform="rotate(${-90 + i * 90} 60 60)"/>`,
    ).join("")}</svg>`;
  const head = (n) => `<header>${ring(40, 14, n)}Step ${n} of 4</header>`;
  const foot = (label, last) => `<div class="foot"><button class="main" id="next">${label}</button>${last ? "" : `<button class="quiet" data-to="skip">Skip</button>`}<span class="gap"></span><button class="quiet" data-to="back">Back</button></div>`;

  const pages = [
    () => `<div class="hello">${ring(148, 11, 0)}<h1 tabindex="-1">Welcome to Circle</h1>
      <p class="lead">A calm browser with your tabs on the side. Let's make it yours. It takes about a minute.</p>
      <button class="main" id="next">Set up Circle</button><button class="quiet" data-to="end">Skip and start browsing</button></div>`,
    () => `${head(1)}<h1 tabindex="-1">Bring your things along</h1>
      <p class="lead">Pick the browser you use now. Its sites appear in the sidebar. Nothing changes in the other browser.</p>
      <div id="bring"></div>${foot("Bring them in")}`,
    () => `${head(2)}<h1 tabindex="-1">Name your first space</h1>
      <p class="lead">A space keeps one part of your life together, in its own color. Add more later, such as Work.</p>
      <label class="field" for="name">Name</label><input class="name" id="name" maxlength="24" spellcheck="false" value="${circle.esc(space().name)}">
      <div class="field">Color</div><div class="hues" role="group" aria-label="Color">${HUES.map(([name, hue]) => `<button data-hue="${hue}" style="--h: ${hue}" aria-label="${name}" title="${name}"></button>`).join("")}</div>
      <div class="field">Look</div><div class="im-chips" role="group" aria-label="Look">${LOOKS.map(([value, name]) => `<button class="im-chip" data-look="${value}">${name}</button>`).join("")}</div>
      ${foot("Looks good")}`,
    () => `${head(3)}<h1 tabindex="-1">One shortcut to remember</h1>
      <p class="lead"><kbd>${mod()}</kbd> <kbd>K</kbd> finds your tabs, the sites you know and everything Circle can do. Try it here: type a few letters, then choose one.</p>
      <div class="try"><label><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></svg><input id="query" placeholder="Search, open a site or do something" aria-label="Find anything" spellcheck="false" autocomplete="off"></label><div id="found"></div></div>
      <p id="praise" role="status"></p>${foot("Got it")}`,
    () => `${head(4)}<h1 tabindex="-1">Two last things, if you like</h1>
      <p class="lead">You can change both in Settings at any time.</p>
      <div class="extras"><div id="links"><span><b>Open links in Circle</b><i id="links-note" style="font-style: normal"></i></span><button role="switch" id="links-on" aria-label="Open links in Circle"></button></div>
      <div><span><b>Let AI agents help</b>Give Claude Code a task on a page and watch it work. You can pause or stop it at any moment.</span><button role="switch" id="agents-on" aria-label="Let AI agents help"></button></div></div>
      ${foot("Start browsing", true)}`,
  ];

  // ----- the space's name -------------------------------------------------------

  function rename() {
    clearTimeout(renaming);
    const name = $("name")?.value.trim();
    if (name && name !== space().name) circle.send({ cmd: "rename_space", id: space().id, name });
  }

  // ----- trying the command bar -------------------------------------------------

  let asked = 0;
  async function find() {
    const input = $("query");
    if (!input) return;
    const query = input.value.trim();
    const turn = ++asked;
    const s = space();
    const rows = [
      ...state.favorites.map((t) => [circle.title(t), "Favorite", t.url]),
      ...[...s.pinned, ...s.folders.flatMap((f) => f.tabs)].map((t) => [circle.title(t), "Pinned tab", t.url]),
      ...s.tabs.map((t) => [circle.title(t), "Open tab", t.url]),
    ];
    if (query) {
      const known = await fetch(`circle://ui/api/history?limit=1&best=3&q=${encodeURIComponent(query)}`)
        .then((r) => r.json())
        .catch(() => ({ best: [] }));
      if (turn !== asked) return;
      rows.push(...(known.best || []).map((v) => [v.title || circle.host(v.url), "Visited", v.url]));
    }
    rows.push(["Split View", "Do it", ""], ["Settings", "Do it", "preferences"], ["Record This Tab", "Do it", "video"]);
    const seen = new Set();
    const found = rows.filter(([title, , extra]) => circle.matches(query, title, extra) && !seen.has(extra || title) && seen.add(extra || title)).slice(0, 3);
    if (!found.length) found.push([`Search the web for “${query}”`, "Search", ""]);
    circle.html($("found"), found.map(([title, what], i) => `<button class="${i ? "" : "first"}" data-found="${circle.esc(title)}"><span class="ellipsis">${circle.esc(title)}</span><small>${what}</small></button>`).join(""));
  }
  function choose(button) {
    if (!button) return;
    tried = true;
    $("praise").textContent = `That's it. With ${mod()}${state.platform === "macos" ? "" : "+"}K, “${button.dataset.found}” would open right away.`;
  }

  // ----- drawing ------------------------------------------------------------------

  function open(step) {
    shown = step;
    importer = null;
    el.innerHTML = pages[step]();
    scrollTo(0, 0);
    if (step === 1) {
      importer = circle.importer($("bring"), {
        changed: ({ label, ready, done, busy }) => {
          // Once something came over, going on is what is next.
          $("next").textContent = done ? "Go on" : label;
          $("next").disabled = !done && !ready;
          $("next").dataset.do = done ? "" : "import";
          $("next").setAttribute("aria-busy", busy);
        },
      });
      $("next").disabled = true;
    }
    if (step === 3) find();
    el.querySelector(step === 3 ? "#query" : "h1").focus({ preventScroll: true });
  }

  circle.welcome = (next) => {
    state = next;
    const on = !!state.welcome;
    document.body.classList.toggle("welcome", on);
    el.hidden = !on;
    if (!on) {
      shown = null;
      el.innerHTML = "";
      return;
    }
    if (state.welcome.step !== shown) open(state.welcome.step);
    const press = (list, is) => list.forEach((b) => b.setAttribute("aria-pressed", is(b)));
    if (shown === 1) importer.render(state.welcome.import);
    if (shown === 2) {
      const near = (hue) => Math.abs(hue - space().hue) < 4;
      press(el.querySelectorAll("[data-hue]"), (b) => near(Number(b.dataset.hue)));
      press(el.querySelectorAll("[data-look]"), (b) => b.dataset.look === state.appearance);
    }
    if (shown === 4) {
      const links = state.welcome.default_browser;
      $("links").hidden = links === null;
      $("links").style.display = links === null ? "none" : "";
      $("links-on").setAttribute("aria-checked", !!links);
      $("links-on").disabled = !!links;
      $("links-note").textContent = links
        ? "Links from mail, chat and other apps open here."
        : state.platform === "windows"
          ? "Links from mail, chat and other apps open here. Windows shows its settings, where you choose Circle."
          : "Links from mail, chat and other apps open here. Your computer may ask you to confirm.";
      el.querySelector("h1").textContent = links === null ? "One last thing, if you like" : "Two last things, if you like";
      el.querySelector(".lead").textContent = `You can change ${links === null ? "it" : "both"} in Settings at any time.`;
      $("agents-on").setAttribute("aria-checked", !!state.agent?.enabled);
    }
  };

  el.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || button.closest("#bring")) return;
    const { to, hue, look, found } = button.dataset;
    if (button.id === "next") {
      if (button.dataset.do === "import") importer.start();
      else go(shown === 4 ? null : shown + 1);
    } else if (to === "end") go(null);
    else if (to === "back") go(shown - 1);
    else if (to === "skip") go(shown + 1);
    else if (hue) circle.send({ cmd: "set_space_hue", id: space().id, hue: Number(hue) });
    else if (look) circle.action({ appearance: look });
    else if (found) choose(button);
    else if (button.id === "links-on") circle.send({ cmd: "become_default_browser" });
    else if (button.id === "agents-on") circle.send({ cmd: "settings", agent_access: button.getAttribute("aria-checked") !== "true" });
  });
  el.addEventListener("input", (event) => {
    if (event.target.id === "query") find();
    if (event.target.id === "name") {
      clearTimeout(renaming);
      renaming = setTimeout(rename, 250);
    }
  });
  el.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    if (event.target.id === "query") choose($("found").querySelector("button"));
    if (event.target.id === "name") $("next").click();
  });

  circle.send({ cmd: "ready", from: "start" });
})();
