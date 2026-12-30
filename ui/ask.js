// The card that asks whether a site may use something. Circle shows it over
// the page that asks.
(() => {
  const card = document.getElementById("card");
  // What the site wants to do, by what Circle calls it.
  const WANTS = {
    camera: "use your camera",
    microphone: "use your microphone",
    "your screen": "record your screen",
    "your location": "know where you are",
    notifications: "show notifications",
    "the clipboard": "read what you copied",
    "MIDI devices": "use your MIDI devices",
    "multiple downloads": "download several files",
    "storage access": "use its cookies on this page",
    "window management": "arrange windows on your screens",
  };
  // A page can time its question to land under a click meant for the page.
  const TOO_SOON_MS = 500;
  let asked = null;
  let since = 0;

  const list = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
  function wants(ask) {
    if (ask.app) return `open ${ask.app}`;
    if (ask.kinds.includes("camera") && ask.kinds.includes("microphone") && ask.kinds.length === 2) return "use your camera and microphone";
    return list(ask.kinds.map((k) => WANTS[k] || `use ${k}`));
  }

  circle.render = (ask) => {
    if (ask) circle.setHue(ask.hue);
    if (ask?.id === asked?.id) return;
    asked = ask;
    if (!ask) return;
    since = performance.now();
    const host = circle.host(ask.origin) || "This page";
    card.innerHTML = `<h1 id="question">Let ${circle.esc(host)} ${circle.esc(wants(ask))}?</h1>
      <p>${ask.remember ? "You can change your answer in Settings, under Site permissions." : "It has to ask again next time."}</p>
      <div class="actions"><button data-answer="block">Block</button>${
        ask.remember ? '<button data-answer="once">This time</button>' : ""
      }<button class="primary" data-answer="allow">Allow</button></div>`;
    requestAnimationFrame(() => circle.send({ cmd: "ask_size", width: Math.ceil(card.offsetWidth), height: Math.ceil(card.offsetHeight) }));
  };

  card.addEventListener("click", (event) => {
    const answer = event.target.closest("[data-answer]")?.dataset.answer;
    if (!answer || !asked || performance.now() - since < TOO_SOON_MS) return;
    circle.send({ cmd: "permission", id: asked.id, allow: answer !== "block", once: answer === "once" });
  });

  circle.send({ cmd: "ready", from: "ask" });
})();
