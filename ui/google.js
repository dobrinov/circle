// Reads what Google answered for Gmail and Calendar favorites: Gmail's
// unread feed (Atom) and Calendar's plain agenda page (HTML, in English).
// Both are parsed into inert documents: nothing in them runs or loads.
circle.googleMail = (feed) => {
  const doc = new DOMParser().parseFromString(feed || "", "text/xml");
  const text = (el, tag) => el.getElementsByTagName(tag)[0]?.textContent.trim() || "";
  const count = Number(text(doc, "fullcount"));
  if (!doc.getElementsByTagName("feed").length || !Number.isFinite(count)) return null;
  const messages = [...doc.getElementsByTagName("entry")].map((entry) => ({
    subject: text(entry, "title") || "(no subject)",
    from: text(entry, "name") || text(entry, "email"),
    url: entry.getElementsByTagName("link")[0]?.getAttribute("href") || "",
  }));
  return { count, messages };
};

// "6:30am", "10am", "18:30" → minutes after midnight; anything else is all day.
circle.agendaMinutes = (time) => {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(time.trim());
  if (!m || (!m[2] && !m[3])) return null;
  let hour = Number(m[1]);
  if (m[3]) hour = (hour % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  return hour * 60 + Number(m[2] || 0);
};

circle.googleEvents = (html) => {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  const events = [];
  for (const section of doc.querySelectorAll(".date-section")) {
    const day = new Date(section.querySelector(".date")?.textContent || "");
    if (Number.isNaN(day.getTime())) continue;
    for (const row of section.querySelectorAll("tr.event")) {
      const minutes = circle.agendaMinutes(row.querySelector(".event-time")?.textContent || "");
      const start = new Date(day);
      if (minutes !== null) start.setHours(0, minutes);
      const eid = /[?&]eid=([\w-]+)/.exec(row.querySelector("a.event-link")?.getAttribute("href") || "");
      events.push({
        title: row.querySelector("span.event-summary")?.textContent.trim() || "(no title)",
        start,
        allDay: minutes === null,
        url: eid ? `https://calendar.google.com/calendar/event?eid=${eid[1]}` : "",
      });
    }
  }
  return events;
};

const SHOW_STARTED_MS = 10 * 60 * 1000; // a meeting that has just begun

circle.upcoming = (events, now = new Date()) => {
  const today = new Date(now).setHours(0, 0, 0, 0);
  return events.filter((e) => (e.allDay ? e.start >= today : e.start - now > -SHOW_STARTED_MS));
};

circle.clock = (date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

// "now", "in 12 min", "in 2 h", or the time if it's further off.
circle.until = (start, now = new Date()) => {
  const minutes = Math.ceil((start - now) / 60000);
  if (minutes <= 0) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  return circle.clock(start);
};

circle.dayName = (date, now = new Date()) => {
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });
};
