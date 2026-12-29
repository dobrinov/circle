// Stats & Focus: how long you spend where, and the hours when some sites are
// off limits.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = circle.esc;
  const PACKS = {
    "📱 Social": ["facebook.com", "instagram.com", "x.com", "twitter.com", "tiktok.com", "reddit.com", "threads.net", "linkedin.com", "pinterest.com"],
    "📺 Video": ["youtube.com", "netflix.com", "twitch.tv", "disneyplus.com", "primevideo.com", "vimeo.com"],
    "📰 News": ["news.ycombinator.com", "cnn.com", "bbc.com", "bbc.co.uk", "nytimes.com", "theguardian.com"],
    "🛍 Shopping": ["amazon.com", "ebay.com", "etsy.com", "aliexpress.com", "temu.com"],
  };
  const STARTERS = {
    "💼 Work": { name: "Work", emoji: "💼", days: [0, 1, 2, 3, 4], from: 540, to: 1050, sites: [...PACKS["📱 Social"].filter((s) => s !== "linkedin.com"), ...PACKS["📺 Video"]], allowance: 0 },
    "🌙 Bedtime": { name: "Bedtime", emoji: "🌙", days: [0, 1, 2, 3, 4, 5, 6], from: 1380, to: 420, sites: [...PACKS["📱 Social"], ...PACKS["📺 Video"], ...PACKS["📰 News"]], allowance: 0 },
    "📚 Study": { name: "Study", emoji: "📚", days: [0, 1, 2, 3, 6], from: 1080, to: 1200, sites: PACKS["📱 Social"], allowance: 10 },
  };
  const DAY_LETTERS = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i)); // a Monday
  const SOME = 6; // sites listed before "Show all"

  let data = null;
  let range = 1;
  let back = 0; // how many ranges ago
  let showAll = false;
  let clearing = false;
  let removing = null;
  let funPick = Math.random();

  // ----- time ------------------------------------------------------------------

  const key = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const fromKey = (text) => {
    const [y, m, d] = text.split("-").map(Number);
    return new Date(y, m - 1, d);
  };
  const plus = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
  const duration = (secs) => {
    const minutes = Math.round(secs / 60);
    if (secs > 0 && minutes < 1) return "<1 min";
    if (minutes < 60) return `${minutes} min`;
    return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} m` : `${minutes / 60} h`;
  };
  const clock = (minute) => new Date(2024, 0, 1, Math.floor(minute / 60), minute % 60).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const hourName = (h) => new Date(2024, 0, 1, h).toLocaleTimeString(undefined, { hour: "numeric" });
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const sum = (list) => list.reduce((a, b) => a + b, 0);

  // ----- adding up ---------------------------------------------------------------

  // Sites on any of your lists are "time sinks", in every range.
  const isSink = (host) => data.periods.some((p) => p.sites.some((s) => host === s || host.endsWith(`.${s}`)));

  // The dates on show, oldest first.
  function shownDays() {
    const last = plus(fromKey(data.today), -back * range);
    return Array.from({ length: range }, (_, i) => key(plus(last, i - range + 1)));
  }

  function summary(dates) {
    const s = { total: 0, sink: 0, focus: 0, turned: 0, breaks: 0, hours: Array.from({ length: 24 }, () => ({ other: 0, sink: 0, sites: {} })), sites: {}, days: [] };
    for (const date of dates) {
      const day = data.days[date] || {};
      const one = { date, other: 0, sink: 0 };
      for (const [host, hours] of Object.entries(day.sites || {})) {
        const kind = isSink(host) ? "sink" : "other";
        for (const [h, secs] of Object.entries(hours)) {
          s.hours[h][kind] += secs;
          s.hours[h].sites[host] = (s.hours[h].sites[host] || 0) + secs;
          s.sites[host] = (s.sites[host] || 0) + secs;
          one[kind] += secs;
        }
      }
      s.total += one.other + one.sink;
      s.sink += one.sink;
      s.focus += day.focus || 0;
      s.turned += day.turned_away || 0;
      s.breaks += day.breaks || 0;
      s.days.push(one);
    }
    s.ranked = Object.entries(s.sites).sort((a, b) => b[1] - a[1]);
    return s;
  }

  // A good day: half an hour of focus without taking a break from it. Days
  // without off-limits hours neither add to a streak nor end it.
  function streak() {
    let days = 0;
    for (let i = 0; i < 400; i++) {
      const date = plus(fromKey(data.today), -i);
      const day = data.days[key(date)] || {};
      const planned = data.periods.some((p) => p.enabled && p.days.includes((date.getDay() + 6) % 7));
      if ((day.focus || 0) >= 1800 && !day.breaks) days++;
      else if (i > 0 && planned) break;
    }
    return days;
  }

  // ----- the charts ---------------------------------------------------------------

  const polar = (r, deg) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${(200 + r * Math.cos(a)).toFixed(2)} ${(200 + r * Math.sin(a)).toFixed(2)}`;
  };
  const wedge = (r0, r1, a0, a1) => {
    const large = a1 - a0 > 180 ? 1 : 0;
    return `M${polar(r0, a0)}L${polar(r1, a0)}A${r1} ${r1} 0 ${large} 1 ${polar(r1, a1)}L${polar(r0, a1)}A${r0} ${r0} 0 ${large} 0 ${polar(r0, a0)}Z`;
  };
  const arc = (r, a0, a1) => `M${polar(r, a0)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${polar(r, a1)}`;

  // The off-limits hours of a date, as [from, to] minutes of that date.
  function limits(date) {
    const day = (fromKey(date).getDay() + 6) % 7;
    const out = [];
    for (const p of data.periods.filter((p) => p.enabled)) {
      const overnight = p.to <= p.from;
      if (p.days.includes(day)) out.push([p.from, overnight ? 1440 : p.to, p]);
      if (overnight && p.to > 0 && p.days.includes((day + 6) % 7)) out.push([0, p.to, p]);
    }
    return out;
  }

  // The day as a 24-hour clock, midnight at the top: a bar per hour, up to 60
  // minutes long, with the off-limits hours around it.
  function ring(s, date) {
    const IN = 74;
    const OUT = 158;
    const len = (secs) => (Math.min(secs, 3600) / 3600) * (OUT - IN);
    let svg = "";
    for (const r of [(IN + OUT) / 2, OUT]) svg += `<circle cx="200" cy="200" r="${r}" fill="none" stroke="var(--grid)"/>`;
    s.hours.forEach((hour, h) => {
      const a0 = h * 15 + 2;
      const a1 = h * 15 + 13;
      let r = IN;
      let bars = "";
      for (const kind of ["other", "sink"]) {
        if (!hour[kind]) continue;
        const end = r + Math.max(2, len(hour[kind]));
        bars += `<path class="bar" fill="var(--${kind})" d="${wedge(r, end, a0, a1)}"/>`;
        r = end + 2;
      }
      const label = `${hourName(h)}: ${duration(hour.other + hour.sink)}`;
      svg += `<g class="hour" ${bars ? 'tabindex="0"' : ""} role="img" data-hour="${h}" aria-label="${esc(label)}"><path class="hit" fill="transparent" d="${wedge(IN - 6, OUT + 4, h * 15, h * 15 + 15)}"/>${bars}</g>`;
    });
    for (const [from, to, p] of limits(date)) {
      svg += `<path fill="none" stroke="var(--panel-muted)" stroke-width="4" stroke-linecap="round" d="${arc(OUT + 9, from / 4 + 1, Math.max(from / 4 + 1.5, to / 4 - 1))}"><title>${esc(`${p.name}, ${clock(p.from)} to ${clock(p.to)}`)}</title></path>`;
    }
    for (const h of [0, 6, 12, 18]) {
      const [x, y] = polar(OUT + 27, h * 15).split(" ");
      svg += `<text x="${x}" y="${y}">${esc(hourName(h))}</text>`;
    }
    if (date === data.today) {
      const now = new Date();
      const a = (now.getHours() * 60 + now.getMinutes()) / 4;
      svg += `<path stroke="var(--panel-fg)" stroke-width="2" stroke-linecap="round" d="M${polar(IN - 4, a)}L${polar(OUT + 4, a)}"/>`;
    }
    return `<div id="ring"><svg viewBox="0 0 400 400" role="group" aria-label="Time by hour">${svg}</svg><div class="face">${circle.orbit(mood(s, date))}</div></div>`;
  }

  // Weeks and months: a column per day.
  function columns(s) {
    const W = 800;
    const H = 230;
    const LEFT = 40;
    const top = Math.max(...s.days.map((d) => d.other + d.sink), 1);
    const step = [900, 1800, 3600, 7200, 10800, 14400, 21600].find((x) => top / x <= 4) || 28800;
    const max = Math.ceil(top / step) * step;
    const y = (secs) => 10 + (H - 40) * (1 - secs / max);
    const slot = (W - LEFT) / s.days.length;
    const width = Math.min(24, slot * 0.62);
    let svg = "";
    for (let v = 0; v <= max; v += step) {
      svg += `<path stroke="var(--grid)" d="M${LEFT} ${y(v)}H${W}"/><text x="${LEFT - 8}" y="${y(v) + 4}" text-anchor="end">${step < 3600 ? `${v / 60}m` : `${v / 3600}h`}</text>`;
    }
    s.days.forEach((day, i) => {
      const x = LEFT + slot * i + (slot - width) / 2;
      const parts = ["other", "sink"].filter((kind) => day[kind]);
      let base = 0;
      let bars = "";
      parts.forEach((kind, n) => {
        const y0 = y(base) - (n ? 2 : 0);
        const y1 = Math.min(y(base + day[kind]), y0 - 1.5);
        const r = n === parts.length - 1 ? Math.min(4, y0 - y1) : 0;
        bars += `<path fill="var(--${kind})" d="M${x} ${y0}V${y1 + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${y0}z"/>`;
        base += day[kind];
      });
      const date = fromKey(day.date);
      const name = range === 7 ? date.toLocaleDateString(undefined, { weekday: "short" }) : (s.days.length - 1 - i) % 5 === 0 ? date.toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "";
      svg += `<g class="col" tabindex="0" role="button" data-day="${day.date}" aria-label="${esc(`${date.toLocaleDateString()}: ${duration(day.other + day.sink)}. Show this day`)}"><rect class="hit" fill="transparent" rx="6" x="${LEFT + slot * i}" y="4" width="${slot}" height="${H - 10}"/>${bars}<text x="${x + width / 2}" y="${H - 10}" text-anchor="middle">${esc(name)}</text></g>`;
    });
    return `<div id="columns"><svg viewBox="0 0 ${W} ${H}" role="group" aria-label="Time by day">${svg}</svg></div>`;
  }

  // ----- the fun -------------------------------------------------------------------

  function mood(s, date) {
    const hour = new Date().getHours();
    if (date === data.today) {
      if (data.running.length && s.turned < 8) return s.focus >= 7200 ? "proud" : "focus";
      if (hour >= 23 || hour < 6) return "sleepy";
    }
    if (!s.total) return date === data.today ? "hello" : "sleepy";
    if (s.sink > 7200 && s.sink > s.total / 2) return "dizzy";
    if (s.focus >= 7200 && !s.breaks) return "proud";
    return "happy";
  }

  function fun(s) {
    if (!s.total) return back ? "Nothing here. You were out touching grass, I hope." : "A blank page! Browse a little and I'll start drawing.";
    const minutes = s.total / 60;
    const [top, secs] = s.ranked[0];
    const times = (n) => (n < 10 ? (Math.round(n * 10) / 10).toLocaleString() : Math.round(n).toLocaleString());
    const lines = [];
    if (minutes >= 8) lines.push(`That's ${plural(Math.round(minutes / 4), "soft-boiled egg")}, one after the other.`);
    if (minutes >= 40) lines.push(`You could have flown ${times(minutes / 92)} times around the Earth on the Space Station.`);
    if (minutes >= 60) lines.push(`That's Titanic ${times(minutes / 194)} times. The iceberg wins every time.`);
    if (minutes >= 20) lines.push(`Light went from the Sun to Earth ${times(minutes / 8.3)} times meanwhile.`);
    if (secs >= 600) lines.push(`${top} had you for ${duration(secs)}. Do they know how lucky they are?`);
    if (s.ranked.length >= 8) lines.push(`${s.ranked.length} different sites. A proper world tour.`);
    if (s.focus >= 3600) lines.push(`${duration(s.focus)} of focus. Orbit is impressed.`);
    if (s.turned >= 3) lines.push(`${s.turned} detours dodged. Ninja.`);
    return lines.length ? lines[Math.floor(funPick * lines.length)] : "Just getting started.";
  }

  function badges() {
    const all = Object.values(data.days);
    const perSite = (day) => Object.values(day.sites || {}).map((hours) => sum(Object.values(hours)));
    const between = (day, from, to) => sum(Object.values(day.sites || {}).flatMap((hours) => Object.entries(hours).filter(([h]) => h >= from && h < to).map(([, secs]) => secs)));
    const most = (f) => Math.max(0, ...all.map(f));
    const total = (name) => sum(all.map((d) => d[name] || 0));
    return [
      ["🚀", "Lift-off", "An hour of focus", total("focus") / 3600],
      ["🪐", "Deep space", "50 hours of focus", total("focus") / 180000],
      ["🔥", "On fire", "5 good days in a row", streak() / 5],
      ["🥷", "Ninja", "Dodge 25 detours", total("turned_away") / 25],
      ["🧘", "Zen", "2 hours of focus in a day, no detours", most((d) => (d.turned_away || d.breaks ? 0 : (d.focus || 0) / 7200))],
      ["🐇", "Rabbit hole", "2 hours on one site in a day", most((d) => Math.max(0, ...perSite(d)) / 7200)],
      ["🧭", "Explorer", "25 sites in a day", most((d) => perSite(d).length / 25)],
      ["🐦", "Early bird", "Half an hour before 7", most((d) => between(d, 4, 7) / 1800)],
      ["🦉", "Night owl", "Half an hour after midnight", most((d) => between(d, 0, 4) / 1800)],
    ];
  }

  // ----- drawing ----------------------------------------------------------------------

  function draw() {
    const dates = shownDays();
    const s = summary(dates);
    const day = range === 1 ? dates[0] : null;
    const first = fromKey(dates[0]);
    const last = fromKey(dates.at(-1));
    const short = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    $("title").textContent = day
      ? back === 0 ? "Your day" : back === 1 ? "Yesterday" : first.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
      : back === 0 ? (range === 7 ? "Your week" : "Your 30 days") : `${short(first)} – ${short(last)}`;
    for (const b of $("range").children) b.setAttribute("aria-pressed", Number(b.dataset.range) === range);
    const oldest = Object.keys(data.days)[0] || data.today;
    $("prev").disabled = dates[0] <= oldest;
    $("next").disabled = back === 0;

    $("hero").classList.toggle("wide", !day);
    circle.html($("chart"), day ? ring(s, day) : columns(s));
    $("total").textContent = s.total ? duration(s.total) : "0 min";
    $("fun").textContent = fun(s);
    const sinks = data.periods.some((p) => p.sites.length);
    $("legend").innerHTML = sinks
      ? `<span><i></i>Everything else</span><span><i class="sink"></i>Sites on your lists</span>${day && limits(day).length ? '<span><i class="hours"></i>Off-limits hours</span>' : ""}`
      : "";
    const tiles = [];
    if (range > 1) tiles.push([duration(s.total / Math.max(1, s.days.filter((d) => d.other + d.sink).length)), "on a typical day"]);
    if (sinks) tiles.push([duration(s.sink), "on your lists"], [duration(s.focus), "of focus"], [s.turned.toLocaleString(), s.turned === 1 ? "detour dodged" : "detours dodged"], [`🔥 ${streak()}`, "good days in a row"]);
    else tiles.push([s.ranked.length.toLocaleString(), s.ranked.length === 1 ? "site" : "sites"]);
    $("tiles").innerHTML = tiles.map(([value, name]) => `<div class="tile"><b>${esc(value)}</b><span>${esc(name)}</span></div>`).join("");

    // Sites
    $("sites-card").hidden = !s.total;
    const listed = showAll ? s.ranked : s.ranked.slice(0, SOME);
    const longest = s.ranked[0]?.[1] || 1;
    circle.html(
      $("sites"),
      listed
        .map(([host, secs]) => {
          const sink = isSink(host);
          const title = sink ? `${host} is on your lists` : `Put ${host} off limits`;
          return `<div class="site${sink ? " sink" : ""}">${circle.icon({ url: `https://${host}` }, 24)}<span class="ellipsis" title="${esc(host)}">${esc(host)}</span><div class="track"><div class="fill" style="width:${(100 * secs) / longest}%"></div></div><span class="time">${esc(duration(secs))}</span><button class="limit" data-limit="${esc(host)}" title="${esc(title)}" aria-label="${esc(title)}">${sink ? "🚧" : "＋"}</button></div>`;
        })
        .join(""),
    );
    $("all").hidden = s.ranked.length <= SOME;
    $("all").textContent = showAll ? "Show fewer" : `Show all ${s.ranked.length}`;
    const rows = day
      ? s.hours.map((h, i) => [hourName(i), h.other, h.sink]).filter((r) => r[1] + r[2])
      : s.days.map((d) => [fromKey(d.date).toLocaleDateString(), d.other, d.sink]);
    $("table").lastElementChild.innerHTML = `<table><tr><th>${day ? "Hour" : "Day"}</th><th>Everything else</th><th>On your lists</th></tr>${rows.map(([n, a, b]) => `<tr><td>${esc(n)}</td><td>${a ? esc(duration(a)) : "–"}</td><td>${b ? esc(duration(b)) : "–"}</td></tr>`).join("")}</table>`;

    const list = badges();
    $("earned").textContent = `${list.filter((b) => b[3] >= 1).length} of ${list.length}`;
    $("badges").innerHTML = list
      .map(([emoji, name, how, done]) => `<div class="badge${done >= 1 ? "" : " locked"}"><i>${emoji}</i><div class="grow"><b>${name}</b><small>${how}</small>${done >= 1 ? "" : `<div class="meter" role="progressbar" aria-label="${name}" aria-valuenow="${Math.floor(done * 100)}"><div style="width:${Math.min(100, done * 100)}%"></div></div>`}</div></div>`)
      .join("");
    $("collect").setAttribute("aria-checked", data.collect);
    $("clear").textContent = clearing ? "Click again to clear" : "Clear statistics";
    $("clear").classList.toggle("sure", clearing);
  }

  const time = (minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

  function drawPeriods() {
    $("add").hidden = !data.periods.length;
    if (!data.periods.length) {
      $("periods").innerHTML = `<div class="starter">${circle.orbit("guard")}<div><b>Want a bouncer?</b><p class="muted">Pick some hours and the sites that eat them. I'll stand at the door, politely. Your pages stay safe behind me.</p>
        <div class="starters">${Object.keys(STARTERS).map((name) => `<button class="button" data-start="${name}">${name}</button>`).join("")}</div></div></div>`;
      return;
    }
    $("periods").innerHTML = data.periods
      .map((p, i) => {
        const packs = Object.keys(PACKS).filter((name) => PACKS[name].some((s) => !p.sites.includes(s)));
        return `<div class="period${p.enabled ? "" : " off"}" data-i="${i}">
        <div class="line">
          <input class="emoji" data-set="emoji" value="${esc(p.emoji)}" maxlength="8" aria-label="Emoji">
          <input class="name" data-set="name" value="${esc(p.name)}" maxlength="40" aria-label="Name">
          ${data.running.includes(p.id) ? '<span class="live">On now</span>' : ""}
          <button class="switch" role="switch" data-do="enable" aria-checked="${p.enabled}" aria-label="Turn ${esc(p.name)} on or off"></button>
        </div>
        <div class="line">
          <div class="days">${DAY_LETTERS.map((d, n) => `<button data-day-toggle="${n}" aria-pressed="${p.days.includes(n)}" aria-label="${d.toLocaleDateString(undefined, { weekday: "long" })}">${esc(d.toLocaleDateString(undefined, { weekday: "narrow" }))}</button>`).join("")}</div>
          <input type="time" data-set="from" value="${time(p.from)}" aria-label="From"> to <input type="time" data-set="to" value="${time(p.to)}" aria-label="To">
          ${p.to <= p.from ? '<span class="muted">the next day</span>' : ""}
          <span class="grow"></span>
          <select data-set="allowance" aria-label="Time allowed on these sites">${[...new Set([0, 5, 10, 15, 30, 60, p.allowance])].sort((a, b) => a - b).map((m) => `<option value="${m}" ${m === p.allowance ? "selected" : ""}>${m ? `Allow ${m} minutes` : "Not at all"}</option>`).join("")}</select>
        </div>
        <div class="chips">${p.sites.map((s) => `<span class="chip">${esc(s)}<button data-remove-site="${esc(s)}" aria-label="Remove ${esc(s)}">×</button></span>`).join("")}
          <form><input name="site" placeholder="${p.sites.length ? "Add a site" : "Which sites? Try youtube.com"}" aria-label="Add a site" autocomplete="off" spellcheck="false"></form></div>
        <div class="line">${packs.map((name) => `<button class="pack" data-pack="${name}">+ ${name}</button>`).join("")}<span class="grow"></span>
          <button class="button danger${removing === i ? " sure" : ""}" data-do="remove">${removing === i ? "Click again to remove" : "Remove"}</button></div>
      </div>`;
      })
      .join("");
  }

  // ----- changes ------------------------------------------------------------------------

  async function load() {
    const next = await (await fetch("circle://ui/api/usage")).json();
    // Not under your fingers.
    const busy = $("periods").contains(document.activeElement) && document.activeElement.matches("input, select");
    const redraw = !data || (!busy && JSON.stringify([next.periods, next.running]) !== JSON.stringify([data.periods, data.running]));
    data = busy ? { ...next, periods: data.periods } : next;
    draw();
    if (redraw) drawPeriods();
    document.querySelector("main").hidden = false;
  }

  let saving = Promise.resolve();
  function save() {
    draw();
    const message = { cmd: "set_usage", collect: data.collect, periods: data.periods };
    // Sent in order; then the browser says what it made of it.
    saving = saving.then(() => circle.send(message)).then(() => new Promise((done) => setTimeout(done, 80))).then(load);
    return saving;
  }

  // Focus stays on the control that was used, though it is drawn again.
  function changePeriods(change, again) {
    change();
    drawPeriods();
    if (again) $("periods").querySelector(again)?.focus();
    save();
  }

  const siteFrom = (text) => {
    try {
      const { hostname } = new URL(/:\/\//.test(text) ? text : `https://${text.trim()}`);
      return hostname.includes(".") ? hostname.replace(/^www\./, "") : null;
    } catch {
      return null;
    }
  };

  $("periods").addEventListener("click", (event) => {
    const start = event.target.closest("[data-start]")?.dataset.start;
    if (start) return changePeriods(() => data.periods.push({ id: 0, enabled: true, ...structuredClone(STARTERS[start]) }));
    const button = event.target.closest("button");
    const i = Number(button?.closest("[data-i]")?.dataset.i);
    const p = data.periods[i];
    const asked = removing;
    removing = null;
    if (!button || !p) return asked === null ? undefined : drawPeriods();
    const { dayToggle, removeSite, pack } = button.dataset;
    const at = `[data-i="${i}"]`;
    if (dayToggle) {
      const n = Number(dayToggle);
      changePeriods(() => (p.days = p.days.includes(n) ? p.days.filter((d) => d !== n) : [...p.days, n]), `${at} [data-day-toggle="${n}"]`);
    } else if (removeSite) changePeriods(() => (p.sites = p.sites.filter((s) => s !== removeSite)), `${at} [name=site]`);
    else if (pack) changePeriods(() => (p.sites = [...new Set([...p.sites, ...PACKS[pack]])]), `${at} [name=site]`);
    else if (button.dataset.do === "enable") changePeriods(() => (p.enabled = !p.enabled), `${at} [data-do=enable]`);
    else if (button.dataset.do === "remove") {
      if (asked === i) return changePeriods(() => data.periods.splice(i, 1));
      removing = i;
      drawPeriods();
      $("periods").querySelector(`${at} [data-do=remove]`).focus();
    }
  });
  $("periods").addEventListener("change", (event) => {
    const field = event.target.dataset.set;
    const p = data.periods[Number(event.target.closest("[data-i]")?.dataset.i)];
    if (!field || !p) return;
    let value = event.target.value;
    if (field === "from" || field === "to") {
      const [h, m] = value.split(":").map(Number);
      if (Number.isNaN(h + m)) return drawPeriods();
      value = h * 60 + m;
    } else if (field === "allowance") value = Number(value);
    p[field] = value;
    save();
  });
  $("periods").addEventListener("submit", (event) => {
    event.preventDefault();
    const i = event.target.closest("[data-i]").dataset.i;
    const p = data.periods[Number(i)];
    const input = event.target.elements.site;
    const sites = input.value.split(/[\s,]+/).filter(Boolean).map(siteFrom);
    if (!sites.length || sites.includes(null)) {
      input.setCustomValidity("Type a site, such as youtube.com");
      input.reportValidity();
      input.addEventListener("input", () => input.setCustomValidity(""), { once: true });
      return;
    }
    changePeriods(() => (p.sites = [...new Set([...p.sites, ...sites])]), `[data-i="${i}"] [name=site]`);
  });
  $("add").addEventListener("click", () => {
    changePeriods(() => data.periods.push({ id: 0, name: "Focus time", emoji: "🎯", days: [0, 1, 2, 3, 4], from: 540, to: 720, sites: [], allowance: 0, enabled: true }));
    $("periods").lastElementChild.querySelector(".name").select();
  });

  // From the list of sites: onto the first list, or off all of them.
  $("sites").addEventListener("click", (event) => {
    const host = event.target.closest("[data-limit]")?.dataset.limit;
    if (!host) return;
    if (!data.periods.length) {
      changePeriods(() => data.periods.push({ id: 0, enabled: true, ...structuredClone(STARTERS["💼 Work"]), sites: [host] }));
      return $("focus").scrollIntoView({ behavior: "smooth" });
    }
    changePeriods(() => {
      if (!isSink(host)) return data.periods[0].sites.push(host);
      for (const p of data.periods) p.sites = p.sites.filter((s) => host !== s && !host.endsWith(`.${s}`));
    });
  });

  $("range").addEventListener("click", (event) => {
    if (!event.target.dataset.range) return;
    range = Number(event.target.dataset.range);
    back = 0;
    draw();
  });
  const move = (by) => {
    back = Math.max(0, back + by);
    funPick = Math.random();
    draw();
  };
  $("prev").addEventListener("click", () => move(1));
  $("next").addEventListener("click", () => move(-1));
  $("all").addEventListener("click", () => {
    showAll = !showAll;
    draw();
  });
  $("collect").addEventListener("click", () => {
    data.collect = !data.collect;
    save();
  });
  $("clear").addEventListener("click", async () => {
    clearing = !clearing;
    if (clearing) return draw();
    await circle.send({ cmd: "clear_usage" });
    setTimeout(load, 100);
  });

  // ----- tooltips and opening a day ---------------------------------------------------------

  const tip = $("tip");
  function showTip(el, x, y) {
    let title, other, sink, sites = [];
    if (el.dataset.hour) {
      const h = Number(el.dataset.hour);
      const hour = summary(shownDays()).hours[h];
      [title, other, sink] = [`${hourName(h)} – ${hourName((h + 1) % 24)}`, hour.other, hour.sink];
      sites = Object.entries(hour.sites).sort((a, b) => b[1] - a[1]).slice(0, 3);
    } else {
      const day = summary([el.dataset.day]).days[0];
      [title, other, sink] = [fromKey(day.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }), day.other, day.sink];
    }
    if (el.dataset.hour && !other && !sink) return hideTip();
    tip.innerHTML = `<b>${esc(duration(other + sink))}</b> ${esc(title)}${other ? `<div><i></i>${esc(duration(other))} everything else</div>` : ""}${sink ? `<div><i class="sink"></i>${esc(duration(sink))} on your lists</div>` : ""}${sites.map(([host, secs]) => `<div class="ellipsis">${esc(host)}: ${esc(duration(secs))}</div>`).join("")}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(x + 14, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${Math.max(8, Math.min(y + 14, innerHeight - tip.offsetHeight - 8))}px`;
  }
  const hideTip = () => (tip.hidden = true);
  $("chart").addEventListener("pointermove", (event) => {
    const el = event.target.closest("[data-hour], [data-day]");
    if (el) showTip(el, event.clientX, event.clientY);
    else hideTip();
  });
  $("chart").addEventListener("pointerleave", hideTip);
  $("chart").addEventListener("focusin", (event) => {
    const el = event.target.closest("[data-hour], [data-day]");
    if (!el?.matches(":focus-visible")) return;
    const r = el.getBoundingClientRect();
    showTip(el, r.left + r.width / 2, r.top + r.height / 2);
  });
  $("chart").addEventListener("focusout", hideTip);
  const openDay = (event) => {
    const day = event.target.closest("[data-day]")?.dataset.day;
    if (!day) return;
    range = 1;
    back = Math.round((fromKey(data.today) - fromKey(day)) / 86400000);
    hideTip();
    draw();
  };
  $("chart").addEventListener("click", openDay);
  $("chart").addEventListener("keydown", (event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), openDay(event)));

  load();
  setInterval(() => document.visibilityState === "visible" && load(), 10000);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && load());
})();
