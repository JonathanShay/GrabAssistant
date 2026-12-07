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
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
};

/** The icon `name` as an inline SVG, drawn in the current text colour. */
export function icon(name, stroke = 1.75) {
  return `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body[name]}</svg>`;
}
