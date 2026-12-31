// The shapes that say what an AI agent is doing: flat and dark with a thin
// white edge. Used on pages (agent-pointer.js) and in the sidebar.
(() => {
  if (window.agentFigure) return;
  // Drawn around the middle of a square of 100, of which VIEW shows.
  const VIEW = "18 18 64 64";
  const chevron = (y) => `<path class="line" d="M35 ${y}l15 13 15-13"/>`;
  const SHAPES = {
    think: '<circle cx="33" cy="50" r="6.5"/><circle cx="50" cy="50" r="6.5"/><circle cx="67" cy="50" r="6.5"/>',
    fly: '<path class="round" d="M36 35l31 11-13 7-7 14z"/>',
    tap: '<path d="M44 27a6 6 0 0 1 12 0v18c2-2 9-2 10 2 3-2 9 0 9 5v11c0 11-7 18-17 18h-5c-7 0-11-3-15-9l-9-14c-3-5 3-10 8-6l7 6z"/>',
    type: '<path class="line" d="M41 29c5 0 9 2 9 7 0-5 4-7 9-7M50 36v28M41 71c5 0 9-2 9-7 0 5 4 7 9 7"/>',
    read: '<g><circle class="line" cx="46" cy="46" r="13.5"/><path class="line" d="M56.5 56.5L68 68"/></g>',
    scroll: chevron(33) + chevron(51),
    rise: '<path class="line" d="M35 49l15-13 15 13M35 67l15-13 15 13"/>',
    load: '<path class="line" d="M50 31a19 19 0 1 1-19 19"/>',
    script: '<path class="line" d="M41 37L28 50l13 13M59 37l13 13-13 13"/>',
    look: '<path fill-rule="evenodd" d="M42 33h16l4 6h6a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6H32a6 6 0 0 1-6-6V45a6 6 0 0 1 6-6h6zM50 44a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19z"/>',
    wait: '<g><path class="round" d="M37 31h26c0 9-5 14-13 19 8 5 13 10 13 19H37c0-9 5-14 13-19-8-5-13-10-13-19z"/></g>',
    rest: '<rect x="35" y="33" width="11" height="34" rx="5.5"/><rect x="54" y="33" width="11" height="34" rx="5.5"/>',
    done: '<path class="line" pathLength="1" d="M33 51l12 12 23-25"/>',
    oops: '<path class="line" d="M39 40c0-14 23-14 23 0 0 8-12 8-12 17"/><circle cx="50" cy="70" r="5"/>',
  };
  /**
   * Makes elements of our own simple markup. Pages may forbid `innerHTML`
   * (Trusted Types), also to scripts of ours in them.
   */
  const build = (markup) => {
    const all = document.createDocumentFragment();
    let inside = all;
    for (const [, end, name, attributes, text] of markup.matchAll(/<(\/?)([a-z]+)([^>]*)>([^<]*)/g)) {
      if (end) inside = inside.parentNode;
      else {
        const svg = name === "svg" || inside instanceof SVGElement;
        const el = document.createElementNS(svg ? "http://www.w3.org/2000/svg" : "http://www.w3.org/1999/xhtml", name);
        for (const [, key, value] of attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) el.setAttribute(key, value || "");
        inside.append(el);
        if (!attributes.endsWith("/")) inside = el;
      }
      if (text.trim()) inside.append(text);
    }
    return all;
  };
  window.agentFigure = {
    build,
    /** `clip` is one of the shapes. */
    svg: (clip) => {
      const shape = SHAPES[clip] || SHAPES.think;
      return `<svg class="figure ${clip}" viewBox="${VIEW}" aria-hidden="true"><g class="shape"><g class="edge">${shape}</g><g>${shape}</g></g></svg>`;
    },
    css: `
      .figure { display: block; overflow: visible; color: #232b3d; filter: drop-shadow(0 1px 2px rgb(20 28 50 / 0.3)); }
      .figure .shape { fill: currentColor; stroke: none; }
      .figure .line { fill: none; stroke: currentColor; stroke-width: 8; stroke-linecap: round; stroke-linejoin: round; }
      .figure .round { stroke: currentColor; stroke-width: 8; stroke-linejoin: round; }
      /* So that it shows on dark pages. */
      .figure .edge { color: #fff; fill: #fff; }
      .figure .edge * { stroke: #fff; stroke-width: 6; stroke-linejoin: round; }
      .figure .edge .line, .figure .edge .round { stroke-width: 14; }
      .figure .shape, .figure .shape * { transform-box: view-box; transform-origin: 50px 50px; }
      .figure.think circle { animation: figure-hop 1.1s ease-in-out infinite; }
      .figure.think circle:nth-child(2) { animation-delay: 0.14s; }
      .figure.think circle:nth-child(3) { animation-delay: 0.28s; }
      .figure.tap .shape { animation: figure-press 0.5s ease-in-out; }
      .figure.type .shape { animation: figure-blink 0.8s ease-in-out infinite; }
      .figure.read .shape { animation: figure-search 1.6s ease-in-out infinite; }
      .figure.scroll .shape, .figure.rise .shape { animation: figure-down 0.7s ease-in-out infinite alternate; }
      .figure.rise .shape { animation-name: figure-up; }
      .figure.load .shape { animation: figure-turn 0.9s linear infinite; }
      .figure.look .shape { animation: figure-press 0.5s ease-in-out; }
      .figure.wait .shape { animation: figure-flip 2.4s ease-in-out infinite; }
      .figure.done .line { stroke-dasharray: 1 2; animation: figure-draw 0.4s ease-out backwards; }
      .figure.oops .shape { animation: figure-shake 0.5s ease-in-out; }
      @keyframes figure-hop { 0%, 60%, 100% { transform: none; } 30% { transform: translateY(-8px); } }
      @keyframes figure-press { 45% { transform: scale(0.82); } }
      @keyframes figure-blink { 50% { opacity: 0.35; } }
      @keyframes figure-search { 25% { transform: translate(-5px, 2px); } 75% { transform: translate(5px, -2px); } }
      @keyframes figure-down { from { transform: translateY(-4px); } to { transform: translateY(5px); } }
      @keyframes figure-up { from { transform: translateY(4px); } to { transform: translateY(-5px); } }
      @keyframes figure-turn { to { transform: rotate(360deg); } }
      @keyframes figure-flip { 0%, 60% { transform: none; } 85%, 100% { transform: rotate(180deg); } }
      @keyframes figure-draw { from { stroke-dashoffset: 1; } }
      @keyframes figure-shake { 25% { transform: rotate(-10deg); } 75% { transform: rotate(10deg); } }
      @media (prefers-reduced-motion: reduce) { .figure *, .figure { animation: none !important; } }`,
  };
})();
