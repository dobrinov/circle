// The settings page. Circle pushes the current values with
// `circle.render(settings)`; changes go back as `{cmd: "settings", ...}`.
// Loaded with ?panel it is the panel over the browser (inside the command
// bar's overlay), which Esc closes.
(() => {
  const $ = (id) => document.getElementById(id);
  const mac = navigator.platform.startsWith("Mac");
  const mod = mac ? "⌘" : "Ctrl+";
  const update = (fields) => circle.send({ cmd: "settings", ...fields });
  const panel = new URLSearchParams(location.search).has("panel");
  document.body.classList.toggle("panel", panel);

  // ----- sections and search ---------------------------------------------------

  const sections = [...document.querySelectorAll("section")];
  const links = [...document.querySelectorAll("nav a")];
  const findInput = $("find-input");

  function showSection(id) {
    for (const section of sections) section.classList.toggle("on", section.id === id);
    for (const link of links) link.classList.toggle("on", link.hash === `#${$(id).dataset.in ? `${$(id).dataset.in}-section` : id}`);
    $("back").hidden = !$(id).dataset.in;
    $("title").textContent = $(id).dataset.title;
    $("content").scrollTop = 0;
  }
  for (const link of links) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      findInput.value = "";
      filter();
      showSection(link.hash.slice(1));
    });
  }

  // Passwords, sites and shortcuts are a step inside a part.
  const go = (part) => {
    findInput.value = "";
    filter();
    showSection(`${part}-section`);
  };
  $("content").addEventListener("click", (event) => {
    const to = event.target.closest("[data-go]")?.dataset.go;
    if (to) go(to);
  });
  $("back").addEventListener("click", () => go(sections.find((s) => s.classList.contains("on")).dataset.in));
  const importer = circle.importer($("import"), { button: true });
  $("default-browser").addEventListener("click", () => circle.send({ cmd: "become_default_browser" }));
  $("open-extensions").addEventListener("click", () => circle.action("show_extensions"));

  // Searching shows every matching row, grouped by section.
  function filter() {
    const query = findInput.value.trim().toLowerCase();
    document.body.classList.toggle("searching", !!query);
    const shown = sections.find((s) => s.classList.contains("on"));
    $("back").hidden = !!query || !shown?.dataset.in;
    let any = false;
    for (const section of sections) {
      let hits = 0;
      const sectionHit = section.dataset.title.toLowerCase().includes(query);
      for (const row of section.querySelectorAll(".row")) {
        if (row.id === "custom-search-row") continue;
        const hit = !query || sectionHit || row.textContent.toLowerCase().includes(query);
        row.style.display = hit ? "" : "none";
        if (hit) hits++;
      }
      const match = !!query && (hits > 0 || sectionHit);
      section.classList.toggle("match", match);
      any ||= match;
    }
    // A part stays bright when it, or a step inside it, has matches.
    for (const link of links) {
      const part = link.hash.slice(1, -"-section".length);
      const hit = sections.some((s) => (s.id === `${part}-section` || s.dataset.in === part) && s.classList.contains("match"));
      link.classList.toggle("dim", !!query && !hit);
    }
    document.body.classList.toggle("nothing", !!query && !any);
    $("title").textContent = query ? "Search results" : (sections.find((s) => s.classList.contains("on"))?.dataset.title ?? "Settings");
  }
  findInput.addEventListener("input", filter);
  showSection(sections[0].id);

  const close = () => circle.send({ cmd: "close_palette" });
  document.addEventListener("keydown", (event) => {
    if (!panel) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (findInput.value) {
        findInput.value = "";
        filter();
      } else close();
    } else if ((event.metaKey || event.ctrlKey) && event.key === "f") {
      event.preventDefault();
      findInput.focus();
    }
  });
  document.querySelector(".esc").addEventListener("click", close);
  // Clicking outside Circle's overlay (the sidebar, a page) dismisses the panel.
  if (panel) {
    window.addEventListener("blur", () => {
      setTimeout(() => {
        try {
          // Focus went somewhere other than the overlay around the panel.
          if (parent.document.activeElement?.tagName !== "IFRAME" && !parent.document.hasFocus()) close();
        } catch {}
      });
    });
  }
  $("fap-key").textContent = mac ? "⇧⌘N" : "Ctrl+Shift+N";

  const segmented = (id, field) => {
    $(id).addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (button) update({ [field]: button.dataset.value });
    });
  };
  const setSegment = (id, value) => {
    for (const button of $(id).querySelectorAll("button")) {
      const on = button.dataset.value === value;
      button.classList.toggle("on", on);
      button.setAttribute("aria-checked", on);
    }
  };

  segmented("appearance", "appearance");
  segmented("dock", "devtools_dock");

  const search = $("search");
  const custom = $("custom-search");
  search.addEventListener("change", () => {
    $("custom-search-row").hidden = search.value !== "custom";
    if (search.value === "custom") custom.focus();
    else update({ search_url: search.value });
  });
  custom.addEventListener("change", () => {
    if (custom.value.includes("%s")) update({ search_url: custom.value.trim() });
  });

  $("archive").addEventListener("change", (e) => update({ archive_after_hours: Number(e.target.value) }));
  $("agent").addEventListener("click", (e) => update({ agent_access: e.target.getAttribute("aria-checked") !== "true" }));
  $("agent-pointer").addEventListener("click", (e) => update({ agent_pointer: e.target.getAttribute("aria-checked") !== "true" }));
  $("history").addEventListener("click", () => circle.action("show_history"));
  $("stats").addEventListener("click", () => circle.action("show_stats"));
  $("clear").addEventListener("click", () => circle.action("clear_browsing_data"));
  $("report-bug").addEventListener("click", () => circle.action("report_bug"));
  $("check-updates").addEventListener("click", () => circle.action("check_for_updates"));
  $("auto-update").addEventListener("click", (e) => update({ auto_update: e.target.getAttribute("aria-checked") !== "true" }));
  for (const name of ["clicks", "keys", "float"]) {
    $(`recording-${name}`).addEventListener("click", (e) =>
      update({ [`recording_${name}`]: e.target.getAttribute("aria-checked") !== "true" }),
    );
  }
  // ----- passwords ----------------------------------------------------------------

  let logins = [];
  let shown = {}; // id → password, while revealed
  let copied = null;
  let deleting = null; // asked once; a second click deletes
  const EYE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
  const COPY = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"/></svg>';
  const TRASH = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4"/></svg>';
  const drawLogins = () => {
    const query = $("pw-search").value.trim().toLowerCase();
    const list = logins.filter((l) => !query || `${l.origin} ${l.username}`.toLowerCase().includes(query));
    $("pw-count").textContent = logins.length ? `${logins.length} saved on this computer` : "None saved yet";
    $("pw-search").hidden = logins.length < 4;
    $("logins").innerHTML = list.length
      ? list
          .map((l) => {
            const host = circle.host(l.origin) || l.origin;
            const secret = shown[l.id] !== undefined ? `<span class="secret">${circle.esc(shown[l.id])}</span>` : "••••••••";
            return `<div class="row login"><div class="label"><div class="site">${circle.icon({ url: l.origin, live: false }, 16)}<span>${circle.esc(host)}</span></div>
                <small>${circle.esc(l.username || "(no username)")} · ${secret}</small></div>
              <div class="value">${copied === l.id ? '<span class="copied">Copied</span>' : ""}
                <button class="button icon-btn" data-pw-show="${l.id}" title="${shown[l.id] !== undefined ? "Hide" : "Show"} password" aria-label="Show password">${EYE}</button>
                <button class="button icon-btn" data-pw-copy="${l.id}" title="Copy password" aria-label="Copy password">${COPY}</button>
                ${deleting === l.id
                  ? `<button class="button danger" data-pw-delete="${l.id}">Delete</button>`
                  : `<button class="button icon-btn danger" data-pw-delete="${l.id}" title="Delete" aria-label="Delete">${TRASH}</button>`}</div></div>`;
          })
          .join("")
      : `<div class="empty">${logins.length ? "No saved passwords match." : "Passwords you save when signing in will appear here."}</div>`;
  };
  $("pw-search").addEventListener("input", drawLogins);
  $("logins").addEventListener("click", (event) => {
    const show = event.target.closest("[data-pw-show]");
    if (show) {
      const id = Number(show.dataset.pwShow);
      if (shown[id] !== undefined) {
        delete shown[id];
        return drawLogins();
      }
      return circle.send({ cmd: "password_reveal", id });
    }
    const copy = event.target.closest("[data-pw-copy]");
    if (copy) return circle.send({ cmd: "password_copy", id: Number(copy.dataset.pwCopy) });
    const del = event.target.closest("[data-pw-delete]");
    if (del) {
      const id = Number(del.dataset.pwDelete);
      if (deleting === id) {
        deleting = null;
        delete shown[id];
        circle.send({ cmd: "password_delete", id });
      } else {
        deleting = id;
        drawLogins();
      }
    }
  });
  $("never").addEventListener("click", (event) => {
    const forget = event.target.closest("[data-forget-never]");
    if (forget) circle.send({ cmd: "password_forget_never", origin: forget.dataset.forgetNever });
  });
  $("pw-import").addEventListener("click", () => circle.send({ cmd: "password_import" }));
  $("pw-imported").addEventListener("click", (event) => {
    const done = event.target.closest("[data-import-done]");
    if (done) circle.send({ cmd: "password_import_done", delete: done.dataset.importDone === "delete" });
  });
  // How the last import went, and what to do with its file.
  const drawImport = (result) => {
    $("pw-imported").hidden = !result;
    if (!result) return;
    const file = circle.esc(result.file || "the file");
    if (result.error) {
      $("pw-imported").innerHTML = `<div class="label">Nothing was imported<small>${file}: ${circle.esc(result.error)}</small></div>
        <div class="value"><button class="button" data-import-done="keep">OK</button></div>`;
      return;
    }
    const { added, same, kept, skipped } = result.done;
    const details = [
      same && `${same} already saved.`,
      kept && `${kept} saved here with a different password, which Circle kept.`,
      skipped && `${skipped} skipped, with no website or no password.`,
      result.delete_error
        ? `Couldn't delete ${file}: ${circle.esc(result.delete_error)}`
        : `Anyone who opens ${file} can read your passwords, so delete it once you're done with it.`,
    ];
    $("pw-imported").innerHTML = `<div class="label">${added === 1 ? "1 password" : `${added || "No new"} passwords`} imported<small>${details.filter(Boolean).join(" ")}</small></div>
      <div class="value"><button class="button" data-import-done="keep">Keep File</button><button class="button danger" data-import-done="delete">Delete File</button></div>`;
  };
  $("passwords-enabled").addEventListener("click", (e) => update({ passwords_enabled: e.target.getAttribute("aria-checked") !== "true" }));
  $("file-viewers").addEventListener("click", (e) => update({ file_viewers: e.target.getAttribute("aria-checked") !== "true" }));
  $("passwords-offer").addEventListener("click", (e) => update({ passwords_offer: e.target.getAttribute("aria-checked") !== "true" }));

  $("spotlight-blur").addEventListener("click", (e) => update({ spotlight_blur: e.target.getAttribute("aria-checked") !== "true" }));
  $("grants").addEventListener("click", (event) => {
    const button = event.target.closest("[data-forget]");
    if (button) update({ forget_grant: button.dataset.forget });
  });

  const shortcuts = [
    ["Command bar: tabs, sites, search and commands", `${mod}K or ${mod}T`],
    ["Edit address", `${mod}L`],
    ["Previous or next tab", mac ? "⌘[ or ⌘]" : "Ctrl+[ or Ctrl+]"],
    ["Go to a tab by its place in the sidebar (9: the last)", mac ? "⌘1 to ⌘9" : "Ctrl+1 to Ctrl+9"],
    ["Back or forward", mac ? "⌘⇧[ or ⌘⇧]" : "Ctrl+Shift+[ or Ctrl+Shift+]"],
    ["Show or hide the sidebar", `${mod}S`],
    ["Reopen closed tab", `${mod}⇧T`],
    ["Give an agent a task on this page", `${mod}J`],
    ["Duplicate tab", `${mod}⇧D`],
    ["Split view on or off (or drag a tab onto the page)", `${mod}⇧=`],
    ["History", mac ? "⌘Y" : "Ctrl+H"],
    ["Clear browsing data", `${mod}⇧⌫`],
    ["Developer tools", mac ? "⌥⌘I" : "F12"],
    ["Network", mac ? "⌥⌘E" : "Ctrl+Shift+E"],
    ["Settings", `${mod},`],
  ];
  $("shortcuts").innerHTML = shortcuts
    .map(([label, keys]) => `<div class="row"><div class="label">${circle.esc(label)}</div><div class="value"><kbd>${circle.esc(keys)}</kbd></div></div>`)
    .join("");

  function updateText(u) {
    const st = u?.status;
    if (u?.checking) return "Checking for updates…";
    switch (st?.status) {
      case "up_to_date": return "You're up to date.";
      case "downloading": return `Downloading ${st.version}… ${st.percent}%`;
      case "ready": return `Version ${st.version} is ready. It installs when Circle quits or restarts.`;
      case "available": return `Version ${st.version} is available to download.`;
      case "failed": return `Couldn't update: ${st.error}`;
      default: return "Updates are checked every few hours.";
    }
  }

  circle.render = (s) => {
    if (s.hue !== undefined) circle.setHue(s.hue);
    $("version").textContent = s.version;
    $("nav-version").textContent = `Circle ${s.version}`;
    $("spotlight-blur").setAttribute("aria-checked", s.spotlight_blur !== false);
    for (const name of ["clicks", "keys", "float"]) {
      $(`recording-${name}`).setAttribute("aria-checked", s[`recording_${name}`] !== false);
    }
    $("update-status").textContent = updateText(s.update);
    $("auto-update").setAttribute("aria-checked", s.auto_update);
    setSegment("appearance", s.appearance);
    setSegment("dock", s.devtools_dock);

    const known = [...search.options].some((o) => o.value === s.search_url);
    if (document.activeElement !== custom) {
      search.value = known ? s.search_url : "custom";
      $("custom-search-row").hidden = known;
      if (!known) custom.value = s.search_url;
    }

    const archive = $("archive");
    if (![...archive.options].some((o) => o.value === String(s.archive_after_hours))) {
      archive.add(new Option(`${s.archive_after_hours} hours`, s.archive_after_hours), 0);
    }
    archive.value = String(s.archive_after_hours);

    $("agent").setAttribute("aria-checked", s.agent_access);
    $("agent-pointer").setAttribute("aria-checked", s.agent_pointer !== false);

    $("passwords-enabled").setAttribute("aria-checked", s.passwords_enabled !== false);
    $("file-viewers").setAttribute("aria-checked", s.file_viewers !== false);
    $("passwords-offer").setAttribute("aria-checked", s.passwords_offer !== false);
    $("passwords-offer").disabled = s.passwords_enabled === false;
    $("passwords-error").hidden = !s.passwords_error;
    $("passwords-error").textContent = s.passwords_error ? `Saved passwords are unavailable: ${s.passwords_error}` : "";
    $("pw-import").disabled = !!s.passwords_error;
    drawImport(s.passwords_import);
    logins = s.passwords || [];
    if (s.revealed) shown[s.revealed.id] = s.revealed.password;
    if (s.copied !== undefined) {
      copied = s.copied;
      setTimeout(() => {
        copied = null;
        drawLogins();
      }, 2000);
    }
    drawLogins();
    const never = s.passwords_never || [];
    $("never").hidden = !never.length;
    $("never").innerHTML = never
      .map(
        (origin) => `<div class="row"><div class="label">${circle.esc(circle.host(origin) || origin)}<small>Never offered to save</small></div>
          <div class="value"><button class="button" data-forget-never="${circle.esc(origin)}">Allow again</button></div></div>`,
      )
      .join("");

    const answers = [...s.grants.map((key) => [key, true]), ...(s.blocked || []).map((key) => [key, false])];
    $("grants").innerHTML = answers.length
      ? answers
          .map(([key, allowed]) => {
            const [kind, ...rest] = key.split(":");
            const origin = rest.join(":");
            const what = kind === "media" ? "Camera and microphone" : kind.startsWith("app-") ? `Opens ${circle.esc(kind.slice(4))} links in their app` : "Notifications, location and other requests";
            return `<div class="row grant"><div class="label">${circle.esc(circle.host(origin) || origin)}<small>${allowed ? "" : "Blocked: "}${what}</small></div>
              <div class="value"><button class="button" data-forget="${circle.esc(key)}">Forget</button></div></div>`;
          })
          .join("")
      : `<div class="empty">Sites you allow or block from using your camera, location and more will appear here.</div>`;

    const sites = new Set(answers.map(([key]) => key.split(":").slice(1).join(":"))).size;
    $("grant-count").textContent = sites ? `You answered ${sites === 1 ? "one site" : `${sites} sites`}` : "No site has asked yet";

    importer.render(s.import);
    $("default-row").hidden = s.default_browser == null;
    $("default-browser").hidden = !!s.default_browser;
    $("default-note").textContent = s.default_browser ? "Links from mail, chat and other apps open here" : "Links from mail, chat and other apps open in another browser now";

    if (s.section && $(`${s.section}-section`)) showSection(`${s.section}-section`);

    if (findInput.value) filter();
    $("about").textContent = `Circle ${s.version}${s.profile_dir ? ` · Profile: ${s.profile_dir}` : ""}`;
  };

  circle.send({ cmd: "settings_ready" });
})();
