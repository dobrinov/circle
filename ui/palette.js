// The command bar (⌘K or ⌘T), which also edits the address (⌘L), and
// the find bar (⌘F). All but the find bar sit over a blurred snapshot of the
// page (circle.backdrop), with the best match shown large.
(() => {
  const $ = (id) => document.getElementById(id);
  const input = $("q");
  const list = $("results");

  const GLYPHS = {
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
    go: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
    cmd: '<svg viewBox="0 0 24 24"><path d="M8 5.5a2.5 2.5 0 1 0-2.5 2.5h13A2.5 2.5 0 1 0 16 5.5v13a2.5 2.5 0 1 0 2.5-2.5h-13A2.5 2.5 0 1 0 8 18.5z"/></svg>',
    history: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/></svg>',
    robot: '<svg viewBox="0 0 24 24"><rect x="4.5" y="7" width="15" height="11" rx="4.5"/><path d="M12 7V4M9.5 12v1M14.5 12v1"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M4 7.5a2 2 0 0 1 2-2h3.5l2 2H18a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/></svg>',
    closed: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 2.3-5.7"/><path d="M4 4v4h4"/></svg>',
  };

  let state = null;
  let mode = null;
  let items = [];
  // History matches for the current query, fetched as the user types.
  let historyHits = { query: null, visits: [], best: [] };
  // Settles once the history matches for what is typed are in.
  let historyLoading = null;
  let selected = 0;
  let openedAt = 0;
  let lastHeight = 0;
  let task = null; // what a task is about, in that mode
  let words = [];

  const mac = () => state?.platform === "macos";
  const looksLikeUrl = (text) =>
    /^[a-z][a-z0-9+.-]*:/i.test(text) || (!/\s/.test(text) && /^[^/]+\.[a-z]{2,}(?::\d+)?(\/.*)?$/i.test(text)) || /^localhost(:\d+)?/.test(text);

  // What the bar can do. `page`: about the page on screen. `keys`: its
  // shortcut ("mod" is ⌘ or Ctrl). `also`: other words for it. `careful`: it
  // closes or erases something, so it is never what Enter does by itself.
  const act = (action) => () => circle.action(action);
  const privateOpen = () => state?.spaces?.some((s) => s.private);
  const COMMANDS = [
    { name: "Give an Agent a Task…", run: act("give_task"), page: true, keys: "mod+J", also: "ai claude" },
    {
      // Only while there is one.
      name: () => (!state?.agent?.enabled || !state.agent.active ? "" : state.agent.state === "paused" ? "Let the Agent Continue" : "Put the Agent on Hold"),
      run: () => circle.action(state?.agent?.state === "paused" ? "continue_agent" : "pause_agent"),
    },
    { name: () => (state?.split ? "Close Split View" : "Split View"), run: () => circle.action(state?.split ? "unsplit" : "toggle_split"), page: true, keys: "mod+shift+=", also: "side by side" },
    { name: () => (state?.split ? "Split View: Collapse or Bring Back the Other Side" : ""), run: act("fold_split"), page: true, keys: "mod+shift+\\" },
    { name: () => (state?.split ? "Split View: Side by Side or Stacked" : ""), run: act("toggle_split_direction"), page: true, keys: "mod+shift+-" },
    { name: () => (state?.split ? "Split View: Swap Sides" : ""), run: act("swap_split"), page: true },
    { name: "Copy the Address", run: act("copy_url"), page: true, keys: "mod+shift+C", also: "url link" },
    { name: "Find on the Page", run: act({ open_palette: "find" }), page: true, keys: "mod+F", also: "search in" },
    { name: "Duplicate Tab", run: act("duplicate_tab"), page: true, keys: "mod+shift+D" },
    { name: "Pin or Unpin Tab", run: act("toggle_pin"), page: true, keys: "mod+D", also: "bookmark" },
    { name: "Reload", run: act("reload"), page: true, keys: "mod+R", also: "refresh" },
    { name: "Reload Without the Cache", run: act("reload_hard"), page: true, keys: "mod+shift+R", also: "hard reload refresh" },
    { name: "Bigger Page", run: act({ zoom: 1 }), page: true, keys: "mod+=", also: "zoom in text size" },
    { name: "Smaller Page", run: act({ zoom: -1 }), page: true, keys: "mod+-", also: "zoom out text size" },
    { name: "Actual Size", run: act({ zoom: 0 }), page: true, keys: "mod+0", also: "zoom reset 100%" },
    { name: () => (state?.recording ? "Stop Recording" : "Record This Tab…"), run: () => circle.action(state?.recording ? "stop_recording" : { record: "video" }), page: true, keys: "mod+alt+R", also: "video screen" },
    { name: "Record This Tab as a GIF…", run: act({ record: "gif" }), page: true, keys: "mod+alt+shift+R" },
    { name: "Developer Tools", run: act("dev_tools"), page: true, keys: "mod+alt+I", also: "inspect console" },
    { name: "Network", run: act("network"), page: true, also: "requests" },
    { name: "View Page Source", run: act("view_source"), page: true, keys: "mod+alt+U", also: "html" },
    { name: "Close Tab", run: act("close_tab"), page: true, keys: "mod+W", careful: true },
    { name: "Reopen Closed Tab", run: act("reopen_closed"), keys: "mod+shift+T" },
    { name: () => (state?.undo ? `Undo: ${state.undo.text}` : ""), run: act("undo") },
    { name: "Clear Today's Tabs", run: act("clear_today"), careful: true, also: "close all" },
    { name: "New Space", run: () => circle.send({ cmd: "new_space" }) },
    { name: "Next Space", run: act("next_space") },
    { name: "Previous Space", run: act("prev_space") },
    { name: () => (privateOpen() ? "Go to Fap Mode" : "Fap Mode (private browsing)"), run: act("private_space"), keys: "mod+shift+N", also: "incognito" },
    { name: () => (privateOpen() ? "End Fap Mode" : ""), run: act("end_private"), keys: "mod+shift+.", careful: true },
    { name: "Show or Hide the Sidebar", run: act("toggle_sidebar"), keys: "mod+S", also: "toggle" },
    { name: "Settings", run: act("show_settings"), keys: "mod+,", also: "preferences options" },
    { name: "History", run: act("show_history") },
    { name: "Bring Things from Another Browser", run: act("show_import"), also: "import bookmarks chrome arc safari firefox edge" },
    { name: "Extensions", run: act("show_extensions"), also: "add-ons plugins" },
    { name: "Focus: Where Your Time Goes, Quiet Hours", run: act("show_stats"), also: "stats statistics off limits block sites screen time" },
    { name: () => (state?.agent?.enabled ? "Stop Letting AI Agents Use Circle" : "Let AI Agents Use Circle"), run: act("toggle_agent_access"), also: "allow agent control turn off" },
    { name: "Clear Browsing Data…", run: act("clear_browsing_data"), keys: "mod+shift+⌫", also: "delete cookies cache history" },
    { name: "Appearance: Dark", run: act({ appearance: "dark" }), also: "theme mode" },
    { name: "Appearance: Light", run: act({ appearance: "light" }), also: "theme mode" },
    { name: "Appearance: Match System", run: act({ appearance: "system" }), also: "theme mode" },
    { name: "Developer Tools: Dock to Right", run: act({ dock_dev_tools: "right" }) },
    { name: "Developer Tools: Dock to Bottom", run: act({ dock_dev_tools: "bottom" }) },
    { name: "Developer Tools: Open in Separate Window", run: act({ dock_dev_tools: "window" }) },
    { name: "Check for Updates", run: act("show_updates") },
    { name: "What's New in Circle", run: act("show_whats_new"), also: "release notes" },
    { name: () => (state?.bug_report ? "Finish Bug Report" : "Report a Bug"), run: () => (state?.bug_report ? circle.send({ cmd: "bug_report_stop" }) : circle.action("report_bug")), also: "problem help" },
    { name: "Toggle Full Screen", run: act("fullscreen") },
    { name: "Quit Circle", run: act("quit"), careful: true },
  ];
  const commandName = (c) => (typeof c.name === "function" ? c.name() : c.name);
  const keyText = (keys) =>
    mac()
      ? keys.replace(/mod\+/, "⌘").replace(/alt\+/, "⌥").replace(/shift\+/, "⇧")
      : keys.replace("mod+", "Ctrl+").replace("alt+", "Alt+").replace("shift+", "Shift+");
  const commandItem = (c, kind) => ({
    kind,
    glyph: GLYPHS.cmd,
    title: commandName(c),
    meta: kind === "top" ? (c.page ? "On this page" : "In Circle") : "",
    keys: c.keys && keyText(c.keys),
    hint: "Run",
    run: () => (close(), c.run()),
  });
  // Every typed word is in the name, or starts one of the other words for it.
  const fits = (query, c) => {
    const name = commandName(c).toLowerCase();
    const also = (c.also || "").split(" ");
    return query.toLowerCase().split(/\s+/).every((w) => name.includes(w) || also.some((a) => a.startsWith(w)));
  };
  // Commands of the page on screen don't make sense without one.
  const usable = (c) => commandName(c) && (!c.page || state.nav.url);

  circle.render = (next) => {
    state = next;
    circle.setHue(state.spaces[state.active_space].hue);
    if (mode === "find") updateCount();
  };

  circle.open = (opts) => {
    mode = opts.mode;
    task = opts.task;
    openedAt = Date.now();
    const backdrop = !!opts.backdrop;
    document.body.className = backdrop ? "backdrop" : mode === "find" ? "find" : "";
    document.body.classList.toggle("sharp", backdrop && opts.blur === false);
    document.body.classList.toggle("settings", mode === "settings");
    document.body.classList.toggle("whatsnew", mode === "whats_new");
    document.body.classList.toggle("job", mode === "task" || mode === "answer");
    if (backdrop) {
      document.documentElement.style.setProperty("--frame", opts.frame);
      document.documentElement.style.setProperty("--panel-top", `${opts.top}px`);
      if (!opts.keep_backdrop) $("backdrop").innerHTML = "";
      $("backdrop").classList.toggle("splash", !!opts.splash);
    }
    input.placeholder = {
      find: "Find in page",
      edit: "Enter an address or search",
    }[mode] || "Search, open a site or do something";
    if (mode === "settings") {
      openSettings();
      return;
    }
    if (mode === "task") return openTask();
    if (mode === "answer") return openAnswer(opts.answer);
    if (mode === "whats_new") {
      $("whatsnew-version").textContent = `Circle ${opts.version}`;
      showNotes(opts.notes || "", false);
      $("got-it").focus();
      return;
    }
    input.value = opts.text || "";
    input.focus();
    input.select();
    selected = 0;
    refresh();
    fetchHistory()?.then(refresh);
    if (mode === "find" && input.value) circle.send({ cmd: "find", text: input.value });
  };

  // The blurred snapshot behind the panel: one image per visible page,
  // positioned where the page is.
  circle.backdrop = (images) => {
    const box = $("backdrop");
    box.innerHTML = "";
    for (const shot of images) {
      const img = new Image();
      img.alt = "";
      Object.assign(img.style, { left: `${shot.x}px`, top: `${shot.y}px`, width: `${shot.w}px`, height: `${shot.h}px` });
      img.onload = () => img.classList.add("ready");
      img.src = shot.src;
      box.append(img);
    }
  };

  // The highlights of a version, if its notes have them, and everything else
  // one click away. Highlights are bullets like "**Title.** A sentence."
  function showNotes(notes, all) {
    const picked = [...notes.matchAll(/^### Highlights\n([\s\S]*?)(?=^###? |(?![\s\S]))/gm)].map((m) => m[1].trim()).join("\n");
    const rest = notes.replace(/^### Highlights\n[\s\S]*?(?=^###? |(?![\s\S]))/gm, "");
    const short = !!picked && !all;
    $("notes").classList.toggle("short", short);
    $("notes").innerHTML = renderNotes(short ? picked.replace(/\.\*\*/g, "**") : rest);
    $("notes").scrollTop = 0;
    $("all-notes").hidden = !short;
    $("release-notes").hidden = short;
    $("all-notes").onclick = () => showNotes(notes, true);
  }
  $("notes").addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (!link) return;
    event.preventDefault();
    close();
    circle.send({ cmd: "navigate", input: link.href, new_tab: true });
  });

  // The CHANGELOG's Markdown, as much of it as release notes use: version
  // headings, section headings, bullets (with wrapped lines), `code`,
  // *emphasis* and **bold**. Several versions get their names as headings.
  function renderNotes(markdown) {
    const inline = (text) =>
      circle.esc(text)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
        .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
    const several = (markdown.match(/^## \[/gm) || []).length > 1;
    const out = [];
    let list = null;
    let item = null;
    const flush = () => {
      if (item !== null) list.push(`<li>${inline(item)}</li>`);
      item = null;
    };
    const endList = () => {
      flush();
      if (list) out.push(`<ul>${list.join("")}</ul>`);
      list = null;
    };
    for (const line of markdown.split("\n")) {
      const version = line.match(/^## \[([^\]]+)\]/);
      if (version) {
        endList();
        if (several) out.push(`<h2>Circle ${circle.esc(version[1])}</h2>`);
      } else if (line.startsWith("### ")) {
        endList();
        out.push(`<h3>${inline(line.slice(4))}</h3>`);
      } else if (/^[-*] /.test(line)) {
        flush();
        list ||= [];
        item = line.slice(2);
      } else if (line.trim() && item !== null && /^\s/.test(line)) {
        item += ` ${line.trim()}`;
      } else if (line.trim()) {
        endList();
        out.push(`<p>${inline(line)}</p>`);
      }
    }
    endList();
    return out.join("");
  }
  $("got-it").onclick = () => close();
  $("release-notes").onclick = () => {
    close();
    circle.send({ cmd: "navigate", input: "https://github.com/dobrinov/circle/releases", new_tab: true });
  };
  document.addEventListener("keydown", (event) => {
    if (["whats_new", "task", "answer"].includes(mode) && event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });

  // Settings load once, in a frame, and stay loaded between openings.
  let settingsFrame = null;
  function openSettings() {
    if (!settingsFrame) {
      settingsFrame = document.createElement("iframe");
      settingsFrame.title = "Settings";
      settingsFrame.src = "settings.html?panel";
      $("settings").append(settingsFrame);
    }
    settingsFrame.focus();
    const find = settingsFrame.contentDocument?.getElementById("find-input");
    if (find) find.focus();
    else settingsFrame.addEventListener("load", () => settingsFrame.contentDocument?.getElementById("find-input")?.focus(), { once: true });
  }
  circle.settings = (s) => {
    settingsFrame?.contentWindow?.circle?.render?.(s);
  };

  function close() {
    mode = null;
    circle.send({ cmd: "close_palette" });
  }

  function updateCount() {
    const { count, active } = state?.palette.find || {};
    let label = "";
    if (mode === "find" && input.value) {
      // The count can arrive before the match it goes to.
      label = !count ? "No matches" : active ? `${active}/${count}` : `${count} matches`;
    }
    $("count").textContent = label;
  }

  // ----- results ---------------------------------------------------------------

  function buildItems(text) {
    const query = text.trim();
    const out = [];
    if (!state) return out;
    const newTab = mode !== "edit";
    const everything = mode !== "edit"; // ⌘L only takes an address or a search

    const spaceTabs = (s) => [...s.folders.flatMap((f) => f.tabs), ...s.pinned, ...s.tabs];
    const spaceOf = new Map(state.spaces.flatMap((s) => spaceTabs(s).map((t) => [t.id, s])));
    // The current space's tabs first, then favorites, then other spaces.
    const current = state.spaces[state.active_space];
    // Private and normal tabs never show up in each other's Spotlight.
    const others = state.spaces.filter((s) => s !== current && !!s.private === !!current.private);
    const favorites = current.private ? [] : state.favorites;
    const tabs = [...spaceTabs(current), ...favorites, ...others.flatMap(spaceTabs)].filter(
      (t) => t.id !== state.active,
    );
    const tabItem = (t, kind) => {
      const space = spaceOf.get(t.id);
      return {
        kind,
        icon: circle.icon(t, kind === "top" ? 40 : kind === "tile" ? 34 : 22),
        title: circle.title(t),
        meta: circle.host(t.url),
        space: space ? { name: space.name, hue: space.hue } : { name: "Favorites", hue: current.hue },
        hint: "Switch to tab",
        run: () => circle.send({ cmd: "activate", id: t.id }),
      };
    };
    const openUrls = new Set([...tabs.map((t) => t.url), state.nav.url]);
    const closed = state.archive.filter((a) => !openUrls.has(a.url) && (!query || circle.matches(query, a.title, a.url)));
    const closedItem = (a) => ({
      glyph: GLYPHS.closed,
      title: circle.title(a),
      meta: circle.host(a.url),
      hint: "Reopen",
      run: () => circle.send({ cmd: "reopen", url: a.url }),
    });

    if (everything && !query) {
      // Just opened: a space, a recent tab, or something to do.
      if (state.spaces.length > 1) {
        out.push({ group: "Spaces" });
        for (const s of state.spaces) {
          out.push({ kind: "chip", title: s.name, space: { hue: s.hue }, current: s === current, run: () => circle.send({ cmd: "switch_space", id: s.id }) });
        }
      }
      if (tabs.length) out.push({ group: "Recent tabs" }, ...tabs.slice(0, 4).map((t) => tabItem(t, "tile")));
      const todo = COMMANDS.filter((c) => c.page && c.keys && usable(c)).slice(0, 4);
      if (todo.length) out.push({ group: "On this page" }, ...todo.map((c) => commandItem(c)));
      if (closed.length) out.push({ group: "Recently closed" }, ...closed.slice(0, 3).map(closedItem));
      return out;
    }

    const go = query && {
      glyph: looksLikeUrl(query) ? GLYPHS.go : GLYPHS.search,
      title: query,
      meta: looksLikeUrl(query) ? "Open" : "Search the web",
      hint: newTab ? "New tab" : "Open",
      run: () => circle.send({ cmd: "navigate", input: query, new_tab: newTab }),
      runNewTab: () => circle.send({ cmd: "navigate", input: query, new_tab: true }),
    };

    const matches = query ? tabs.filter((t) => circle.matches(query, t.title, t.page_title || "", t.url)) : tabs.slice(0, 6);
    // A tab whose title or site starts with the query is probably where
    // the person wants to go: it becomes the top hit.
    const q = query.toLowerCase();
    const history = [];
    // Best first: the site starts with the query, then the title, then any
    // word of the title.
    const strength = (t) => {
      const title = circle.title(t).toLowerCase();
      if (circle.host(t.url).startsWith(q)) return 3;
      if (title.startsWith(q)) return 2;
      return title.split(/[\s\-–—/|:·]+/).some((w) => w.startsWith(q)) ? 1 : 0;
    };
    const best = matches.reduce((a, t) => (strength(t) > (a ? strength(a) : 0) ? t : a), null);
    // A site or page from history beats searching the web, and
    // completes an address that is still being typed. A tab that matches as
    // well wins, being open already.
    const historyItem = (v, kind) => ({
      kind,
      glyph: GLYPHS.history,
      title: v.title || circle.host(v.url) || v.url,
      meta: kind === "top" ? address(v.url) : [circle.host(v.url), when(v.at)].filter(Boolean).join(" · "),
      hint: newTab ? "New tab" : "Open",
      run: () => circle.send({ cmd: "navigate", input: v.url, new_tab: newTab }),
      runNewTab: () => circle.send({ cmd: "navigate", input: v.url, new_tab: true }),
    });
    const isAddress = looksLikeUrl(query);
    const known = everything && historyHits.query === query ? historyHits.best.filter((v) => v.url !== state.nav.url) : [];
    // An address typed with its scheme, or that of the page on screen, is
    // meant as it is.
    const literal = isAddress && (/^[a-z][a-z0-9+.-]*:\/\//i.test(query) || address(state.nav.url || "").toLowerCase() === address(q));
    const visited = literal ? undefined : known.find((v) => !isAddress || v.strength >= 3);
    const tabHit = everything && query && !isAddress ? best : null;
    let top = null;
    let topVisit = null;
    if (visited && visited.strength > (tabHit ? strength(tabHit) : 0)) {
      // Already open: switch to it.
      top = tabs.find((t) => t.url === visited.url) || null;
      if (!top) topVisit = visited;
    } else {
      top = tabHit;
    }
    // A command by its name, unless a tab or site fits as well.
    const commands = query && everything ? COMMANDS.filter((c) => usable(c) && fits(query, c)) : [];
    const rival = Math.max(top ? strength(top) : 0, topVisit?.strength || 0);
    const doIt =
      !isAddress && q.length > 2 && rival < 2
        ? commands.find((c) => !c.careful && commandName(c).toLowerCase().startsWith(q))
        : null;
    if (doIt) top = topVisit = null;
    if (doIt) out.push({ group: "Top hit" }, commandItem(doIt, "top"), { group: "Search the web" }, { ...go, meta: "" });
    else if (top) out.push({ group: "Top hit" }, tabItem(top, "top"));
    else if (topVisit) out.push({ group: "Top hit" }, historyItem(topVisit, "top"));
    else if (go) out.push({ ...go, kind: "top" });
    // What was typed stays one step away when it was completed.
    const goNext = isAddress && (top || topVisit);
    if (goNext) out.push({ group: "Go to" }, { ...go, meta: "" });

    const closedCount = mode === "edit" ? 0 : query ? 4 : 5;
    const closedShown = closed.filter((a) => a.url !== topVisit?.url).slice(0, closedCount);
    if (historyHits.query === query && mode !== "edit") {
      // One entry per page, skipping pages offered elsewhere in the list.
      const shown = new Set([...openUrls, ...closedShown.map((a) => a.url), topVisit?.url]);
      const pages = [];
      for (const v of [...known, ...historyHits.visits]) {
        if (shown.has(v.url)) continue;
        shown.add(v.url);
        pages.push(v);
        if (pages.length === 5) break;
      }
      history.push(...pages.map((v) => historyItem(v)));
    }
    const moreCommands = () => {
      const spaces = query && everything ? state.spaces.filter((s) => circle.matches(query, `Go to Space: ${s.name}`)) : [];
      const rows = [
        ...commands.filter((c) => c !== doIt).map((c) => commandItem(c)),
        ...spaces.map((s) => ({ glyph: GLYPHS.cmd, title: `Go to Space: ${s.name}`, hint: "Go", run: () => circle.send({ cmd: "switch_space", id: s.id }) })),
      ].slice(0, 5);
      if (rows.length) out.push({ group: "Commands" }, ...rows);
    };
    // Looking for something to do: what else there is comes first.
    if (doIt) moreCommands();
    if (history.length) out.push({ group: "History" }, ...history);

    const rest = matches.filter((t) => t !== top).slice(0, 6);
    if (rest.length) out.push({ group: "Open tabs" }, ...rest.map((t) => tabItem(t)));

    if (!doIt) moreCommands();

    if (closedShown.length) out.push({ group: "Recently closed" }, ...closedShown.map(closedItem));

    // A search or address that isn't the top hit goes last.
    if (go && (top || topVisit) && !goNext) out.push({ group: "Search the web" }, { ...go, meta: "" });
    return out;
  }

  // ----- a task for an agent -----------------------------------------------------

  // Kept until a task starts, so closing this (or not choosing a folder)
  // doesn't lose what was typed.
  let draft = "";
  const folderName = (path) => path.split(/[\\/]/).filter(Boolean).pop() || path;

  function openTask() {
    const reply = task?.reply;
    const folder = task?.folder;
    $("job").innerHTML = `<h1 id="job-title">${reply ? "Reply to Claude Code" : "Give Claude Code a task"}</h1>
      ${reply ? `<p class="about">About: ${circle.esc(task.title)}</p>` : ""}
      <textarea id="job-text" rows="3" aria-label="${reply ? "Your reply" : "What should it do?"}" placeholder="${reply ? "What do you want to tell it?" : task?.tab ? "What should it do on this page?" : "What should it do?"}"></textarea>
      ${reply ? "" : `<fieldset><legend>What may it use?</legend>
        <label><input type="radio" name="reach" value="none" checked /><b>This browser</b><span>${task?.tab ? `Starts on “${circle.esc(task.tab)}”` : "Opens tabs of its own"}</span></label>
        <label><input type="radio" name="reach" value="${folder ? "last" : "choose"}" id="with-files" /><b>This browser and a folder</b><span id="where" title="${circle.esc(folder || "")}">${folder ? `It can also change files in “${circle.esc(folderName(folder))}”` : "It can also change files in it. You choose it next"}</span></label>
        ${folder ? '<button class="link" id="other-folder" hidden>Use another folder…</button>' : ""}
      </fieldset>`}
      <footer><p>${reply ? "" : "It’s told to ask you before it pays, sends or deletes anything, unless that is the task."}</p><button class="primary" id="job-start">${reply ? "Send" : "Start"}<small>${mac() ? "⌘↩" : "Ctrl+↵"}</small></button></footer>`;
    const text = $("job-text");
    // It started: the next one is new.
    if (draft.trim() === task?.title) draft = "";
    text.value = reply ? "" : draft;
    const start = () => {
      const typed = text.value.trim();
      if (!typed) return;
      const reach = document.querySelector('input[name="reach"]:checked')?.value || "none";
      circle.send({ cmd: "start_task", text: typed, folder: reach });
    };
    const update = () => {
      if (!reply) draft = text.value;
      $("job-start").disabled = !text.value.trim();
    };
    text.oninput = update;
    $("job-start").onclick = start;
    $("job").onkeydown = (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        start();
      }
    };
    const files = $("with-files");
    const other = $("other-folder");
    if (other) {
      $("job").onchange = () => (other.hidden = !files.checked || files.value === "choose");
      other.onclick = () => {
        files.value = "choose";
        $("where").textContent = "It can also change files in it. You choose it next";
        other.hidden = true;
      };
    } else $("job").onchange = null;
    update();
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
  }

  function openAnswer(answer) {
    if (!answer) return close();
    const text = circle.esc(answer.text).replace(/https?:\/\/[^\s<>()]+[^\s<>().,;:!?]/g, '<a href="$&">$&</a>');
    $("job").innerHTML = `<h1 id="job-title">${answer.ok ? "Done" : "It didn’t work"}</h1><p class="about">${circle.esc(answer.title)}</p>
      <div id="answer" tabindex="-1">${text}</div>
      <footer><p></p><button data-answer="copy_task">Copy</button>${answer.reply ? '<button class="primary" data-answer="reply_task">Reply</button>' : '<button class="primary" data-answer="">Close</button>'}</footer>`;
    $("job").onchange = $("job").onkeydown = null;
    $("answer").focus();
  }
  $("job").addEventListener("click", (event) => {
    const link = event.target.closest("a[href]");
    if (link) {
      event.preventDefault();
      close();
      circle.send({ cmd: "navigate", input: link.href, new_tab: true });
    }
    const button = event.target.closest("[data-answer]");
    if (!button) return;
    if (button.dataset.answer === "copy_task") {
      button.textContent = "Copied";
      circle.action("copy_task");
    } else if (button.dataset.answer) circle.action(button.dataset.answer);
    else close();
  });

  // An address without the parts nobody types.
  function address(url) {
    return url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  }

  function when(seconds) {
    const days = Math.floor((Date.now() / 1000 - seconds) / 86400);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days < 7) return `${days} days ago`;
    return new Date(seconds * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  // The typed words in bold, wherever they appear.
  function highlight(text) {
    if (!words.length) return circle.esc(text);
    const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
    let out = "";
    let last = 0;
    for (const m of text.matchAll(pattern)) {
      out += `${circle.esc(text.slice(last, m.index))}<b>${circle.esc(m[0])}</b>`;
      last = m.index + m[0].length;
    }
    return out + circle.esc(text.slice(last));
  }

  function metaHtml(item) {
    const parts = [];
    if (item.meta) parts.push(`<span class="ellipsis">${circle.esc(item.meta)}</span>`);
    if (item.space) parts.push(`<span class="dot" style="--dot-hue:${item.space.hue}"></span><span>${circle.esc(item.space.name)}</span>`);
    return parts.join("");
  }

  function itemHtml(item, index) {
    const cls = `item ${item.kind || ""} ${index === selected ? "selected" : ""}`;
    const lead = item.icon || `<span class="glyph">${item.glyph || ""}</span>`;
    const enter = `${item.keys ? `<span class="key">${circle.esc(item.keys)}</span>` : ""}<span class="hint">${circle.esc(item.hint || "")}</span><span class="key enter">↵</span>`;
    switch (item.kind) {
      case "chip":
        return `<div class="${cls}" data-index="${index}"><span class="dot" style="--dot-hue:${item.space.hue}"></span>${circle.esc(item.title)}</div>`;
      case "tile":
        return `<div class="${cls}" data-index="${index}">${lead}<span class="title"><span class="ellipsis">${circle.esc(item.title)}</span><span class="meta">${metaHtml(item)}</span></span></div>`;
      case "top":
        return `<div class="${cls}" data-index="${index}">${lead}<span class="title"><span class="ellipsis">${highlight(item.title)}</span><span class="meta">${metaHtml(item)}</span></span>${enter}</div>`;
      default:
        return `<div class="${cls}" data-index="${index}">${lead}<span class="title ellipsis">${highlight(item.title)}</span><span class="meta">${metaHtml(item)}</span>${enter}</div>`;
    }
  }

  function render() {
    let index = -1;
    let html = "";
    let wrap = null; // the open chips/tiles container
    for (const item of items) {
      const container = item.kind === "chip" ? "chips" : item.kind === "tile" ? "tiles" : null;
      if (wrap && wrap !== container) {
        html += "</div>";
        wrap = null;
      }
      if (item.group) {
        html += `<div class="group">${circle.esc(item.group)}</div>`;
        continue;
      }
      if (container && !wrap) {
        html += `<div class="${container}">`;
        wrap = container;
      }
      index += 1;
      html += itemHtml(item, index);
    }
    if (wrap) html += "</div>";
    list.innerHTML = html;
  }

  function keyHints() {
    const mod = mac() ? "⌘" : "Ctrl+";
    const hints = [["↑↓", "Move"]];
    if (mode !== "edit" && !input.value.trim()) {
      hints.push(["↵", "Switch"], [mac() ? "⌃1–9" : "Alt+1–9", "Space"]);
    } else {
      hints.push(["↵", "Open"]);
      if (mode === "edit") hints.push([`${mod}↵`, "In new tab"]);
    }
    $("keys").innerHTML = hints.map(([key, label]) => `<span><span class="key">${key}</span>${label}</span>`).join("");
  }

  function refresh() {
    updateCount();
    if (mode === "find") {
      items = [];
      list.innerHTML = "";
    } else {
      words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      items = buildItems(input.value);
      const runnable = items.filter((i) => !i.group);
      // Just opened, the first recent tab is selected, not the spaces.
      if (!input.value.trim() && selected === 0) {
        const tile = runnable.findIndex((i) => i.kind === "tile");
        if (tile > 0) selected = tile;
      }
      selected = Math.min(selected, Math.max(runnable.length - 1, 0));
      render();
      keyHints();
    }
    reportHeight();
  }

  // Only the find bar sizes its window to fit; the rest cover the page.
  function reportHeight() {
    if (mode !== "find") return;
    const height = Math.ceil($("panel").getBoundingClientRect().height);
    if (height !== lastHeight) {
      lastHeight = height;
      circle.send({ cmd: "palette_height", height });
    }
  }

  const runnable = () => items.filter((i) => !i.group);

  function runSelected(newTab) {
    const item = runnable()[selected];
    if (!item) return;
    if (newTab && item.runNewTab) item.runNewTab();
    else item.run();
  }

  function moveSelection(delta) {
    const count = runnable().length;
    if (!count) return;
    selected = (selected + delta + count) % count;
    list.querySelectorAll(".item").forEach((el) => el.classList.toggle("selected", Number(el.dataset.index) === selected));
    list.querySelector(".item.selected")?.scrollIntoView({ block: "nearest" });
  }

  input.addEventListener("input", () => {
    selected = 0;
    if (mode === "find") circle.send({ cmd: "find", text: input.value });
    const loading = fetchHistory();
    if (!loading) return refresh();
    // The matches take a few milliseconds: drawing without them first would
    // make the top hit flicker.
    const late = setTimeout(refresh, 80);
    loading.then(() => {
      clearTimeout(late);
      refresh();
    });
  });

  // Fetches the history matches for what is typed, if this mode shows them.
  function fetchHistory() {
    historyLoading = null;
    const query = input.value.trim();
    if (mode === "find" || mode === "edit" || !query) return null;
    const loading = (async () => {
      try {
        const params = new URLSearchParams({ q: query, limit: 60, best: mode === "edit" ? 0 : 8 });
        const res = await fetch(`circle://ui/api/history?${params}`);
        const { visits, best } = await res.json();
        if (input.value.trim() === query && mode) historyHits = { query, visits, best };
      } catch {}
      if (historyLoading === loading) historyLoading = null;
    })();
    historyLoading = loading;
    return loading;
  }

  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (mode === "find") circle.send({ cmd: "find", text: input.value, backward: event.shiftKey });
      else {
        // Typed and entered at once: run what the finished list has first.
        const newTab = event.metaKey || event.ctrlKey;
        const opened = openedAt;
        if (!historyLoading) runSelected(newTab);
        else {
          Promise.race([historyLoading, new Promise((done) => setTimeout(done, 300))]).then(() => {
            if (!mode || openedAt !== opened) return;
            refresh();
            runSelected(newTab);
          });
        }
      }
    } else if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) {
      event.preventDefault();
      moveSelection(1);
    } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) {
      event.preventDefault();
      moveSelection(-1);
    }
  });

  list.addEventListener("mousemove", (event) => {
    const el = event.target.closest(".item");
    if (el && Number(el.dataset.index) !== selected) {
      selected = Number(el.dataset.index);
      moveSelection(0);
    }
  });

  list.addEventListener("click", (event) => {
    const el = event.target.closest(".item");
    if (!el) return;
    selected = Number(el.dataset.index);
    runSelected(event.metaKey || event.ctrlKey);
  });

  // Clicking the blurred page closes the command bar.
  $("backdrop").addEventListener("mousedown", close);

  $("prev").onclick = () => circle.send({ cmd: "find", text: input.value, backward: true });
  $("next").onclick = () => circle.send({ cmd: "find", text: input.value });
  $("close").onclick = close;

  // Clicking elsewhere (the sidebar) dismisses it (but not the find bar).
  // Focus moving into the settings frame is not leaving, though.
  window.addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement?.tagName === "IFRAME") return;
      if (mode && mode !== "find" && Date.now() - openedAt > 300) close();
    });
  });

  circle.send({ cmd: "ready", from: "palette" });
})();
