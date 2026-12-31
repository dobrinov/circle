// The sidebar: navigation, favorites, the space's pinned and today tabs,
// spaces, downloads and notices.
(() => {
  const $ = (id) => document.getElementById(id);
  const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  const RESET_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
  const LOCK_ICON = '<svg class="lock" viewBox="0 0 12 12"><rect x="2.5" y="5.5" width="7" height="5" rx="1"/><path d="M4 5.5V4a2 2 0 0 1 4 0v1.5"/></svg>';
  const OPEN_LOCK_ICON = '<svg class="lock" viewBox="0 0 12 12"><rect x="2.5" y="5.5" width="7" height="5" rx="1"/><path d="M4 5.5V3.5a2 2 0 0 1 3.8-.9"/></svg>';

  let state = null;
  let pending = null;
  let busy = false; // dragging or renaming: defer re-renders
  let addressEdit = null; // the address being edited in place
  let lastToast = 0;

  const figures = new CSSStyleSheet();
  figures.replaceSync(agentFigure.css);
  document.adoptedStyleSheets.push(figures);

  const space = () => state.spaces[state.active_space];
  const spaceTabs = (s) => [...s.folders.flatMap((f) => f.tabs), ...s.pinned, ...s.tabs];
  const allTabs = () => [...state.favorites, ...state.spaces.flatMap(spaceTabs)];
  const CHEVRON = '<svg class="chev" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 4.5 3 3 3-3"/></svg>';
  const FOLDER_ICON = '<svg class="folder-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M1.75 4.25a1.5 1.5 0 0 1 1.5-1.5h3l1.5 1.75h5a1.5 1.5 0 0 1 1.5 1.5v5.75a1.5 1.5 0 0 1-1.5 1.5H3.25a1.5 1.5 0 0 1-1.5-1.5z"/></svg>';
  const tabById = (id) => allTabs().find((t) => t.id === id);

  circle.render = (next) => {
    if (busy) {
      pending = next;
      return;
    }
    state = next;
    draw();
  };

  function flushPending() {
    busy = false;
    if (pending) {
      const next = pending;
      pending = null;
      circle.render(next);
    }
  }

  function tabClasses(tab) {
    const classes = [];
    if (tab.id === state.active) classes.push("active");
    if (!tab.live) classes.push("unloaded");
    if (tab.moved) classes.push("moved");
    if (tab.agent != null) classes.push("agent");
    if (state.split && state.split.includes(tab.id)) classes.push("split");
    return classes.join(" ");
  }

  // Folders come as a flat list, each naming the folder it is in.
  const subfolders = (parent) => space().folders.filter((f) => f.parent === parent);
  const folderById = (id) => space().folders.find((f) => f.id === id);
  const folderCount = (folder) =>
    subfolders(folder.id).reduce((sum, f) => sum + folderCount(f), folder.tabs.length);
  // Outer folders first, each followed by what is inside it.
  const folderTree = (parent = null) => subfolders(parent).flatMap((f) => [f, ...folderTree(f.id)]);
  const folderPath = (folder) =>
    (folder.parent === null ? "" : `${folderPath(folderById(folder.parent))} › `) + folder.name;
  // The pair a pinned tab opens with in split view, if any.
  const savedSplit = (id) => space().splits.find((pair) => pair.tabs.includes(id));

  // Rows for a list of tabs. Two that are in split view together are one
  // item, laid out the way they open: side by side, or one above the other.
  function tabRows(tabs, section, folder) {
    const done = new Set();
    return tabs
      .map((tab) => {
        if (done.has(tab.id)) return "";
        const showing = state.split?.includes(tab.id) && { tabs: state.split, stacked: state.split_stacked };
        const pair = showing || savedSplit(tab.id);
        const both = pair ? pair.tabs.map(tabById) : [];
        if (both.length !== 2 || !both.every(Boolean)) return tabRow(tab, section, folder);
        // Tabs from two lists (say, one pinned and one from today) show as
        // one item where the first list is; favorites also keep their tile.
        const other = both.find((t) => t !== tab);
        const here = tabs.includes(other);
        if (!here && section === "today" && !state.favorites.includes(other)) return "";
        both.forEach((t) => done.add(t.id));
        const sectionOf = (t) => (tabs.includes(t) ? section : state.favorites.includes(t) ? "favorites" : "today");
        return `<div class="pair ${pair.stacked ? "stacked" : "side"}" data-id="${tab.id}">${both.map((t) => tabRow(t, sectionOf(t), tabs.includes(t) ? folder : null)).join("")}</div>`;
      })
      .join("");
  }

  function folderBlock(folder) {
    return `<div class="folder ${folder.collapsed ? "collapsed" : ""}" data-folder="${folder.id}">
      <div class="tab folder-head" data-folder-head="${folder.id}" draggable="true" title="${circle.esc(folder.name)}">
        ${CHEVRON}${FOLDER_ICON}<span class="title ellipsis">${circle.esc(folder.name)}</span><span class="count">${folderCount(folder) || ""}</span>
      </div>
      <div class="folder-body" data-folder-body="${folder.id}">${subfolders(folder.id).map(folderBlock).join("")}${tabRows(folder.tabs, "pinned", folder.id)}</div>
    </div>`;
  }

  // ----- Gmail and Calendar favorites ----------------------------------------

  let google = {}; // by signed-in account: { signed_in, mail, events, no_agenda }

  circle.google = (accounts) => {
    google = {};
    for (const [account, a] of Object.entries(accounts)) {
      google[account] = {
        signed_in: a.signed_in,
        no_agenda: a.no_agenda,
        mail: a.feed ? circle.googleMail(a.feed) : null,
        unread: a.unread, // from an open Gmail tab: fresher than the feed
        events: a.agenda ? circle.googleEvents(a.agenda) : null,
      };
    }
    if (state && !busy) draw();
  };

  // Which app a favorite is, with what is known about its account. Keep in
  // sync with `app_of` in google.rs.
  circle.googleApp = (tab) => {
    const m = /^https:\/\/(mail|calendar)\.google\.com\/(?:.*?\/u\/(\d+)\/)?/.exec(tab.home || tab.url);
    return m && { app: m[1], ...google[m[2] || 0] };
  };

  // What a favorite's tile shows.
  // Marks a tab an agent is using; the one it is in now pulses.
  function agentMark(tab) {
    if (tab.agent == null) return "";
    const label = tab.agent ? "An agent is working in this tab" : "An agent is using this tab";
    return `<span class="ai${tab.agent ? " now" : ""}" title="${label}">AI</span>`;
  }

  function favoriteFace(tab) {
    const info = circle.googleApp(tab);
    if (!info) return circle.icon(tab, 20);
    if (info.app === "mail") {
      const count = info.unread ?? info.mail?.count ?? 0;
      return `${circle.icon(tab, 20)}${count ? `<b class="unread" aria-label="${count} unread">${count > 99 ? "99+" : count}</b>` : ""}`;
    }
    // Google's icon shows the day it was saved on; draw today's.
    const now = new Date();
    const next = circle.upcoming(info.events || [], now).find((e) => !e.allDay);
    const soon = next && next.start.toDateString() === now.toDateString() ? next : null;
    return `<span class="cal-icon icon" aria-hidden="true">${now.getDate()}</span>${
      soon ? `<span class="next"><b class="ellipsis">${circle.esc(soon.title)}</b><span class="ellipsis">${circle.until(soon.start, now)}</span></span>` : ""
    }`;
  }

  function favoriteCard(tab) {
    const info = circle.googleApp(tab);
    const row = (url, main, side) =>
      `<button data-open="${circle.esc(url)}"><b class="ellipsis">${circle.esc(main)}</b><span class="ellipsis">${circle.esc(side)}</span></button>`;
    const note = (text) => `<p>${text}</p>`;
    if (info.signed_in === false) return note("Sign in to Google here to see what's new.");
    if (info.app === "mail") {
      if (!info.mail) return "";
      const count = info.unread ?? info.mail.count;
      if (!count) return `<h4>Gmail</h4>${note("No unread mail.")}`;
      return `<h4>${count} unread</h4>${info.mail.messages.slice(0, Math.min(5, count)).map((m) => row(m.url, m.from, m.subject)).join("")}`;
    }
    if (info.no_agenda) return `<h4>Calendar</h4>${note("Google doesn't share this calendar's events with Circle.")}`;
    if (!info.events) return "";
    const now = new Date();
    const events = circle.upcoming(info.events, now).slice(0, 5);
    if (!events.length) return `<h4>Calendar</h4>${note("Nothing coming up.")}`;
    let day = "";
    return events
      .map((e) => {
        const name = circle.dayName(e.start, now);
        const head = name === day ? "" : `<h4>${circle.esc(name)}</h4>`;
        day = name;
        return head + row(e.url, e.title, e.allDay ? "All day" : circle.clock(e.start));
      })
      .join("");
  }

  const favCard = $("fav-card");
  let cardTimer = null;
  const hideCard = () => {
    clearTimeout(cardTimer);
    favCard.classList.remove("open");
  };
  function showCard(el) {
    const tab = state.favorites.find((t) => t.id === Number(el.dataset.id));
    const html = tab && el.isConnected && !busy ? favoriteCard(tab) : "";
    if (!html) return hideCard();
    favCard.innerHTML = html;
    favCard.dataset.tab = tab.id;
    favCard.style.top = `${el.getBoundingClientRect().bottom + 6}px`;
    favCard.classList.add("open");
  }
  document.addEventListener("mouseover", (event) => {
    if (event.target.closest("#fav-card")) return clearTimeout(cardTimer);
    const el = event.target.closest(".fav");
    clearTimeout(cardTimer);
    const open = favCard.classList.contains("open");
    // Leaving takes a moment to register, so the pointer can reach the card.
    cardTimer = el ? setTimeout(() => showCard(el), open ? 60 : 350) : setTimeout(hideCard, 180);
  });
  document.documentElement.addEventListener("mouseleave", hideCard);
  for (const type of ["mousedown", "contextmenu", "dragstart"]) {
    document.addEventListener(type, (e) => e.target.closest("#fav-card") || hideCard());
  }
  favCard.addEventListener("click", (event) => {
    const url = event.target.closest("[data-open]")?.dataset.open;
    const id = Number(favCard.dataset.tab);
    circle.send(url ? { cmd: "open_in_favorite", id, url } : { cmd: "activate", id });
    hideCard();
  });
  // "in 12 min" counts down.
  setInterval(() => state && !busy && draw(), 30000);

  // The format chosen in the recording controls.
  let recordFormat = "video";

  const UNSPLIT_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M12 4v16"/></svg>';
  const ASKS = '<span class="asks" title="This page has a question for you" aria-label="This page has a question for you"></span>';
  const DEV_BADGE = '<span class="dev" title="Running on this computer">DEV</span>';

  function tabRow(tab, section, folder) {
    const leading = tab.loading && tab.live ? '<span class="spinner"></span>' : circle.icon(tab);
    const unsplit = savedSplit(tab.id) || (state.split && state.split.includes(tab.id))
      ? `<button class="x" data-unsplit="${tab.id}" title="Separate split view">${UNSPLIT_ICON}</button>`
      : "";
    const reset = section === "pinned" ? `<button class="x reset" data-reset="${tab.id}" title="Back to pinned page">${RESET_ICON}</button>` : "";
    const closeTitle = section === "today" ? "Close" : "Unload";
    const tip = tab.renamed ? `${circle.title(tab)}\n${tab.page_title || ""}\n${tab.url}` : `${circle.title(tab)}\n${tab.url}`;
    return `<div class="tab ${tabClasses(tab)}" draggable="true" data-id="${tab.id}" data-section="${section}"${folder ? ` data-in-folder="${folder}"` : ""} title="${circle.esc(tip)}">
      ${leading}<span class="title ellipsis">${circle.esc(circle.shortTitle(tab))}</span>
      ${tab.asks && tab.id !== state.active ? ASKS : ""}${agentMark(tab)}${circle.isLocal(tab.url) ? DEV_BADGE : ""}${unsplit}${reset}<button class="x" data-close="${tab.id}" title="${closeTitle}">${X_ICON}</button>
    </div>`;
  }

  // The same page also runs as the sidebar that peeks out over the page
  // while the real one is collapsed (loaded with ?peek).
  const isPeek = new URLSearchParams(location.search).has("peek");
  if (isPeek) document.body.classList.add("peek");

  circle.animate = (open) => {
    if (!isPeek) document.body.classList.toggle("collapsed", !open);
  };

  function draw() {
    document.body.classList.add(state.platform);
    document.body.style.width = `${state.sidebar_width}px`;
    document.body.style.setProperty("--width", `${state.sidebar_width}px`);
    if (!isPeek) document.body.classList.toggle("collapsed", !state.sidebar_visible);
    document.body.classList.toggle("dimmed", !!state.palette?.backdrop);
    if (isPeek) {
      document.body.classList.toggle("local-frame", circle.isLocal(state.nav.url || ""));
      // The native stripes start at the frame's bottom edge; line up with them.
      document.body.style.setProperty("--stripe-shift", `${innerHeight % 12}px`);
    }
    const current = space();
    circle.setHue(current.hue);

    // Navigation
    $("back").disabled = !state.nav.back;
    $("forward").disabled = !state.nav.forward;
    const url = state.nav.url || "";
    const secure = url.startsWith("https://");
    // Local dev servers show their port, which tells them apart.
    const local = circle.isLocal(url);
    const shown = local ? new URL(url).host : circle.host(url);
    // The site, then the rest of the address, muted.
    let path = "";
    try {
      const parsed = new URL(url);
      if (/^https?:$/.test(parsed.protocol)) path = (parsed.pathname + parsed.search).replace(/\/$/, "");
    } catch {}
    // Moving to another tab ends an edit of this one's address.
    if (addressEdit && addressEdit.tab !== state.active) addressEdit.end();
    if (!addressEdit) circle.html($("url"), url
      ? `${/^https?:/.test(url) ? `<button data-site-info title="About this site" aria-label="About this site">${secure ? LOCK_ICON : OPEN_LOCK_ICON}</button>` : ""}<span class="text ellipsis">${circle.esc(shown)}<span class="path">${circle.esc(path)}</span></span>${local ? DEV_BADGE : ""}`
      : '<span class="text ellipsis" style="color:var(--muted)">Search or enter address</span>');

    drawExtensions();

    // An agent is driving the browser.
    const agent = state.agent;
    const says = {
      here: ["Agent in control", agent.did || ""],
      waiting: ["Your turn", "The agent goes on when you're done"],
      elsewhere: ["Agent at work", [agent.did, agent.tab && `In “${agent.tab}”`].filter(Boolean).join(". ")],
      review: ["Ready for review", `“${agent.review}”, ${agent.review_files === 1 ? "1 file" : `${agent.review_files} files`}`],
      paused: ["On hold", "It checks what you did when you continue"],
    }[agent.state] || ["Agent in control", ""];
    if (agent.state !== "review") reviewLater = null;
    const hold = '<button data-agent="pause_agent" title="Do something yourself first: the agent waits until you press Continue">Hold</button>';
    const agentButtons = {
      waiting: `<button data-agent="continue_agent" title="You're done: let the agent go on">Continue</button>${hold}`,
      review: `<button data-agent="show_review" title="Go to the changes">Review changes</button>${reviewLater === agent.review ? "" : '<button data-review-later title="The agent waits. This stays one click away">Later</button>'}`,
      paused: '<button data-agent="continue_agent" title="Let the agent go on, and hear what you did in its tabs">Continue</button>',
    }[agent.state] || hold;
    if (agent.task && (agent.state === "here" || agent.state === "elsewhere")) {
      [says[0], says[1]] = [agent.task.title, agent.task.step];
    }
    const figure = agent.pointer && ["elsewhere", "waiting", "paused", "review"].includes(agent.state);
    // What needs the person stands out; the rest is quiet.
    $("agent").classList.toggle("you", agent.state === "waiting" || agent.state === "review");
    const text = `<b class="ellipsis" title="${circle.esc(says[0])}">${circle.esc(says[0])}</b>${says[1] ? `<small>${circle.esc(says[1])}</small>` : ""}`;
    const stop = agent.state === "review" && reviewLater !== agent.review ? "" : `<button data-agent="stop_agent" title="${agent.task ? "End this task" : "Turn off agent control"}">Stop</button>`;
    circle.html($("agent"), agent.enabled && agent.active
      ? `${figure ? `<span class="bot">${agentFigure.svg({ waiting: "wait", paused: "rest", review: "read" }[agent.state] || "think")}</span>` : `<span class="pulse ${circle.esc(agent.state)}"></span>`}${agent.state === "elsewhere" ? `<button class="grow go" data-agent="show_agent_tab" title="Go to the agent's tab">${text}</button>` : `<span class="grow">${text}</span>`}<span class="buttons">${agentButtons}${stop}</span>`
      : "");

    // What came of the last task.
    const done = state.task;
    circle.html($("task"), done
      ? `<b class="ellipsis" title="${circle.esc(done.title)}">${done.ok ? "Done" : done.text === "Stopped." ? "Stopped" : "It didn't work"}</b><button class="x" data-agent="dismiss_task" title="Close" aria-label="Close">${X_ICON}</button><p>${circle.esc(done.text === "Stopped." ? done.title : done.text)}</p><span class="buttons">${done.text === "Stopped." ? "" : '<button data-agent="read_answer">Read the answer</button>'}${done.reply ? '<button data-agent="reply_task">Reply</button>' : ""}</span>`
      : "");

    // A recording in progress, with its running time.
    // A bug report being recorded.
    const bugBox = $("bugrec");
    if (!state.bug_report) {
      bugBox.innerHTML = "";
      clearInterval(bugBox.timer);
      bugBox.timer = null;
    } else if (!bugBox.timer) {
      bugBox.innerHTML = `<span class="dot"></span><span class="grow"><b>Bug report</b> <time></time></span><button data-bug-stop title="Stop and write the report">Done</button>`;
      const since = state.bug_report.since;
      const tick = () => {
        const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
        bugBox.querySelector("time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      };
      tick();
      bugBox.timer = setInterval(tick, 500);
    }

    const rec = state.recording;
    const recBox = $("recording");
    const prompt = !rec && state.record_prompt;
    recBox.classList.toggle("prompt", !!prompt);
    if (prompt) {
      // The controls: nothing records until Start is pressed.
      clearInterval(recBox.timer);
      recBox.timer = null;
      if (recBox.dataset.shown !== "prompt") {
        recordFormat = prompt.format;
        recBox.dataset.shown = "prompt";
      }
      recBox.innerHTML = `<div class="rec-head"><span class="grow">Record this tab</span>
          <button class="rec-cancel" data-record-cancel title="Cancel" aria-label="Cancel">${X_ICON}</button></div>
        ${prompt.tab ? `<div class="rec-tab ellipsis">${circle.esc(prompt.tab)}</div>` : ""}
        <div class="seg rec-format" role="radiogroup" aria-label="Format">
          <button role="radio" data-record-format="video" class="${recordFormat === "video" ? "on" : ""}" aria-checked="${recordFormat === "video"}">Video</button>
          <button role="radio" data-record-format="gif" class="${recordFormat === "gif" ? "on" : ""}" aria-checked="${recordFormat === "gif"}">GIF</button>
        </div>
        <div class="rec-marks">
          <button data-record-mark="clicks" aria-pressed="${!!prompt.clicks}" title="Show the pointer and clicks in the recording">Clicks</button>
          <button data-record-mark="keys" aria-pressed="${!!prompt.keys}" title="Show the keys you press in the recording">Keys</button>
        </div>
        <button class="rec-start" data-record-start><span class="dot"></span>Start recording</button>`;
    } else if (!rec || rec.saving) {
      recBox.dataset.shown = "";
      clearInterval(recBox.timer);
      recBox.timer = null;
      recBox.innerHTML = rec
        ? `<span class="spinner"></span><span class="grow">Saving ${rec.format === "gif" ? "GIF" : "video"}…</span>`
        : "";
    } else if (!recBox.timer) {
      recBox.dataset.shown = "";
      const label = rec.format === "gif" ? "Recording GIF" : "Recording";
      recBox.innerHTML = `<span class="dot"></span><span class="grow"><b>${label}</b> <time></time></span><button data-record-stop title="Stop and save to Downloads">Stop</button>`;
      const tick = () => {
        const s = Math.max(0, Math.floor((Date.now() - rec.since) / 1000));
        recBox.querySelector("time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      };
      tick();
      recBox.timer = setInterval(tick, 500);
    }

    // Favorites
    const favs = $("favorites");
    favs.classList.toggle("empty", state.favorites.length === 0);
    circle.html(favs, state.favorites.length
      ? state.favorites
          .map(
            (t) => `<div class="fav ${tabClasses(t)}" draggable="true" data-id="${t.id}" data-section="favorites" ${circle.googleApp(t) ? `aria-label="${circle.esc(circle.title(t))}"` : `title="${circle.esc(circle.title(t))}"`}>${favoriteFace(t)}${agentMark(t)}</div>`,
          )
          .join("")
      : "");

    // Space
    document.body.classList.toggle("private", !!current.private);
    $("space-title").innerHTML = current.private
      ? `<span class="private-emoji" aria-hidden="true">🙈</span><span class="grow">Fap mode</span>
         <button class="end-private" data-end-private title="Close every tab here and forget them (⇧⌘.)">End</button>`
      : `${current.icon ? `<span>${circle.esc(current.icon)}</span>` : '<span class="space-mark" aria-hidden="true"></span>'}
      <span class="grow ellipsis" id="space-name" title="Double-click to rename">${circle.esc(current.name)}</span>
      <button class="muted-btn" data-space-menu="${current.id}">•••</button>`;
    $("private-note").hidden = !current.private;

    circle.html(
      $("pinned"),
      subfolders(null).map(folderBlock).join("") + tabRows(current.pinned, "pinned"),
    );
    const today = tabRows(current.tabs, "today");
    circle.html($("today"), today);
    // Labels only where there is something to label.
    $("pinned-label").hidden = !current.pinned.length && !current.folders.length;
    $("today-label").hidden = !current.tabs.length;
    $("new-tab-key").textContent = state.platform === "macos" ? "⌘T" : "Ctrl+T";

    drawUndo();
    drawTips();
    drawDownloads();
    $("new-tab").classList.toggle("active", false);

    renderLibrary();

    // A new version of Circle.
    const update = state.update?.status;
    const card = (line, action = "") =>
      `<span class="mark" aria-hidden="true"></span><span class="grow"><b>Circle ${circle.esc(update.version)}</b><span class="line">${line}</span></span>${action}`;
    $("update").innerHTML =
      update?.status === "ready"
        ? card("Restart to finish updating", `<button data-update-restart title="Restart Circle to finish updating">Restart</button>`)
        : update?.status === "downloading"
          ? card(`Downloading… ${update.percent}%<span class="bar"><i style="width:${update.percent}%"></i></span>`)
          : update?.status === "available" && update.installable
            ? card("A new version is out", `<button data-update-install>Update</button>`)
            : update?.status === "available"
              ? card("Download it to update", `<button data-update-page="${circle.esc(update.url)}">Download</button>`)
              : "";

    arrangeTray();

    // Spaces
    $("spaces").innerHTML = state.spaces
      .map(
        (s, i) => `<button class="space-dot ${i === state.active_space ? "active" : ""} ${s.private ? "private-dot" : ""}" style="--dot: hsl(${s.hue} 55% 58%)" data-space="${s.id}" title="${s.private ? "Fap mode" : `${circle.esc(s.name)} (⌃${i + 1})`}">${
          s.private ? '<span class="private-emoji" aria-hidden="true">🙈</span>' : s.icon ? circle.esc(s.icon) : "<i></i>"
        }</button>`,
      )
      .join("");

    // Toast
    if (state.toast && state.toast.nonce !== lastToast) {
      lastToast = state.toast.nonce;
      const toast = $("toast");
      toast.textContent = state.toast.text;
      toast.classList.add("show");
      clearTimeout(toast.timer);
      toast.timer = setTimeout(() => toast.classList.remove("show"), 1600);
    }
  }

  // ----- clicks ------------------------------------------------------------

  // While dimmed behind the command bar, a click only closes it.
  document.addEventListener(
    "mousedown",
    (event) => {
      if (!document.body.classList.contains("dimmed")) return;
      event.preventDefault();
      event.stopPropagation();
      circle.send({ cmd: "close_palette" });
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      if (document.body.classList.contains("dimmed")) event.stopPropagation();
    },
    true,
  );

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-review-later]")) {
      reviewLater = state.agent.review;
      trayOpen = false;
      return circle.render(state);
    }
    const agentButton = event.target.closest("[data-agent]");
    if (agentButton) return circle.action(agentButton.dataset.agent);
    if (event.target.closest("[data-end-private]")) return circle.action("end_private");
    if (event.target.closest("[data-clear-today]")) return circle.action("clear_today");
    if (event.target.closest("#dlprog")) return $("library-btn").click();
    if (event.target.closest("[data-update-restart]")) return circle.action("restart_to_update");
    if (event.target.closest("[data-update-install]")) return circle.action("check_for_updates");
    const updatePage = event.target.closest("[data-update-page]");
    if (updatePage) return circle.send({ cmd: "navigate", input: updatePage.dataset.updatePage, new_tab: true });
    if (event.target.closest("[data-record-stop]")) return circle.action("stop_recording");
    if (event.target.closest("[data-record-cancel]")) return circle.action("cancel_recording");
    if (event.target.closest("[data-record-start]")) return circle.action({ start_recording: recordFormat });
    const mark = event.target.closest("[data-record-mark]");
    if (mark) {
      return circle.send({ cmd: "settings", [`recording_${mark.dataset.recordMark}`]: mark.getAttribute("aria-pressed") !== "true" });
    }
    const format = event.target.closest("[data-record-format]");
    if (format) {
      recordFormat = format.dataset.recordFormat;
      for (const b of document.querySelectorAll("[data-record-format]")) {
        b.classList.toggle("on", b === format);
        b.setAttribute("aria-checked", String(b === format));
      }
      return;
    }
    if (event.target.closest("[data-bug-stop]")) return circle.send({ cmd: "bug_report_stop" });
    const unsplit = event.target.closest("[data-unsplit]");
    if (unsplit) return circle.send({ cmd: "unsplit", id: Number(unsplit.dataset.unsplit) });
    const retry = event.target.closest("[data-retry]");
    if (retry) return circle.send({ cmd: "retry_download", id: Number(retry.dataset.retry) });
    const target = event.target.closest("[data-close],[data-reset],[data-space],[data-space-menu],[data-download],.tab,.fav");
    hideMenu();
    if (!target) return;
    const d = target.dataset;
    if (d.close) return circle.send({ cmd: "close", id: Number(d.close) });
    if (d.reset) return circle.send({ cmd: "reset", id: Number(d.reset) });
    if (d.space) return circle.send({ cmd: "switch_space", id: Number(d.space) });
    if (d.spaceMenu) return showSpaceMenu(event);
    if (d.download) return circle.send({ cmd: "reveal_download", id: Number(d.download) });
    if (d.folderHead) return circle.send({ cmd: "toggle_folder", id: Number(d.folderHead) });
    if (target.id === "new-tab") return circle.action({ open_palette: "new_tab" });
    if (d.id) return circle.send({ cmd: "activate", id: Number(d.id) });
  });

  // Middle-click closes, like tab strips everywhere.
  document.addEventListener("auxclick", (event) => {
    const tab = event.target.closest(".tab[data-id]");
    if (event.button === 1 && tab) circle.send({ cmd: "close", id: Number(tab.dataset.id) });
  });

  $("toggle").onclick = () => circle.action("toggle_sidebar");
  $("back").onclick = () => circle.action("back");
  $("forward").onclick = () => circle.action("forward");
  $("reload").onclick = () => circle.action(state?.nav.loading ? "stop" : "reload");
  $("url").onclick = (event) => {
    if (addressEdit) return;
    if (!event.target.closest("[data-site-info]")) return editAddress();
    event.stopPropagation();
    if (menu.classList.contains("open") && menu.classList.contains("site")) return hideMenu();
    circle.send({ cmd: "site_info", peek: isPeek });
  };

  // Turns the address into a text field. Enter goes there (⌘ or Ctrl: in a new
  // tab); Escape or leaving the field puts the address back.
  function editAddress() {
    const box = $("url");
    const input = document.createElement("input");
    input.spellcheck = false;
    input.autocomplete = "off";
    input.placeholder = "Search or enter address";
    input.setAttribute("aria-label", "Address");
    const url = state?.nav.url || "";
    input.value = url.startsWith("circle://ui/") ? circle.host(url) : url;
    const edit = {
      tab: state?.active,
      end() {
        if (addressEdit !== edit) return;
        addressEdit = null;
        box.classList.remove("editing");
        input.onblur = null;
        input.remove();
        box.circleHtml = null;
        if (isPeek) closePeekIn(350);
      },
    };
    const finish = () => {
      edit.end();
      draw();
    };
    addressEdit = edit;
    box.classList.add("editing");
    box.replaceChildren(input);
    input.focus();
    input.select();
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Escape") {
        finish();
        circle.send({ cmd: "focus_page" });
      } else if (e.key === "Enter") {
        const text = input.value.trim();
        finish();
        circle.send(text ? { cmd: "navigate", input: text, new_tab: e.metaKey || e.ctrlKey } : { cmd: "focus_page" });
      }
    };
    input.oncontextmenu = (e) => e.stopPropagation();
    input.onblur = finish;
  }

  // The card under the padlock: what the site may use, the page's size, and
  // its certificate.
  const MAY_USE = {
    camera: "Camera",
    microphone: "Microphone",
    "your screen": "Your screen",
    "your location": "Your location",
    notifications: "Notifications",
    "the clipboard": "What you copied",
    "MIDI devices": "MIDI devices",
    "multiple downloads": "Several downloads",
    "storage access": "Cookies on other sites",
    "window management": "Window management",
  };
  const ANSWERS = { allowed: "Allowed", blocked: "Blocked", once: "Allowed this time" };
  let certificateOpen = false;
  circle.siteInfo = (info) => {
    if (!menu.classList.contains("open") || !menu.classList.contains("site")) certificateOpen = false;
    const cert = info.certificate;
    const date = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    const who = (p) => [p?.name, p?.organization].filter((name, i, all) => name && all.indexOf(name) === i).map(circle.esc).join("<br>");
    const rows = cert
      ? [["Issued to", who(cert.subject)], ["Issued by", who(cert.issuer)], ["Valid", `${date(cert.from)} – ${date(cert.until)}`], ["Encryption", info.version]]
      : [];
    menu.className = "site";
    menu.innerHTML =
      `<div class="head">${circle.esc(circle.host(state?.nav.url || "") || "This page")}</div>` +
      `<div class="connection">${info.secure ? "The connection is secure" : circle.isLocal(state?.nav.url) ? "Runs on this computer" : "The connection isn’t secure"}</div>` +
      (info.problem ? `<div class="problem">${circle.esc(info.problem)}</div>` : "") +
      info.answers
        .map((a, i) => `<div class="answer"><span class="grow">${a.app ? `Opens ${circle.esc(a.app)} links` : circle.esc(MAY_USE[a.name] || a.name)}<small>${ANSWERS[a.answer]}</small></span><button data-forget="${i}">Ask again</button></div>`)
        .join("") +
      `<div class="answer"><span class="grow">Page size</span><button data-size="-1" aria-label="Smaller">−</button><button data-size="0" title="Back to 100%" aria-label="Page size ${info.zoom}%, back to 100%">${info.zoom}%</button><button data-size="1" aria-label="Bigger">+</button></div>` +
      (cert ? `<hr><button data-details aria-expanded="${certificateOpen}">Certificate</button>` : "") +
      `<dl${certificateOpen ? "" : " hidden"}>${rows.filter(([, value]) => value).map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join("")}</dl>` +
      (cert && info.viewer && certificateOpen ? "<button data-certificate>Show certificate</button>" : "");
    menu.classList.add("open");
    const r = $("url").getBoundingClientRect();
    menu.style.left = `${r.left}px`;
    menu.style.top = `${r.bottom + 4}px`;
    menu.onclick = (e) => {
      e.stopPropagation();
      const refresh = () => circle.send({ cmd: "site_info", peek: isPeek });
      const size = e.target.closest("[data-size]")?.dataset.size;
      if (size) {
        circle.action({ zoom: Number(size) });
        return refresh();
      }
      const forget = info.answers[e.target.closest("[data-forget]")?.dataset.forget];
      if (forget) {
        circle.send({ cmd: "site_forget", key: forget.key, mask: forget.mask });
        return refresh();
      }
      if (e.target.closest("[data-details]")) {
        certificateOpen = !certificateOpen;
        return circle.siteInfo(info);
      }
      if (!e.target.closest("[data-certificate]")) return;
      hideMenu();
      circle.send({ cmd: "show_certificate" });
    };
  };

  // ----- the extensions button ------------------------------------------------

  const PUZZLE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 2.5h3v2a1.25 1.25 0 0 0 2.5 0h1.5v3.5h-1.5a1.25 1.25 0 0 0 0 2.5h1.5v3h-3.5v-1.5a1.25 1.25 0 0 0-2.5 0v1.5H2.5v-3.5h1.5a1.25 1.25 0 0 0 0-2.5H2.5V4.5h4z"/></svg>';
  const extIcon = (e) => `<img src="circle://ui/ext-icon/${circle.esc(e.id)}" alt="">`;
  const isOn = (e) => e.enabled && e.running;
  function drawExtensions() {
    // Null in fap mode, where extensions don't run.
    const list = state.extensions;
    circle.html(
      $("exts"),
      list ? `<button class="${list.some((e) => e.open) ? "open" : ""}" title="Extensions" aria-label="Extensions">${PUZZLE}</button>` : "",
    );
  }
  const openExtension = (id, anchor) => {
    const r = anchor.getBoundingClientRect();
    circle.send({ cmd: "ext_open", id, x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), peek: isPeek });
  };
  // The popover: an icon for every extension, or (with `id`) what can be done
  // with one.
  function showExtensionMenu(button, id = null, confirmRemove = false) {
    const list = state.extensions || [];
    const one = list.find((e) => e.id === id);
    const item = (action, text) => `<button data-ext-do="${action}">${text}</button>`;
    const status = (e) => (e.enabled && !e.running ? "Not running" : e.updated ? "Reload to update" : e.restart ? "Off after restart" : e.enabled ? "" : "Off");
    menu.className = "exts";
    if (one) {
      const note = [one.version, status(one)].filter(Boolean).map(circle.esc).join(" · ");
      menu.innerHTML =
        `<div class="label">${circle.esc(one.name)}${note ? ` · ${note}` : ""}</div>` +
        (isOn(one) && one.popup ? item("open", "Open") : "") +
        (one.options && isOn(one) ? item("options", "Options…") : "") +
        (one.enabled ? item("reload", "Reload") : "") +
        item("enable", one.enabled ? "Turn Off" : "Turn On") +
        (one.restart ? item("restart", "Restart Circle to Finish") : "") +
        "<hr>" +
        item("remove", confirmRemove ? "Click Again to Remove" : "Remove…") +
        "<hr>" +
        item("back", "All Extensions");
    } else {
      menu.innerHTML =
        (list.length
          ? `<div class="ext-grid">${list
              .map((e) => {
                const label = circle.esc([e.name, status(e)].filter(Boolean).join(" · "));
                return `<button class="${isOn(e) ? "" : "off"}" data-ext="${circle.esc(e.id)}" title="${label}" aria-label="${label}">${extIcon(e)}</button>`;
              })
              .join("")}</div>`
          : '<div class="label">No extensions yet</div>') +
        "<hr>" +
        item("settings", "Manage Extensions");
    }
    menu.classList.add("open");
    const r = button.getBoundingClientRect();
    menu.style.left = `${Math.max(6, Math.min(r.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 6))}px`;
    menu.style.top = `${r.bottom + 4}px`;
    menu.onclick = (e) => {
      e.stopPropagation();
      const tile = e.target.closest("[data-ext]")?.dataset.ext;
      if (tile) {
        if (!isOn(list.find((x) => x.id === tile))) return showExtensionMenu(button, tile);
        hideMenu();
        return openExtension(tile, button);
      }
      const action = e.target.closest("[data-ext-do]")?.dataset.extDo;
      if (!action) return;
      if (action === "back") return showExtensionMenu(button);
      if (action === "remove" && !confirmRemove) return showExtensionMenu(button, id, true);
      hideMenu();
      switch (action) {
        case "open": return openExtension(id, button);
        case "options": return circle.send({ cmd: "ext_options", id });
        case "reload": return circle.send({ cmd: "ext_reload", id });
        case "enable": return circle.send({ cmd: "ext_enable", id, on: !one.enabled });
        case "remove": return circle.send({ cmd: "ext_remove", id });
        case "restart": return circle.action("restart");
        case "settings": return circle.send({ cmd: "ext_manage" });
      }
    };
  }
  $("exts").addEventListener("click", (event) => {
    event.stopPropagation();
    const button = event.target.closest("button");
    if (!button) return;
    if (menu.classList.contains("open") && menu.classList.contains("exts")) return hideMenu();
    showExtensionMenu(button);
  });
  // An extension without an icon gets the puzzle piece.
  $("menu").addEventListener("error", (event) => {
    if (event.target.matches('img[src^="circle://ui/ext-icon/"]')) event.target.outerHTML = PUZZLE;
  }, true);
  $("menu").addEventListener("contextmenu", (event) => {
    const tile = event.target.closest("[data-ext]");
    if (!tile) return;
    event.preventDefault();
    event.stopPropagation();
    showExtensionMenu($("exts").firstElementChild, tile.dataset.ext);
  });

  // ----- the first tips -----------------------------------------------------------

  // Each ticks itself off once it was done, however it was done.
  function drawTips() {
    const done = state.tips;
    $("tips").hidden = done == null || state.spaces[state.active_space].private;
    if ($("tips").hidden) return;
    const mac = state.platform === "macos";
    const tips = [
      ["Find anything", mac ? "⌘K" : "Ctrl+K"],
      ["Pin a tab you need daily", mac ? "⌘D" : "Ctrl+D"],
      ["Put two pages side by side", mac ? "⌘⇧=" : "Ctrl+Shift+="],
    ];
    const row = ([text, keys], i) => {
      const is = !!(done & (1 << i));
      return `<div class="${is ? "done" : ""}"><i role="img" aria-label="${is ? "Done" : "Not done yet"}"><svg viewBox="0 0 16 16"><path d="m3 8.5 3.2 3.2L13 5" /></svg></i><span>${text}</span><small>${keys}</small></div>`;
    };
    circle.html($("tips"), `<header><span>${done === 7 ? "You know your way around" : "Getting to know Circle"}</span><button aria-label="Close these tips" title="Close these tips">×</button></header>${tips.map(row).join("")}`);
  }
  $("tips").addEventListener("click", (event) => {
    if (event.target.closest("button")) circle.send({ cmd: "close_tips" });
  });

  // ----- undo and the tray ------------------------------------------------------

  const UNDO_MS = 10000;
  let undoShown = null; // the offer last drawn, by its number
  let undoTimer = null;

  // Offered for a few seconds; the command bar has it for longer.
  function drawUndo() {
    const undo = state.undo;
    const bar = $("undo");
    if (!undo) {
      bar.hidden = true;
      return;
    }
    if (undo.nonce === undoShown) return;
    undoShown = undo.nonce;
    bar.innerHTML = `<span class="grow ellipsis" title="${circle.esc(undo.text)}">${circle.esc(undo.text)}</span><button>Undo</button>`;
    bar.hidden = false;
    hideUndoLater();
  }
  function hideUndoLater() {
    clearTimeout(undoTimer);
    undoTimer = setTimeout(() => ($("undo").hidden = true), UNDO_MS);
  }
  $("undo").addEventListener("mouseenter", () => clearTimeout(undoTimer));
  $("undo").addEventListener("mouseleave", hideUndoLater);
  $("undo").addEventListener("click", (event) => {
    if (!event.target.closest("button")) return;
    $("undo").hidden = true;
    circle.action("undo");
  });

  // One notice at a time, the one that needs the person first, so the tabs
  // keep their room. A line under it names the others and shows them.
  let trayOpen = false;
  // The review the person put off: it waits behind that line.
  let reviewLater = null;
  const NOTICES = [
    ["recording", "Recording", () => state.record_prompt && !state.recording],
    ["agent", "Agent", () => ["waiting", "review", "paused"].includes(state.agent.state) && !putOff("agent")],
    ["recording", "Recording", () => true],
    ["bugrec", "Bug report", () => true],
    ["task", "Answer", () => true],
    ["agent", "Agent", () => true],
    ["dlprog", "Download", () => true],
    ["update", "Update", () => true],
  ];
  const putOff = (id) => id === "agent" && state.agent.state === "review" && reviewLater === state.agent.review;
  function arrangeTray() {
    const shown = new Map();
    for (const [id, name, when] of NOTICES) if ($(id).firstChild && !shown.has(id) && when()) shown.set(id, name);
    const first = [...shown.keys()].find((id) => !putOff(id));
    const rest = [...shown.keys()].filter((id) => id !== first);
    if (putOff("agent") && shown.has("agent")) shown.set("agent", "Review");
    if (!rest.length) trayOpen = false;
    for (const id of shown.keys()) $(id).classList.toggle("tucked", id !== first && !trayOpen);
    const more = $("tray-more");
    more.hidden = !rest.length;
    more.setAttribute("aria-expanded", String(trayOpen));
    more.classList.toggle("live", !trayOpen && rest.includes("recording"));
    more.textContent = trayOpen ? (first ? "Show only one" : "Hide") : `${first ? "Also" : "Later"}: ${rest.map((id) => shown.get(id).toLowerCase()).join(", ")}`;
  }
  $("tray-more").addEventListener("click", () => {
    trayOpen = !trayOpen;
    arrangeTray();
  });

  // ----- downloads: the tray card and the file dropping into its button -------

  const DOWN_ICON = '<path d="M8 2.5v7m0 0L5 6.5m3 3 3-3"/><path d="M2.5 10v1.5a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2V10"/>';
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  // Each download's last known phase, to tell what just started or ended.
  let phases = null;
  // The download that just ended, which keeps its card for a few seconds.
  let ended = null;
  let endedTimer = null;

  function drawDownloads() {
    const downloads = state.downloads || [];
    const phase = (d) => (d.failed ? "failed" : d.complete ? "done" : "active");
    // The first render only remembers what's there.
    const before = phases || new Map(downloads.map((d) => [d.id, phase(d)]));
    phases = new Map(downloads.map((d) => [d.id, phase(d)]));
    const started = downloads.filter((d) => !before.has(d.id) && !d.failed);
    const justEnded = downloads.find((d) => phase(d) !== "active" && before.get(d.id) !== phase(d));
    if (justEnded) {
      ended = justEnded.id;
      clearTimeout(endedTimer);
      endedTimer = setTimeout(() => {
        ended = null;
        drawDownloads();
      }, 6000);
    }

    const active = downloads.find((d) => phase(d) === "active");
    const shown = active || downloads.find((d) => d.id === ended);
    let card = "";
    if (shown) {
      const name = `<b class="ellipsis">${circle.esc(shown.name)}</b>`;
      const icon = (path) => `<svg class="state" viewBox="0 0 16 16" aria-hidden="true">${path}</svg>`;
      if (active) {
        card = `${icon(DOWN_ICON)}<span class="grow"><span style="display:flex;gap:6px">${name}<span class="meta">${Math.max(shown.percent, 0)}%</span></span><div class="bar"><i style="width:${Math.max(shown.percent, 2)}%"></i></div></span>`;
      } else {
        const line = shown.canceled ? "Canceled" : shown.failed ? "Didn't finish" : "Saved to Downloads";
        card = `${icon(shown.failed ? '<path d="m4 4 8 8M12 4l-8 8"/>' : '<path d="m3 8.5 3.5 3.5L13 4.5"/>')}<span class="grow" style="display:grid">${name}<span class="meta">${line}</span></span>${
          shown.failed ? (shown.retry ? `<button data-retry="${shown.id}">Try again</button>` : "") : `<button data-download="${shown.id}" title="Show in folder">Show</button>`
        }`;
      }
    }
    circle.html($("dlprog"), card);
    dragsFile($("dlprog"), !active && shown && !shown.failed ? shown.id : null);
    $("library-btn").classList.toggle("progress", !!active);
    $("library-btn").style.setProperty("--p", active ? Math.max(active.percent, 3) : 0);

    arrangeTray();
    if (started.length) announceDownloads(started);
  }

  // Finished downloads can be dragged to Finder, another app or a page. The
  // drag itself is native, which only macOS has so far.
  function dragsFile(el, id) {
    const on = id !== null && state.platform === "macos";
    el.draggable = on;
    if (on) el.dataset.dragFile = id;
    else delete el.dataset.dragFile;
  }

  // Shows that downloads started. With the sidebar hidden, it peeks out for a
  // moment, as there'd be nothing to see otherwise.
  function announceDownloads(started) {
    if (state.fullscreen || isPeek === state.sidebar_visible) return;
    if (isPeek) {
      circle.send({ cmd: "peek", open: true });
      closePeekIn(3000);
    }
    // The peek sidebar needs a moment to unfold from its strip.
    setTimeout(() => {
      if (innerWidth <= 24) return;
      $("dlprog").animate(
        [
          { transform: calm.matches ? "none" : "translateY(12px) scale(0.96)", opacity: 0, boxShadow: "0 0 0 2px var(--accent)" },
          { transform: "none", opacity: 1, boxShadow: "0 0 0 2px var(--accent)", offset: 0.2 },
          { boxShadow: "0 0 0 2px var(--accent)", offset: 0.7 },
          { boxShadow: "0 0 0 2px transparent" },
        ],
        { duration: 1600, easing: "ease-out" },
      );
      if (!calm.matches) started.slice(0, 4).forEach((_, i) => setTimeout(dropFile, i * 140));
    }, isPeek ? 180 : 0);
  }

  // A file flies in from the page's side and falls into the downloads button.
  function dropFile() {
    const button = $("library-btn");
    const to = button.getBoundingClientRect();
    const size = 44;
    const from = { x: document.body.clientWidth - size - 12, y: Math.max(60, innerHeight * 0.45) };
    const dx = to.left + to.width / 2 - size / 2 - from.x;
    const dy = to.top + to.height / 2 - size / 2 - from.y;
    const file = document.createElement("div");
    file.className = "dl-file";
    file.style.cssText = `left:${from.x}px;top:${from.y}px`;
    file.innerHTML = `<div><svg viewBox="0 0 16 16" aria-hidden="true">${DOWN_ICON}</svg></div>`;
    document.body.append(file);
    // Sideways and downwards ease differently, which bends the path.
    const timing = { duration: 850, fill: "both" };
    file.animate(
      [{ transform: "none" }, { transform: "none", offset: 0.3, easing: "ease-out" }, { transform: `translateX(${dx}px)` }],
      timing,
    );
    file.firstElementChild
      .animate(
        [
          { transform: "scale(0.3)", opacity: 0, easing: "ease-out" },
          { transform: "scale(1.15)", opacity: 1, offset: 0.18 },
          { transform: "scale(1)", opacity: 1, offset: 0.3, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)" },
          { transform: `translateY(${dy}px) scale(0.35)`, opacity: 1 },
        ],
        timing,
      )
      .finished.catch(() => {})
      .then(() => {
        file.remove();
        button.animate(
          [
            { transform: "none", background: "var(--accent)", color: "var(--bg)", boxShadow: "0 0 0 0 var(--accent)" },
            { transform: "translateY(3px) scale(0.92)", offset: 0.2 },
            { transform: "translateY(-3px) scale(1.12)", offset: 0.5 },
            { transform: "none", boxShadow: "0 0 0 12px transparent" },
          ],
          { duration: 600, easing: "ease-out" },
        );
      });
  }

  // ----- the library: downloads and recently closed ---------------------------

  let libraryView = "downloads";
  // Finished downloads already seen in the open panel; newer ones get a dot.
  const seenDownloads = new Set();
  let libraryPrimed = false;

  const FOLDER_ICON_SM = '<svg viewBox="0 0 16 16"><path d="M2 5a1.5 1.5 0 0 1 1.5-1.5h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/></svg>';

  function ago(seconds) {
    const s = Math.max(0, Date.now() / 1000 - seconds);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(seconds * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function openLibrary(open) {
    document.body.classList.toggle("library", open);
    $("library").setAttribute("aria-hidden", String(!open));
    $("library-btn").setAttribute("aria-expanded", String(open));
    renderLibrary();
  }

  function renderLibrary() {
    if (!state) return;
    const downloads = state.downloads || [];
    // The first render only remembers what's there: nothing is "new" yet.
    if (!libraryPrimed) {
      for (const d of downloads) seenDownloads.add(d.id);
      libraryPrimed = true;
    }
    const open = document.body.classList.contains("library");
    if (open && libraryView === "downloads") for (const d of downloads) if (d.complete || d.failed) seenDownloads.add(d.id);
    const active = downloads.some((d) => !d.complete && !d.failed);
    const unseen = downloads.some((d) => (d.complete || d.failed) && !seenDownloads.has(d.id));
    // In progress shows as a ring around the button; the dot is for new files.
    $("library-badge").classList.toggle("on", unseen);

    for (const b of document.querySelectorAll("[data-lib-view]")) {
      const on = b.dataset.libView === libraryView;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    }
    if (!open) return;

    let body = "";
    let foot = "";
    if (libraryView === "downloads") {
      body = downloads
        .map((d) => {
          const ext = (d.name.match(/\.([a-z0-9]{1,5})$/i) || [])[1] || "file";
          const status = d.canceled ? "Canceled" : d.failed ? "Didn't finish" : d.complete ? ago(d.at) : `${Math.max(d.percent, 0)}% · downloading`;
          const bar = d.complete || d.failed ? "" : `<div class="bar"><i style="width:${Math.max(d.percent, 2)}%"></i></div>`;
          return `<div class="lib-item ${d.failed ? "failed" : ""}" data-download="${d.id}" title="${circle.esc(d.path)}">
            <span class="ext">${circle.esc(ext)}</span>
            <div class="info"><div class="name ellipsis">${circle.esc(d.name)}</div><small>${status}</small>${bar}</div>
            ${d.retry ? `<button class="retry" data-retry="${d.id}" aria-label="Try ${circle.esc(d.name)} again">Try again</button>` : d.failed ? "" : `<button class="reveal" data-download="${d.id}" title="Show in folder" aria-label="Show in folder">${FOLDER_ICON_SM}</button>`}
          </div>`;
        })
        .join("");
      if (!body) body = '<div class="lib-empty">Downloads and recordings show up here.</div>';
      if (downloads.some((d) => d.complete || d.failed)) foot = '<button id="lib-clear">Clear list</button>';
    } else {
      body = (state.archive || [])
        .slice(0, 50)
        .map(
          (a) => `<div class="lib-item" data-reopen="${circle.esc(a.url)}" title="${circle.esc(a.url)}">
            ${circle.icon(a)}
            <div class="info"><div class="name ellipsis">${circle.esc(circle.title(a))}</div><small>${circle.esc(circle.host(a.url))} · ${ago(a.closed_at)}</small></div>
          </div>`,
        )
        .join("");
      if (!body) body = '<div class="lib-empty">Tabs you close show up here.</div>';
    }
    $("lib-body").innerHTML = body;
    for (const row of $("lib-body").querySelectorAll(".lib-item[data-download]")) {
      const d = downloads.find((d) => d.id === Number(row.dataset.download));
      dragsFile(row, d?.complete && !d.failed ? d.id : null);
    }
    $("lib-foot").innerHTML = foot;
  }

  $("library-btn").onclick = () => openLibrary(!document.body.classList.contains("library"));
  $("lib-close").onclick = () => openLibrary(false);
  $("library").addEventListener("click", (event) => {
    const view = event.target.closest("[data-lib-view]");
    if (view) {
      libraryView = view.dataset.libView;
      return renderLibrary();
    }
    if (event.target.closest("#lib-clear")) return circle.send({ cmd: "clear_downloads" });
    const reopen = event.target.closest("[data-reopen]");
    if (reopen) {
      circle.send({ cmd: "reopen", url: reopen.dataset.reopen });
      return openLibrary(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.body.classList.contains("library")) openLibrary(false);
  });
  // Times like "3 min ago" stay current while the panel is open.
  setInterval(() => document.body.classList.contains("library") && renderLibrary(), 30000);
  $("add-space").onclick = () => circle.send({ cmd: "new_space" });

  // ----- renaming tabs and folders -------------------------------------------

  // Replaces a row's title with a text field; Enter saves, Escape cancels.
  function editTitle(row, initial, save) {
    const label = row.querySelector(".title");
    if (!label) return;
    busy = true;
    row.draggable = false;
    const input = document.createElement("input");
    input.className = "rename";
    input.spellcheck = false;
    input.value = initial;
    label.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (commit && input.value.trim() !== initial.trim()) save(input.value.trim());
      // The row was edited in place: redraw it even if nothing changed.
      const list = row.closest("#pinned, #today, #favorites");
      if (list) list.circleHtml = null;
      flushPending();
      if (!pending) draw();
    };
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    };
    input.onclick = (e) => e.stopPropagation();
    input.onblur = () => finish(true);
  }

  function renameTab(id) {
    const row = document.querySelector(`.tab[data-id="${id}"]`);
    const tab = tabById(id);
    if (row && tab) editTitle(row, circle.title(tab), (name) => circle.send({ cmd: "rename_tab", id, name }));
  }

  function renameFolder(id) {
    const row = document.querySelector(`[data-folder-head="${id}"]`);
    const folder = folderById(id);
    if (row && folder) editTitle(row, folder.name, (name) => name && circle.send({ cmd: "rename_folder", id, name }));
  }

  document.addEventListener("dblclick", (event) => {
    if (!event.target.closest(".title")) return;
    const head = event.target.closest("[data-folder-head]");
    if (head) return renameFolder(Number(head.dataset.folderHead));
    const row = event.target.closest(".tab[data-id]");
    if (row) renameTab(Number(row.dataset.id));
  });

  // ----- renaming spaces ---------------------------------------------------

  $("space-title").addEventListener("dblclick", (event) => {
    if (!event.target.closest("#space-name")) return;
    renameSpace(space());
  });

  function renameSpace(target) {
    busy = true;
    const title = $("space-title");
    title.innerHTML = '<input id="space-input" spellcheck="false">';
    const input = $("space-input");
    input.value = target.icon ? `${target.icon} ${target.name}` : target.name;
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      if (save) {
        // A leading emoji becomes the space icon.
        const match = input.value.trim().match(/^(\p{Extended_Pictographic}️?)\s*(.*)$/u);
        const icon = match ? match[1] : "";
        const name = match ? match[2] || target.name : input.value;
        circle.send({ cmd: "rename_space", id: target.id, name, icon });
      }
      flushPending();
      if (!pending) draw();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    };
    input.onblur = () => finish(true);
  }

  // ----- context menus -----------------------------------------------------

  const menu = $("menu");

  // ----- space color --------------------------------------------------------

  const picker = $("picker");
  const HUES = [0, 18, 32, 48, 95, 130, 160, 184, 205, 229, 262, 290];

  function showColorPicker(target) {
    picker.innerHTML = `<div class="swatches">${HUES.map(
      (h) => `<button class="swatch" data-hue="${h}" style="--h: ${h}" aria-label="Hue ${h}"></button>`,
    ).join("")}</div>
      <input class="hue" type="range" min="0" max="359" value="${target.hue}" aria-label="Hue">
      <button class="random">Random</button>`;
    const slider = picker.querySelector(".hue");
    let frame = null;
    const setHue = (hue) => {
      slider.value = hue;
      picker.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("selected", Number(s.dataset.hue) === hue));
      // Apply at most once per frame while dragging; the whole window recolors live.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => circle.send({ cmd: "set_space_hue", id: target.id, hue }));
    };
    picker.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("selected", Number(s.dataset.hue) === target.hue));
    picker.onclick = (e) => {
      e.stopPropagation();
      const swatch = e.target.closest("[data-hue]");
      if (swatch) setHue(Number(swatch.dataset.hue));
      if (e.target.closest(".random")) setHue(Math.floor(Math.random() * 360));
    };
    slider.oninput = () => setHue(Number(slider.value));
    const anchor = $("space-title").getBoundingClientRect();
    picker.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - 228))}px`;
    picker.style.top = `${anchor.bottom + 6}px`;
    picker.classList.add("open");
  }

  const hidePicker = () => picker.classList.remove("open");
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#picker")) hidePicker();
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && hidePicker());

  function hideMenu() {
    menu.classList.remove("open");
  }

  // An item runs something, opens a list of its own (`sub`), or is a "-" or a
  // label. `key` is its shortcut, `more` marks one that opens something.
  function showMenu(event, items) {
    event.preventDefault();
    const at = { x: event.clientX, y: event.clientY };
    const draw = (list, back) => {
      const all = back ? [{ text: back, back: true, run: () => draw(items) }, "-", ...list] : list;
      menu.className = "";
      menu.innerHTML = all
        .map((item, i) =>
          item === "-"
            ? "<hr>"
            : item.label
              ? `<div class="label">${circle.esc(item.label)}</div>`
              : `<button role="menuitem" data-index="${i}">${item.back ? '<i class="back" aria-hidden="true">‹</i>' : ""}<span class="ellipsis">${circle.esc(item.text)}</span>${item.key ? `<kbd>${item.key}</kbd>` : item.sub || item.more ? '<i aria-hidden="true">›</i>' : ""}</button>`,
        )
        .join("");
      menu.classList.add("open");
      menu.scrollTop = 0;
      menu.style.left = `${Math.max(6, Math.min(at.x, innerWidth - menu.offsetWidth - 6))}px`;
      menu.style.top = `${Math.max(6, Math.min(at.y, innerHeight - menu.offsetHeight - 6))}px`;
      menu.onclick = (e) => {
        const button = e.target.closest("button[data-index]");
        if (!button) return;
        e.stopPropagation();
        const item = all[Number(button.dataset.index)];
        if (item.sub) draw(item.sub, item.text);
        else if (item.back) item.run();
        else {
          hideMenu();
          item.run();
        }
        // The keyboard goes on in the list that just opened.
        if ((item.sub || item.back) && e.detail === 0) menu.querySelector("button")?.focus();
      };
    };
    draw(items);
  }

  menu.setAttribute("role", "menu");
  document.addEventListener("keydown", (e) => {
    if (!menu.classList.contains("open") || menu.className !== "open") return;
    const buttons = [...menu.querySelectorAll("button")];
    const i = buttons.indexOf(document.activeElement);
    const back = menu.querySelector(".back")?.closest("button");
    if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length].focus();
    else if (e.key === "ArrowUp") buttons[(i <= 0 ? buttons.length : i) - 1].focus();
    else if (e.key === "ArrowRight" && i >= 0 && buttons[i].lastElementChild.tagName === "I") buttons[i].click();
    else if (e.key === "ArrowLeft" && back) back.click();
    else return;
    e.preventDefault();
  });
  document.addEventListener("keydown", (e) => e.key === "Escape" && hideMenu());
  window.addEventListener("blur", hideMenu);

  document.addEventListener("contextmenu", (event) => {
    const head = event.target.closest("[data-folder-head]");
    if (head) {
      const folder = Number(head.dataset.folderHead);
      const { parent } = folderById(folder);
      const move = (to) => () => circle.send({ cmd: "move_folder", id: folder, parent: to });
      const inside = new Set([folder, ...folderTree(folder).map((f) => f.id)]);
      const targets = folderTree().filter((f) => !inside.has(f.id) && f.id !== parent);
      const to = targets.map((f) => ({ text: folderPath(f), run: move(f.id) }));
      if (parent !== null) to.push({ text: "Out of its folder", run: move(null) });
      const items = [
        { text: "Rename", run: () => renameFolder(folder) },
        { text: "New folder inside", run: () => circle.send({ cmd: "new_folder", parent: folder }) },
      ];
      if (to.length) items.push({ text: "Move to…", sub: to });
      items.push("-", { text: "Delete folder", run: () => circle.send({ cmd: "delete_folder", id: folder }) });
      return showMenu(event, items);
    }
    const el = event.target.closest("[data-id]");
    if (!el) {
      event.preventDefault();
      return;
    }
    const id = Number(el.dataset.id);
    const section = el.dataset.section;
    const tab = tabById(id);
    const move = (to, index = 0) => () => circle.send({ cmd: "move", id, section: to, index });
    const inFolder = el.dataset.inFolder ? Number(el.dataset.inFolder) : null;
    const send = (cmd, more = {}) => () => circle.send({ cmd, id, ...more });
    // Shortcuts work on the page you're on, so only its menu shows them.
    const key = (letter, shift) => (id !== state.active ? "" : state.platform === "macos" ? `${shift ? "⇧" : ""}⌘${letter}` : `Ctrl+${shift ? "Shift+" : ""}${letter}`);

    const items = [];
    if (section === "pinned") items.push({ text: "Unpin", key: key("D"), run: move("today") });
    else items.push({ text: "Pin", key: key("D"), run: move("pinned", space().pinned.length) });
    if (section === "favorites") items.push({ text: "Remove from favorites", run: move("today") });
    else items.push({ text: "Add to favorites", run: move("favorites", state.favorites.length) });
    if (savedSplit(id) || state.split?.includes(id)) {
      if (state.split?.includes(id)) items.push({ text: state.split_folded ? "Show both sides" : "Show only this side", run: send("fold_split") });
      items.push({ text: "End split view", run: send("unsplit") });
    } else if (state.active && state.active !== id) items.push({ text: "Open beside this page", run: send("split") });

    items.push("-");
    if (section !== "favorites") {
      const folders = folderTree().filter((f) => f.id !== inFolder);
      const others = state.spaces.filter((s, i) => i !== state.active_space);
      const to = folders.map((f) => ({ text: folderPath(f), run: send("move_to_folder", { folder: f.id }) }));
      to.push({ text: "A new folder", run: () => circle.send({ cmd: "new_folder", tab: id }) });
      if (inFolder) to.push({ text: "Out of its folder", run: send("move_to_folder", { folder: null }) });
      if (others.length) {
        to.unshift({ label: "Folder" });
        to.push("-", { label: "Space" }, ...others.map((s) => ({ text: `${s.icon ? `${s.icon} ` : ""}${s.name}`, run: send("move_to_space", { space: s.id }) })));
      }
      items.push({ text: "Move to…", sub: to });
    }
    items.push({ text: "Rename", run: () => renameTab(id) });
    if (tab?.renamed) items.push({ text: "Use the page's own name", run: send("rename_tab", { name: "" }) });
    items.push({ text: "Copy address", key: key("C", true), run: send("copy_url") });
    items.push({ text: "Duplicate", key: key("D", true), run: send("duplicate") });

    items.push("-");
    if (tab?.live && id !== state.active) items.push({ text: "Free its memory", run: send("unload") });
    if (section === "today") {
      items.push({ text: "Close", key: key("W"), run: send("close") });
      if (space().tabs.length > 1) items.push({ text: "Close the others", run: send("close_others") });
    } else items.push({ text: "Close its page", key: key("W"), run: send("close") });
    showMenu(event, items);
  });

  function showSpaceMenu(event) {
    const current = space();
    const items = [
      { text: "Rename", run: () => renameSpace(current) },
      { text: "Color", more: true, run: () => showColorPicker(current) },
      { text: "New folder", run: () => circle.send({ cmd: "new_folder" }) },
      "-",
    ];
    if (current.tabs.length) items.push({ text: "Close today's tabs", run: () => circle.action("clear_today") });
    if (state.spaces.length > 1) items.push({ text: "Delete this space", run: () => circle.send({ cmd: "delete_space", id: current.id }) });
    if (items.at(-1) === "-") items.pop();
    event.stopPropagation();
    showMenu(event, items);
  }

  // ----- drag and drop -----------------------------------------------------

  let dragId = null;
  let dragFolder = null; // a folder being dragged, instead of a tab
  let dropLine = null;

  const clearDrop = () => {
    dropLine?.remove();
    dropLine = null;
    document.querySelectorAll(".drop-target").forEach((el) => el.classList.remove("drop-target"));
  };

  document.addEventListener("dragstart", (event) => {
    const file = event.target.closest("[data-drag-file]");
    if (file) {
      // Circle starts a real file drag in place of the page's own.
      event.preventDefault();
      circle.send({ cmd: "drag_download", id: Number(file.dataset.dragFile), peek: isPeek });
      if (isPeek) {
        // Out of the way of the page, which may be where the file goes.
        peekHovered = false;
        closePeekIn(350);
      }
      return;
    }
    const head = event.target.closest("[data-folder-head]");
    if (head) {
      busy = true;
      dragFolder = Number(head.dataset.folderHead);
      head.parentElement.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-circle-folder", String(dragFolder));
      return;
    }
    const el = event.target.closest("[data-id]");
    if (!el) return;
    busy = true;
    dragId = Number(el.dataset.id);
    el.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    const tab = tabById(dragId);
    if (tab) event.dataTransfer.setData("text/uri-list", tab.url);
    // Circle offers a drop card over the page for split view.
    circle.send({ cmd: "tab_drag", id: dragId });
  });

  document.addEventListener("dragend", () => {
    if (dragId !== null) circle.send({ cmd: "tab_drag", id: null });
    dragId = null;
    dragFolder = null;
    clearDrop();
    document.querySelectorAll(".dragging").forEach((el) => el.classList.remove("dragging"));
    flushPending();
    if (!pending) draw();
  });

  // Where in a list of rows the pointer is: the index to insert at.
  function insertionIndex(children, event, vertical = true) {
    for (let i = 0; i < children.length; i++) {
      const r = children[i].getBoundingClientRect();
      const before = vertical ? event.clientY < r.top + r.height / 2 : event.clientX < r.left + r.width / 2 && event.clientY < r.bottom;
      if (before) return i;
    }
    return children.length;
  }

  // Where a dragged folder would go: into `parent`, just before the folder
  // element `before` (or last).
  function folderDropPoint(event) {
    const target = event.target.closest("[data-folder]");
    if (!target) {
      // Around the folders and loose tabs: last at the top level.
      return event.target.closest("#pinned, #pinned-label") ? { parent: null, container: $("pinned") } : null;
    }
    if (target.closest(`[data-folder="${dragFolder}"]`)) return null; // itself
    const id = Number(target.dataset.folder);
    const head = event.target.closest("[data-folder-head]");
    if (head) {
      // The top of a folder's row is the gap above it; the rest is inside.
      const r = head.getBoundingClientRect();
      if (event.clientY < r.top + r.height * 0.35) {
        return { parent: folderById(id).parent, before: target, container: target.parentElement };
      }
    }
    return { parent: id, head: target.querySelector("[data-folder-head]") };
  }

  function dropPoint(event) {
    const spaceDot = event.target.closest("[data-space]");
    if (spaceDot) return { space: Number(spaceDot.dataset.space), el: spaceDot };
    const folderEl = event.target.closest("[data-folder]");
    if (folderEl) {
      const folder = Number(folderEl.dataset.folder);
      const body = folderEl.querySelector("[data-folder-body]");
      const onHead = event.target.closest("[data-folder-head]");
      const children = [...body.querySelectorAll(":scope > [data-id]")].filter((c) => Number(c.dataset.id) !== dragId);
      const index = onHead ? children.length : insertionIndex(children, event);
      return { folder, onHead, head: folderEl.querySelector("[data-folder-head]"), container: body, children, index };
    }
    const container = event.target.closest("[data-section]:not(.tab):not(.fav)") ||
      event.target.closest(".tab,.fav")?.parentElement;
    if (!container || !container.dataset.section) return null;
    const children = [...container.querySelectorAll(":scope > [data-id]")].filter((c) => Number(c.dataset.id) !== dragId);
    const index = insertionIndex(children, event, container.dataset.section !== "favorites");
    return { section: container.dataset.section, index, container, children };
  }

  document.addEventListener("dragover", (event) => {
    if (dragFolder !== null) {
      const point = folderDropPoint(event);
      clearDrop();
      if (!point) return;
      event.preventDefault();
      if (point.head) return point.head.classList.add("drop-target");
      dropLine = document.createElement("div");
      dropLine.className = "drop-line";
      const after = point.before || point.container.querySelector(":scope > [data-id]");
      point.container.insertBefore(dropLine, after);
      return;
    }
    if (dragId === null) return;
    const point = dropPoint(event);
    clearDrop();
    if (!point) return;
    event.preventDefault();
    if (point.space !== undefined) {
      point.el.classList.add("drop-target");
      return;
    }
    if (point.folder !== undefined && point.onHead) {
      point.head.classList.add("drop-target");
      return;
    }
    if (point.section === "favorites") {
      point.container.classList.add("drop-target");
      return;
    }
    dropLine = document.createElement("div");
    dropLine.className = "drop-line";
    const before = point.children[point.index];
    point.container.insertBefore(dropLine, before || null);
  });

  document.addEventListener("drop", (event) => {
    if (dragFolder !== null) {
      event.preventDefault();
      const point = folderDropPoint(event);
      clearDrop();
      if (!point) return;
      const before = point.before ? Number(point.before.dataset.folder) : null;
      circle.send({ cmd: "move_folder", id: dragFolder, parent: point.parent, before });
      return;
    }
    if (dragId === null) return;
    event.preventDefault();
    const point = dropPoint(event);
    const id = dragId;
    clearDrop();
    if (!point) return;
    if (point.space !== undefined) {
      if (point.space !== space().id) circle.send({ cmd: "move_to_space", id, space: point.space });
      return;
    }
    const before = point.children[point.index] ? Number(point.children[point.index].dataset.id) : null;
    if (point.folder !== undefined) {
      circle.send({ cmd: "move_to_folder", id, folder: point.folder, before });
      return;
    }
    // Tabs are placed relative to their neighbours: the lists the sidebar
    // shows can differ from the stored order (folders, other spaces).
    const index = before === null ? 1e6 : point.index;
    circle.send({ cmd: "move", id, section: point.section, space: space().id, index, before });
  });

  // ----- resizing ----------------------------------------------------------

  // Circle resizes the sidebar from the distance dragged; this page follows.
  const edge = $("edge");
  let edgeStart = null;
  const grip = (phase, dx = 0) => circle.send({ cmd: "sidebar_grip", phase, dx });
  edge.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    edgeStart = e.screenX;
    edge.setPointerCapture(e.pointerId);
    edge.classList.add("dragging-edge");
    e.preventDefault();
    grip("start");
  });
  edge.addEventListener("pointermove", (e) => {
    if (edgeStart !== null) grip("move", Math.round(e.screenX - edgeStart));
  });
  const endGrip = () => {
    if (edgeStart === null) return;
    edgeStart = null;
    edge.classList.remove("dragging-edge");
    grip("end");
  };
  edge.addEventListener("pointerup", endGrip);
  edge.addEventListener("pointercancel", endGrip);
  edge.addEventListener("dblclick", () => grip("reset"));

  // ----- swipe between spaces ----------------------------------------------

  let swipe = 0;
  let swipeLock = false;
  document.addEventListener(
    "wheel",
    (event) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) || swipeLock) return;
      swipe += event.deltaX;
      if (Math.abs(swipe) > 140) {
        circle.action(swipe > 0 ? "next_space" : "prev_space");
        swipe = 0;
        swipeLock = true;
        setTimeout(() => (swipeLock = false), 600);
      }
    },
    { passive: true },
  );

  // ----- theme -------------------------------------------------------------

  const dark = matchMedia("(prefers-color-scheme: dark)");
  const sendTheme = () => circle.send({ cmd: "theme", dark: dark.matches });
  if (!isPeek) {
    dark.addEventListener("change", sendTheme);
    sendTheme();
  }

  // ----- peeking ---------------------------------------------------------------

  let peekTimer = null;
  let peekHovered = false;

  // Folds the peek sidebar away, unless it's in use by then.
  function closePeekIn(ms) {
    clearTimeout(peekTimer);
    peekTimer = setTimeout(() => {
      const busyUi =
        edgeStart !== null || menu.classList.contains("open") || picker.classList.contains("open") || addressEdit || document.querySelector("input.rename");
      if (!peekHovered && !busyUi) circle.send({ cmd: "peek", open: false });
    }, ms);
  }

  if (isPeek) {
    for (const button of document.querySelectorAll("#lights button")) {
      button.addEventListener("click", () => circle.send({ cmd: "window_control", op: button.dataset.op }));
    }
    document.documentElement.addEventListener("mouseenter", () => {
      peekHovered = true;
      clearTimeout(peekTimer);
      circle.send({ cmd: "peek", open: true });
    });
    document.documentElement.addEventListener("mouseleave", () => {
      peekHovered = false;
      closePeekIn(350);
    });
  }

  circle.send({ cmd: "time_zone", name: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
  circle.send({ cmd: "ready", from: isPeek ? "peek" : "sidebar" });
})();
