// Bringing things from another browser: the same form in Settings and in the
// welcome. `circle.importer(element)` fills the element and returns
// `render(state)`, for how the import goes, and `start()`.
circle.importer = (el, options = {}) => {
  const KINDS = [
    ["bookmarks", "Bookmarks", "Become favorites and pinned tabs"],
    ["history", "History", "So the command bar knows the sites you visit"],
    ["tabs", "Open tabs", "Carry on where you stopped"],
  ];
  const FILE = { id: null, name: "A file", bookmarks: true, history: false, tabs: false, file: true };
  let sources = null;
  let picked = null; // a source
  let state = { busy: false };
  let another = false; // picked since the last import
  const want = { bookmarks: true, history: true, tabs: false };
  const names = () => [...new Set(sources.map((s) => s.name))];
  const kinds = () => KINDS.filter(([key]) => picked?.[key]);
  const ready = () => !!picked && !state.busy && kinds().some(([key]) => want[key]);

  fetch("circle://ui/api/import")
    .then((r) => r.json())
    .catch(() => [])
    .then((list) => {
      sources = [...list, FILE];
      picked = sources[0];
      draw();
    });

  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const list = (parts) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

  function outcome() {
    const { done, error, file, secrets, delete_error } = state;
    if (error) return `<div class="im-note bad" role="status"><b>Nothing came over</b><span>${circle.esc(error)}</span></div>`;
    if (!done) return "";
    const parts = [
      done.favorites && plural(done.favorites, "favorite"),
      done.pinned && plural(done.pinned, "pinned tab"),
      done.tabs && plural(done.tabs, "open tab"),
      done.spaces && plural(done.spaces, "more space"),
      done.history && `${plural(done.history, "visit")} in your history`,
    ].filter(Boolean);
    const rest = done.rest ? `<span>${plural(done.rest, "more bookmark")} would make the sidebar too long. You find ${done.rest === 1 ? "it" : "them"} in History and with the command bar.</span>` : "";
    const keep = secrets
      ? `<span>${delete_error ? `Couldn't delete ${circle.esc(file)}: ${circle.esc(delete_error)}` : `${circle.esc(file)} may also hold your passwords, readable by anyone who opens it. Circle didn't read those.`}</span>
         <div class="im-row"><button class="im-small danger" data-done="delete">Delete the file</button><button class="im-small" data-done="keep">Keep it</button></div>`
      : "";
    return `<div class="im-note" role="status"><b>${parts.length ? `From ${circle.esc(done.from)}: ${list(parts)}` : `Everything from ${circle.esc(done.from)} was here already`}</b>${rest}${keep}</div>`;
  }

  function how() {
    if (!picked?.file) return "";
    return picked.id === "safari"
      ? `<p class="im-how">macOS keeps other apps out of Safari's files, so Safari hands them over: open Safari, choose <b>File › Export Browsing Data to File…</b>, then choose that file here.</p>`
      : `<p class="im-how">Any browser can save its bookmarks as an HTML file. Look for <b>Export bookmarks</b> in its bookmark manager, then choose that file here.</p>`;
  }

  function draw() {
    if (!sources) return;
    const profiles = sources.filter((s) => s.name === picked.name && s.profile);
    const chip = (on, attrs, text) => `<button class="im-chip" aria-pressed="${on}" ${attrs} ${state.busy ? "disabled" : ""}>${circle.esc(text)}</button>`;
    circle.html(
      el,
      `<div class="im-chips" role="group" aria-label="Browser">${names().map((n) => chip(n === picked.name, `data-name="${circle.esc(n)}"`, n)).join("")}</div>
      ${profiles.length ? `<div class="im-sub">Profile</div><div class="im-chips" role="group" aria-label="Profile">${profiles.map((s) => chip(s === picked, `data-source="${circle.esc(s.id)}"`, s.profile)).join("")}</div>` : ""}
      ${how()}
      <div class="im-kinds">${kinds().map(([key, name, what]) => `<label><input type="checkbox" data-kind="${key}" ${want[key] ? "checked" : ""} ${state.busy ? "disabled" : ""}><span><b>${name}</b><small>${what}</small></span></label>`).join("")}</div>
      ${outcome()}
      ${options.button ? `<div class="im-row"><button class="im-go" ${ready() ? "" : "disabled"}>${label()}</button></div>` : ""}`,
    );
    options.changed?.({ label: label(), ready: ready(), done: !!state.done && !another, busy: !!state.busy });
  }

  const label = () => (state.busy ? "Bringing them in…" : picked?.file ? "Choose the file…" : "Bring them in");

  function start() {
    if (!ready()) return;
    another = false;
    const on = (key) => !!picked[key] && want[key];
    circle.send({ cmd: "import", source: picked.file ? null : picked.id, bookmarks: on("bookmarks"), history: on("history"), tabs: on("tabs") });
  }

  el.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const { name, source, done } = button.dataset;
    if (name) picked = sources.find((s) => s.name === name);
    else if (source) picked = sources.find((s) => s.id === source);
    else if (done) return circle.send({ cmd: "import_done", delete: done === "delete" });
    else return start();
    another = true;
    const again = name ? `[data-name="${CSS.escape(name)}"]` : `[data-source="${CSS.escape(source)}"]`;
    draw();
    el.querySelector(again)?.focus({ preventScroll: true });
  });
  el.addEventListener("change", (event) => {
    const kind = event.target.dataset.kind;
    if (!kind) return;
    want[kind] = event.target.checked;
    draw();
    el.querySelector(`[data-kind="${kind}"]`)?.focus({ preventScroll: true });
  });

  return {
    start,
    render: (next) => {
      state = next || { busy: false };
      draw();
    },
  };
};
