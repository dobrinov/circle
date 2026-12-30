// The welcome page, opened once after install (and from Settings in the popup).
import { mountDemo } from "./demo.js";

const PLAYGROUND_URL = "http://127.0.0.1:47321/playground/";
const STEPS = [
  ["Welcome", "See it work"],
  ["Start the bridge", "Connect to Claude Code"],
  ["Pin Tweak", "Toolbar and shortcut"],
  ["Try it for real", "With your own agent"],
  ["You're set", "Tools and keys"],
];

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg).catch(() => null);

let step = 1;
let connected = false;
let simDemo = null;
let playDemo = null;

function renderSteps() {
  const list = $("step-list");
  list.replaceChildren(
    ...STEPS.map(([label, hint], i) => {
      const n = i + 1;
      const done = n < step || (n === 2 && connected && step !== 2);
      const btn = document.createElement("button");
      btn.className = `step${n === step ? " current" : ""}${done ? " done" : ""}`;
      if (n === step) btn.setAttribute("aria-current", "step");
      btn.addEventListener("click", () => go(n));
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = done ? "" : String(n);
      const text = document.createElement("span");
      text.className = "step-text";
      const l = document.createElement("strong");
      l.textContent = label;
      const s = document.createElement("span");
      s.textContent = hint;
      text.append(l, s);
      btn.append(num, text);
      return btn;
    }),
  );
  $("progress").textContent = `${STEPS.filter((_, i) => i + 1 < step || (i === 1 && connected && step !== 2)).length} of 5`;
}

function go(n) {
  step = Math.min(5, Math.max(1, n));
  try {
    sessionStorage.setItem("tweak:welcome-step", String(step));
  } catch {}
  render();
  window.scrollTo({ top: 0 });
}

function render() {
  for (const s of document.querySelectorAll("section[data-step]")) s.hidden = Number(s.dataset.step) !== step;
  renderSteps();

  $("status-dot").classList.toggle("on", connected);
  $("status-text").textContent = connected ? "Bridge connected" : "Bridge not running";
  $("waiting").hidden = connected;
  $("connected").hidden = !connected;

  $("back").hidden = step === 1;
  $("skip").hidden = !(step === 2 && !connected);
  $("next").hidden = step === 5;
  $("finish").hidden = step !== 5;
  $("next").textContent = step === 1 ? "Set it up" : step === 3 ? "Try it for real" : "Continue";

  // The demos only run while they're on screen.
  if (step === 1 && !simDemo) simDemo = mountDemo($("demo-sim"), { autoplay: true });
  if (step !== 1 && simDemo) {
    simDemo.destroy();
    simDemo = null;
  }

  const live = step === 4 && connected;
  $("live").hidden = !live;
  $("offline").hidden = step !== 4 || connected;
  const frame = $("playground");
  if (live && !frame.getAttribute("src")) frame.src = PLAYGROUND_URL;
  if (!live && frame.getAttribute("src")) frame.removeAttribute("src");
  if (step === 4 && !connected && !playDemo) playDemo = mountDemo($("demo-play"), { autoplay: false });
  if ((step !== 4 || connected) && playDemo) {
    playDemo.destroy();
    playDemo = null;
  }
}

// ---- bridge status ---------------------------------------------------------------

async function poll() {
  const settings = await send({ type: "getSettings" });
  const now = Boolean(settings?.bridge);
  if (now !== connected) {
    connected = now;
    render();
  }
}

// ---- controls --------------------------------------------------------------------

$("next").addEventListener("click", () => go(step + 1));
$("skip").addEventListener("click", () => go(step + 1));
$("back").addEventListener("click", () => go(step - 1));
$("to-bridge").addEventListener("click", () => go(2));
$("finish").addEventListener("click", async () => {
  await chrome.storage.local.set({ welcomed: true });
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id != null) chrome.tabs.remove(tab.id);
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText("npm install && npm run bridge");
    $("copy").textContent = "Copied";
    setTimeout(() => ($("copy").textContent = "Copy"), 1600);
  } catch {}
});

$("check").addEventListener("click", async () => {
  $("check").disabled = true;
  await send({ type: "reconnect" });
  setTimeout(async () => {
    await poll();
    $("check").disabled = false;
  }, 800);
});

$("open-tab").href = PLAYGROUND_URL;
$("reset-playground").addEventListener("click", async () => {
  const btn = $("reset-playground");
  btn.disabled = true;
  btn.textContent = "Resetting…";
  const res = await send({ type: "playgroundReset" });
  btn.disabled = false;
  btn.textContent = res?.ok ? "Reset the app" : "Couldn't reset";
  $("playground").src = PLAYGROUND_URL;
});

try {
  step = Number(sessionStorage.getItem("tweak:welcome-step")) || 1;
} catch {}
render();
poll();
setInterval(poll, 1500);
