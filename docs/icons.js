// Grab Assistant's line icons (src/Icons.cs), on the same 24×24 grid, as SVG.

const body = {
  select: '<path d="M6 3.5V19l4.3-4 2.9 6 2.6-1.2-2.9-5.9 5.7-.3z"/>',
  arrow: '<path d="M5 19 18 6M10.5 6H18v7.5"/>',
  line: '<path d="M5 19 19 5"/>',
  box: '<rect x="4" y="5.5" width="16" height="13" rx="2.5"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>',
  pen: '<path d="M15.5 4.5l4 4L9 19l-4.5.5L5 15zM13.5 6.5l4 4"/>',
  highlight: '<path d="M8.5 14.5l7-10 4 3-7 10zM8.5 14.5 7 18l2.5 1.3 3-1.8M3.5 21.3h17"/>',
  text: '<path d="M5.5 5.5h13M12 5.5V19M9.5 19h5"/>',
  step: '<circle cx="12" cy="12" r="8.5"/><path d="M10.2 9.2l2.4-1.6v8.8"/>',
  blur: [255, 110, 200, 90, 255, 140, 200, 120, 255].map((a, k) => {
    const i = k % 3, j = Math.floor(k / 3);
    return `<rect x="${4 + i * 5.6}" y="${4 + j * 5.6}" width="4.6" height="4.6" rx="1" fill="currentColor" stroke="none" opacity="${(a / 255).toFixed(2)}"/>`;
  }).join(''),
  crop: '<path d="M7 3v14h14M3 7h14v14"/>',
  // Hide sensitive text: lines of text, one covered by a solid bar, and a sparkle (it's done for you)
  redact: '<path d="M4 6h12M4 18h8"/><rect x="3.5" y="9.5" width="14" height="5" rx="1.2" fill="currentColor" stroke="none"/><path d="M19.5 14.5c.3 1.6 1 2.3 2.5 2.5-1.5.2-2.2.9-2.5 2.5-.3-1.6-1-2.3-2.5-2.5 1.5-.2 2.2-.9 2.5-2.5z"/>',
  undo: '<path d="M9 4.5 4.5 9 9 13.5M4.5 9h10a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<g transform="matrix(-1 0 0 1 24 0)"><path d="M9 4.5 4.5 9 9 13.5M4.5 9h10a5.5 5.5 0 0 1 0 11H11"/></g>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2.5"/><path d="M4 15.5v-9A2.5 2.5 0 0 1 6.5 4h9"/>',
  save: '<path d="M12 4v10.5M7.5 10.5 12 15l4.5-4.5M4.5 15v4.5h15V15"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  camera: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="3.5"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4"/>',
  check: '<path d="M5 12.5l5 5 9-10.5"/>',
  // Capture in 3 seconds (src/Icons.cs Timer): a stopwatch
  timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M10 2.5h4"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  // Record the webcam (issue #42): a video camera
  webcam: '<rect x="3" y="7" width="12.5" height="10" rx="2.5"/><path d="M15.5 10.5 21 7.5v9l-5.5-3"/>',
  record: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.6" fill="currentColor" stroke="none"/>',
  scroll: '<rect x="5.5" y="3" width="13" height="18" rx="2.5"/><path d="M12 7.5v8M8.8 12.5 12 15.7l3.2-3.2"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>',
  flag: '<path d="M6 21V4M6 4h10l-2 4 2 4H6"/>',
  download: '<path d="M12 4v10.5M7.5 10.5 12 15l4.5-4.5M4.5 15v4.5h15V15"/>',
  // Settings (src/Icons.cs: Keyboard, Folder, Settings, ChevronDown), and the web's own for its sections
  keyboard: '<rect x="2.5" y="6" width="19" height="12.5" rx="2.5"/><g fill="currentColor" stroke="none"><circle cx="6.5" cy="9.3" r=".9"/><circle cx="10" cy="9.3" r=".9"/><circle cx="13.5" cy="9.3" r=".9"/><circle cx="17" cy="9.3" r=".9"/><circle cx="6.5" cy="12.3" r=".9"/><circle cx="10" cy="12.3" r=".9"/><circle cx="13.5" cy="12.3" r=".9"/><circle cx="17" cy="12.3" r=".9"/></g><path d="M8.5 15.5h7"/>',
  folder: '<path d="M3.5 6h6l2 2.5h9v10h-17z"/>',
  settings: '<path d="M4 7h7M15 7h5M4 12h2.5M10.5 12H20M4 17h9M17 17h3"/><circle cx="13" cy="7" r="2"/><circle cx="8.5" cy="12" r="2"/><circle cx="15" cy="17" r="2"/>',
  chevron: '<path d="M7 10l5 5 5-5"/>',
  mic: '<rect x="9" y="3.5" width="6" height="10.5" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  // Remove sound: the speaker and its waves, struck through (src/Icons.cs SoundOff)
  soundoff: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.8 7.8 0 0 1 0 11"/><path d="M3.5 3.5l17 17"/>',
  // Record sound: a sound wave (src/Icons.cs Wave)
  wave: '<path d="M3.5 12h1M7 9v6M10.5 5.5v13M14 8v8M17.5 10v4M20.5 12h0"/>',
  // Loop: round and round (two arrows chasing each other)
  loop: '<path d="M17 3l3.5 3.5L17 10"/><path d="M3.5 12v-1a4.5 4.5 0 0 1 4.5-4.5h12.5"/><path d="M7 21l-3.5-3.5L7 14"/><path d="M20.5 12v1a4.5 4.5 0 0 1-4.5 4.5H3.5"/>',
  theme: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor"/>',
  warn: '<path d="M12 4.5 21 19.5H3z"/><path d="M12 10v4.5M12 17.2v.1"/>',
  bad: '<circle cx="12" cy="12" r="8.5"/><path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.8v.1"/>',
  book: '<path d="M4 5.5c3-1 5.5-.5 8 1 2.5-1.5 5-2 8-1v13c-3-1-5.5-.5-8 1-2.5-1.5-5-2-8-1z"/><path d="M12 6.5v13"/>',
  heart: '<path d="M12 19.5s-7.5-4.4-7.5-10a4.2 4.2 0 0 1 7.5-2.6 4.2 4.2 0 0 1 7.5 2.6c0 5.6-7.5 10-7.5 10z"/>',
  external: '<path d="M14 4.5h5.5V10M19.5 4.5 11 13M10 6H5.5v12.5H18V14"/>',
  // History (src/Icons.cs): a clock with an arrow turning back, search, stars, the three views, trash, play.
  history: '<path d="M5.6 7.2A8.5 8.5 0 1 1 3.6 13"/><path d="M3.2 4.8 4.5 9l4.1-1"/><path d="M12 7.5V12l3 2"/>',
  search: '<circle cx="10.25" cy="10.25" r="6.25"/><path d="M14.6 14.6 20 20"/>',
  star: '<polygon points="12.00,3.80 14.29,9.64 20.56,10.02 15.71,14.01 17.29,20.08 12.00,16.70 6.71,20.08 8.29,14.01 3.44,10.02 9.71,9.64"/>',
  starFilled: '<polygon points="12.00,3.80 14.29,9.64 20.56,10.02 15.71,14.01 17.29,20.08 12.00,16.70 6.71,20.08 8.29,14.01 3.44,10.02 9.71,9.64" fill="currentColor"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6"/><rect x="13" y="13" width="7" height="7" rx="1.6"/>',
  compact: '<rect x="4.0" y="4.0" width="4.2" height="4.2" rx="1"/><rect x="4.0" y="9.8" width="4.2" height="4.2" rx="1"/><rect x="4.0" y="15.6" width="4.2" height="4.2" rx="1"/><rect x="9.8" y="4.0" width="4.2" height="4.2" rx="1"/><rect x="9.8" y="9.8" width="4.2" height="4.2" rx="1"/><rect x="9.8" y="15.6" width="4.2" height="4.2" rx="1"/><rect x="15.6" y="4.0" width="4.2" height="4.2" rx="1"/><rect x="15.6" y="9.8" width="4.2" height="4.2" rx="1"/><rect x="15.6" y="15.6" width="4.2" height="4.2" rx="1"/>',
  list: '<rect x="3.5" y="4.7" width="3.6" height="3.6" rx=".8"/><rect x="3.5" y="10.2" width="3.6" height="3.6" rx=".8"/><rect x="3.5" y="15.7" width="3.6" height="3.6" rx=".8"/><path d="M10 6.5h10.5M10 12h10.5M10 17.5h10.5"/>',
  trash: '<path d="M4 6.5h16M9 6.5 9.5 4h5l.5 2.5M6 6.5 7.2 20h9.6L18 6.5M10 10.5l.3 5.5M14 10.5l-.3 5.5"/>',
  play: '<path d="M8 5l11 7-11 7z" fill="currentColor"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>',
  // Make a wish / Report a problem (the desktop app's Ico.Sparkle, Ico.Bug, Ico.Send, Ico.Lock).
  sparkle: '<path d="M11 3.5c.7 4.2 2.3 5.8 6.5 6.5-4.2.7-5.8 2.3-6.5 6.5-.7-4.2-2.3-5.8-6.5-6.5 4.2-.7 5.8-2.3 6.5-6.5z"/><path d="M18.5 15v5M16 17.5h5"/>',
  bug: '<rect x="7" y="7.5" width="10" height="12.5" rx="5"/><path d="M12 11v9M9.5 7.8 8 5.5M14.5 7.8 16 5.5M7 11.5H3.5M7 15.5H4M17 11.5h3.5M17 15.5h3M8 18.8 5.5 21M16 18.8l2.5 2.2"/>',
  send: '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
};

/** The icon `name` as an inline SVG, drawn in the current text color. */
export function icon(name, stroke = 1.75) {
  return `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body[name]}</svg>`;
}
