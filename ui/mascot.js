// Orbit, the little ring who keeps an eye on your time. `circle.orbit(mood)`
// draws it: happy, focus, proud, sleepy, guard, dizzy or hello.
circle.orbit = (mood = "happy") => {
  const line = 'fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"';
  const eyes = {
    happy: `<path ${line} d="M37 47q4-6 8 0M55 47q4-6 8 0"/>`,
    proud: `<path ${line} d="M37 47q4-6 8 0M55 47q4-6 8 0"/>`,
    hello: '<circle cx="41" cy="46" r="3.6"/><circle cx="59" cy="46" r="3.6"/>',
    focus: '<circle cx="41" cy="47" r="3.6"/><circle cx="59" cy="47" r="3.6"/>',
    guard: '<circle cx="41" cy="47" r="3.6"/><circle cx="59" cy="47" r="3.6"/>',
    sleepy: `<path ${line} d="M36 47q4.5 4 9 0M55 47q4.5 4 9 0"/>`,
    dizzy: `<path ${line} d="m37 43 7 7m0-7-7 7M56 43l7 7m0-7-7 7"/>`,
  }[mood];
  const mouth = {
    happy: `<path ${line} d="M43 57q7 7 14 0"/>`,
    proud: '<path d="M42 56h16q-1.5 10-8 10t-8-10z"/>',
    hello: `<path ${line} d="M43 57q7 7 14 0"/>`,
    focus: `<path ${line} d="M45 59h10"/>`,
    guard: `<path ${line} d="M44 60q6-4 12 0"/>`,
    sleepy: '<ellipse cx="50" cy="59" rx="3.5" ry="4"/>',
    dizzy: `<path ${line} d="M42 60q4-5 8 0t8 0"/>`,
  }[mood];
  const extra = {
    focus: `<path ${line} d="M30 34q0-17 20-17t20 17"/><rect x="24" y="33" width="9" height="17" rx="4.5"/><rect x="67" y="33" width="9" height="17" rx="4.5"/>`,
    guard: '<path d="M30 33q1-14 20-14t20 14l4 3q-24-5-48 0z"/><circle cx="50" cy="26" r="3.2" fill="#f2a600"/>',
    proud: '<path fill="#f2a600" d="m38 27-2-13 8 6 6-10 6 10 8-6-2 13z"/>',
    sleepy: `<g class="zzz"><path ${line} stroke-width="2.6" d="M74 26h8l-8 9h8M86 13h6l-6 7h6"/></g>`,
  }[mood] || "";
  const id = `orbit-${Math.random().toString(36).slice(2)}`;
  return `<svg class="orbit ${mood}" viewBox="0 0 100 100" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#4A6CFF"/><stop offset=".5" stop-color="#2A9BA3"/><stop offset="1" stop-color="#45C75B"/></linearGradient></defs>
    <circle cx="50" cy="50" r="36" fill="var(--orbit-face, #fff)" stroke="url(#${id})" stroke-width="9"/>
    <g fill="currentColor"><g class="eyes">${eyes}</g>${mouth}${extra}</g>
  </svg>`;
};
