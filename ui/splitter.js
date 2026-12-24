(() => {
  // Dragging reports the distance moved since the press; Circle resizes
  // DevTools from that (and moves this overlay along with the gap).
  const body = document.body;
  let start = null;
  // The same handle sits between two pages in split view (?split).
  const split = location.search === "?split";
  const grip = (phase, dx = 0, dy = 0) => circle.send({ cmd: split ? "split_grip" : "devtools_grip", phase, dx, dy });
  let isFolded = false;
  const fit = () => {
    const col = innerWidth < innerHeight;
    body.className = (col ? "col" : "row") + (start ? " dragging" : "") + (isFolded ? " folded" : "");
    document.documentElement.style.cursor = isFolded ? "pointer" : col ? "col-resize" : "row-resize";
  };
  addEventListener("resize", fit);
  fit();
  document.documentElement.addEventListener("pointerdown", (e) => {
    start = [e.screenX, e.screenY];
    document.documentElement.setPointerCapture(e.pointerId);
    e.preventDefault();
    fit();
    grip("start");
  });
  document.documentElement.addEventListener("pointermove", (e) => {
    if (start) grip("move", Math.round(e.screenX - start[0]), Math.round(e.screenY - start[1]));
  });
  const end = () => {
    if (start) grip("end");
    start = null;
    fit();
  };
  document.documentElement.addEventListener("pointerup", end);
  document.documentElement.addEventListener("pointercancel", end);
  if (split) {
    const HINT = "Drag to resize, or to the edge to collapse a side. Double-click for equal halves";
    document.documentElement.title = HINT;
    document.documentElement.addEventListener("dblclick", () => !isFolded && grip("reset"));
    // One page is collapsed: this is the handle that brings it back.
    window.folded = (on) => {
      isFolded = on;
      document.documentElement.title = on ? "Bring the other side back" : HINT;
      fit();
    };
    // Dev servers' striped frame, which this covers in the gap.
    // `shift` lines them up with the frame's, which start at the window's corner.
    window.stripes = (color, shift = 0) => {
      document.documentElement.style.background = color
        ? `repeating-linear-gradient(135deg, ${color} 0 4.243px, transparent 4.243px 8.485px) -${shift}px 0 / calc(100% + 12px) 100%`
        : "";
    };
    circle.send({ cmd: "ready", from: "splitgrip" });
  }
})();
