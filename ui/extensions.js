// The extensions page (circle://extensions): every extension as a card, and
// with an extension's ID as the fragment, its details. Circle pushes the list
// with `circle.render(state)`.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = circle.esc;
  const RELOAD = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3"/></svg>';

  const PUZZLE = '<svg class="ext-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 2.5h3v2a1.25 1.25 0 0 0 2.5 0h1.5v3.5h-1.5a1.25 1.25 0 0 0 0 2.5h1.5v3h-3.5v-1.5a1.25 1.25 0 0 0-2.5 0v1.5H2.5v-3.5h1.5a1.25 1.25 0 0 0 0-2.5H2.5V4.5h4z"/></svg>';

  let state = null;
  let removing = null; // asked once; a second click removes

  const icon = (e) => `<img class="ext-icon" src="circle://ui/ext-icon/${esc(e.id)}" alt="">`;
  const toggle = (e) =>
    `<button class="switch" role="switch" data-do="enable" aria-checked="${e.enabled}" aria-label="Turn ${esc(e.name)} on or off"></button>`;
  const remove = (e) =>
    e.built_in
      ? ""
      : removing === e.id
      ? `<button class="button danger sure" data-do="remove" title="Click again to remove" aria-label="Click again to remove ${esc(e.name)}">Remove?</button>`
      : `<button class="button danger" data-do="remove">Remove</button>`;
  const reload = (e) =>
    e.enabled && !e.built_in ? `<button class="button icon-btn" data-do="reload" title="Reload" aria-label="Reload ${esc(e.name)}">${RELOAD}</button>` : "";
  const status = (e) =>
    e.error
      ? `<small class="error">${esc(e.error)}</small>`
      : e.updated
        ? '<small class="status">Updated: reload it to start the new version</small>'
        : e.restart
          ? '<small class="status">Stops when Circle restarts</small>'
          : "";

  const card = (e) => `<div class="card${e.enabled ? "" : " off"}" data-id="${esc(e.id)}">
      <div class="top">${icon(e)}
        <div class="about"><b>${esc(e.name)}</b><span class="version">${esc(e.version)}</span>
          ${e.description ? `<p class="desc">${esc(e.description)}</p>` : ""}${e.from_store ? "" : `<small>${e.built_in ? "Comes with Circle" : "Unpacked"}</small>`}${status(e)}</div>
      </div>
      <div class="actions"><button class="button" data-do="details">Details</button>${remove(e)}<span class="grow"></span>${reload(e)}${toggle(e)}</div>
    </div>`;

  const details = (e) => {
    const row = (name, body) => (body ? `<div class="row"><b>${name}</b>${body}</div>` : "");
    const text = (value) => (value ? `<p>${esc(value)}</p>` : "");
    return `<div class="${e.enabled ? "" : "off"}" data-id="${esc(e.id)}">
      <div class="title">${icon(e)}<h2>${esc(e.name)}</h2>${reload(e)}</div>
      <div class="rows">
        <div class="row line"><div><b>${e.enabled ? "On" : "Off"}</b>${status(e)}</div>${toggle(e)}</div>
        ${row("Description", text(e.description))}
        ${row("Version", text(e.version))}
        ${row("What it can do", e.warnings.length ? `<ul>${e.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : "<p>It needs no special permissions.</p>")}
        ${row("ID", text(e.id))}
        ${row("Source", text(e.built_in ? "Comes with Circle" : e.from_store ? "Chrome Web Store" : `Unpacked, loaded from ${e.path}`))}
      </div>
      <div class="actions">${e.options && e.running ? '<button class="button" data-do="options">Options</button>' : ""}
        ${e.store ? '<button class="button" data-do="store">View in Chrome Web Store</button>' : ""}<span class="grow"></span>${remove(e)}</div>
    </div>`;
  };

  function draw() {
    if (!state) return;
    const one = state.list.find((e) => e.id === location.hash.slice(1));
    const query = $("q").value.trim();
    const list = state.list.filter((e) => circle.matches(query, e.name, e.description, e.id));
    document.title = one ? `${one.name} - Extensions` : "Extensions";
    $("back").hidden = $("details").hidden = !one;
    $("list").hidden = !!one;
    $("restart").hidden = !state.restart;
    $("store").hidden = $("unpacked").hidden = !state.available;
    circle.html($("details"), one ? details(one) : "");
    circle.html(
      $("list"),
      list.map(card).join("") ||
        `<div class="empty">${state.list.length ? "No extensions match" : state.available ? "No extensions yet. Choose “Get extensions” to find some." : "Extensions aren't available right now"}</div>`,
    );
  }

  circle.render = (next) => {
    state = next;
    circle.setHue(state.hue);
    draw();
  };

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-do]");
    const id = button?.closest("[data-id]").dataset.id;
    const action = button?.dataset.do;
    const sure = action === "remove" && removing === id;
    const asked = removing;
    removing = action === "remove" && !sure ? id : null;
    const extension = state?.list.find((e) => e.id === id);
    if (sure) circle.send({ cmd: "ext_remove", id });
    else if (action === "details") location.hash = id;
    else if (action === "enable") circle.send({ cmd: "ext_enable", id, on: !extension.enabled });
    else if (action === "reload") circle.send({ cmd: "ext_reload", id });
    else if (action === "options") circle.send({ cmd: "ext_options", id });
    else if (action === "store") circle.send({ cmd: "navigate", input: extension.store, new_tab: true });
    if (asked !== removing) draw();
  });
  // An extension without an icon gets the puzzle piece.
  document.addEventListener("error", (event) => {
    if (!event.target.matches?.("img.ext-icon")) return;
    event.target.outerHTML = PUZZLE;
  }, true);

  addEventListener("hashchange", () => {
    draw();
    scrollTo(0, 0);
  });
  $("back").addEventListener("click", () => (location.hash = ""));
  $("q").addEventListener("input", () => {
    if (location.hash) location.hash = "";
    draw();
  });
  $("store").addEventListener("click", () => circle.send({ cmd: "ext_store" }));
  $("unpacked").addEventListener("click", () => circle.send({ cmd: "ext_load_unpacked" }));
  $("restart-now").addEventListener("click", () => circle.action("restart"));

  circle.send({ cmd: "extensions_ready" });
})();
