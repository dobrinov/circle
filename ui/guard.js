// Covers a site that is off limits right now.
(() => {
  const $ = (id) => document.getElementById(id);
  const HOLD_MS = 5000;
  const LINES = [
    "Not on my watch",
    "This isn't the tab you're looking for",
    "Nice try, though",
    "You shall not scroll",
    "Past you had other plans",
    "It'll still be there later",
    "Plot twist: back to work",
    "The algorithm can wait",
    "Nothing to see here. Honestly",
    "Your future self says thanks",
  ];
  const AFTER_BREAK = ["Break's over. Back in orbit", "Hope that was a good one", "And we're back"];
  const HELD = ["Keep holding…", "Really sure?", "Still here, huh", "Almost there…", "OK, OK…"];
  const pick = (list) => list[Math.floor(Math.random() * list.length)];

  let state = null;
  let line = null;

  const clock = (minute) => {
    const date = new Date();
    date.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  };
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  circle.render = (next) => {
    state = next;
    circle.setHue(state.private ? 268 : state.hue);
    const { period, today } = state;
    line ??= pick(period.after_break ? AFTER_BREAK : LINES);
    if (!$("orbit").firstChild) $("orbit").innerHTML = circle.orbit("guard");
    $("line").textContent = line;
    const name = `${period.emoji} ${period.name}`.trim();
    const used = period.allowance ? `You've used your ${plural(period.allowance, "minute")}. ` : "";
    $("why").innerHTML = `${circle.esc(used)}<b>${circle.esc(state.host)}</b> is off limits during <b>${circle.esc(name)}</b>, until ${circle.esc(clock(period.until))}. The page is safe behind me.`;
    $("break").firstChild.textContent = `Hold for a ${state.break_minutes}-minute break`;
    const facts = [];
    if (today.focus >= 60) facts.push(`${plural(Math.floor(today.focus / 60), "minute")} of focus`);
    if (today.turned_away) facts.push(`${plural(today.turned_away, "detour")} dodged`);
    if (today.breaks) facts.push(plural(today.breaks, "break"));
    $("today").textContent = facts.length ? `Today: ${facts.join(" · ")}` : "";
    document.querySelector("main").hidden = false;
  };

  // A break takes a few seconds of holding: long enough to change your mind.
  const button = $("break");
  button.style.setProperty("--hold", `${HOLD_MS}ms`);
  let timers = [];
  const release = () => {
    if (!button.classList.contains("held")) return;
    timers.forEach(clearTimeout);
    button.classList.remove("held");
    $("hint").textContent = "Good call.";
  };
  const hold = () => {
    if (button.classList.contains("held")) return;
    button.classList.add("held");
    timers = HELD.map((text, i) => setTimeout(() => ($("hint").textContent = text), (i * HOLD_MS) / HELD.length));
    timers.push(
      setTimeout(() => {
        button.classList.remove("held");
        circle.send({ cmd: "guard_break", tab: state.tab });
      }, HOLD_MS),
    );
  };
  button.addEventListener("pointerdown", (e) => e.button === 0 && hold());
  for (const name of ["pointerup", "pointerleave", "pointercancel", "blur"]) button.addEventListener(name, release);
  button.addEventListener("keydown", (e) => {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (!e.repeat) hold();
  });
  button.addEventListener("keyup", release);

  $("close").addEventListener("click", () => state && circle.send({ cmd: "guard_close", tab: state.tab }));
  $("stats").addEventListener("click", () => circle.action("show_stats"));
  circle.send({ cmd: "guard_ready", tab: Number(location.search.slice(1)) });
})();
