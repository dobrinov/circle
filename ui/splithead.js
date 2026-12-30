// The bar above a page in split view: its title, and what can be done with
// this side.
(() => {
  const head = document.getElementById("head");
  const svg = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  const SWAP = svg("M4 9h15M15 5l4 4-4 4M20 16H5M9 12l-4 4 4 4");
  const ONLY = svg("M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7");
  const CLOSE = svg("M7 7l10 10M17 7L7 17");
  const button = (what, label, icon) => `<button class="do ${what}" data-do="${what}" title="${label}" aria-label="${label}">${icon}</button>`;
  let state = null;
  let drawn = "";

  circle.render = (next) => {
    state = next;
    circle.setHue(next.hue);
    head.className = `${next.active && !next.alone ? "active" : ""} ${next.stacked ? "stacked" : ""}`;
    const tab = next.tab;
    const html = `<button id="title" data-do="go" title="${circle.esc(`${circle.title(tab)}\n${tab.url}`)}">${circle.icon(tab)}<span>${circle.esc(circle.title(tab))}</span></button>${
      next.alone
        ? `<button class="do both" data-do="fold" title="Bring the other side back">Show Both</button>`
        : button("swap", "Swap sides", SWAP) + button("fold", "Show only this page", ONLY)
    }${next.alone ? "" : button("close", "Close this side. Its tab stays in the sidebar", CLOSE)}`;
    // Not under the pointer, unless something is different.
    if (html !== drawn) head.innerHTML = drawn = html;
  };

  head.addEventListener("click", (event) => {
    const what = event.target.closest("[data-do]")?.dataset.do;
    if (!what || !state) return;
    const id = state.tab.id;
    if (what === "go") circle.send({ cmd: "activate", id });
    if (what === "swap") circle.action("swap_split");
    if (what === "fold") circle.send({ cmd: "fold_split", id });
    if (what === "close") circle.send({ cmd: "leave_split", id });
  });

  circle.send({ cmd: "ready", from: `splithead${location.search.slice(1)}` });
})();
