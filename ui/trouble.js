// Says why a page didn't open, in plain words, and what can be done.
(() => {
  const tab = Number(location.search.slice(1));
  const main = document.querySelector("main");
  const ICONS = {
    lost: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5M8.8 8.8l4.4 4.4m0-4.4-4.4 4.4"/>',
    offline: '<path d="M4 4l16 16M8.5 15.5a5 5 0 0 1 5.5-1M5 12a10 10 0 0 1 4.5-2.6M13 9a10 10 0 0 1 6 3M2 8.5A15 15 0 0 1 6.5 5.8M11 5a15 15 0 0 1 11 3.5M12 19h.01"/>',
    alert: '<path d="M12 4 2.5 20h19zM12 10v4.5M12 17.5h.01"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>',
    file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M10 12l4 4m0-4-4 4"/>',
  };
  let state = null;

  // The icon, the headline and what may help.
  function words({ code, url, local }) {
    const host = circle.host(url) || "This page";
    let place = host;
    try { if (local) place = new URL(url).host; } catch {}
    const is = (...names) => names.some((n) => code.startsWith(`ERR_${n}`));
    if (code === "CRASHED") return ["alert", "This page stopped working", "Your other tabs are fine. Try again to load it from the start."];
    if (is("INTERNET_DISCONNECTED") || (!navigator.onLine && !local && !is("FILE", "ACCESS"))) return ["offline", "You're offline", "This page opens by itself when you're connected again."];
    if (is("NAME")) return ["lost", `Circle can't find ${host}`, "The address may have a typo, or the site may be gone."];
    if (local && is("CONNECTION", "EMPTY_RESPONSE", "ADDRESS")) return ["alert", `Nothing answers at ${place}`, "If it's your own server, check that it's running."];
    if (is("CONNECTION", "TIMED_OUT", "ADDRESS", "EMPTY_RESPONSE", "SOCKET", "NETWORK")) return ["alert", `${host} isn't answering`, "The site may be down or busy. Try again in a moment."];
    if (is("PROXY", "TUNNEL")) return ["alert", "Your proxy isn't answering", "Check the proxy in your computer's network settings."];
    if (is("SSL", "BAD_SSL")) return ["lock", `${place} can't connect securely`, "Something is wrong with the site's secure connection, so Circle didn't open it."];
    if (is("TOO_MANY_REDIRECTS")) return ["alert", `${host} keeps sending you around`, "It never got to a page. Clearing this site's cookies often helps."];
    if (is("FILE_NOT_FOUND")) return ["file", url.startsWith("file:") ? "This file isn't here" : "This page isn't here", "It may have been moved, renamed or deleted."];
    if (is("ACCESS_DENIED")) return ["file", "Circle may not open this file", "Check who may read it."];
    if (is("BLOCKED_BY_CLIENT")) return ["alert", "An extension blocked this page", "You can turn extensions off under Extensions in the command bar."];
    if (is("BLOCKED")) return ["alert", `${host} was blocked`, "The site or your network doesn't allow opening it here."];
    if (is("CACHE_MISS")) return ["alert", "This page came from a form", "To see it again, the form has to be sent again."];
    return ["alert", `${host} didn't open`, "Something went wrong on the way. Try again in a moment."];
  }

  circle.render = (next) => {
    state = next;
    circle.setHue(state.private ? 268 : state.hue);
    document.body.classList.toggle("private", state.private);
    const [icon, title, help] = words(state);
    const meant = state.meant && navigator.onLine ? circle.host(state.meant) : "";
    main.querySelector("svg").innerHTML = ICONS[icon];
    main.querySelector("h1").textContent = title;
    main.querySelector("p").textContent = help;
    document.title = title;
    const again = `<button data-do="retry" class="${meant ? "" : "primary"}"${state.loading ? " disabled" : ""}>${state.loading ? "Trying…" : "Try again"}</button>`;
    // Drawn only when different, so a press isn't lost.
    circle.html(
      main.querySelector(".actions"),
      `${meant ? `<button data-do="meant" class="primary">Go to ${circle.esc(meant)}</button>` : ""}${again}${icon === "lost" && state.can_search ? '<button data-do="search">Search for it</button>' : ""}`,
    );
    main.querySelector("code").textContent = `${state.code}\n${state.url}`;
    main.hidden = false;
  };

  main.addEventListener("click", (event) => {
    const what = event.target.closest("[data-do]")?.dataset.do;
    if (what) circle.send({ cmd: `trouble_${what}`, tab });
  });
  // Back online: no need to ask.
  addEventListener("online", () => state && !state.loading && state.code !== "CRASHED" && circle.send({ cmd: "trouble_retry", tab }));
  addEventListener("offline", () => state && circle.render(state));

  circle.send({ cmd: "trouble_ready", tab });
})();
