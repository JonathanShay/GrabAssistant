// Grab Assistant in the browser: capture the screen (or paste or drop a picture), mark it up, copy it.

import { Editor } from './editor.js';
import { grabScreen, selectArea, cropCanvas, canvasFromBlob } from './capture.js';
import { icon } from './icons.js';

const start = document.querySelector('.start');
/** Opened over another page by embed.js (index.html?embed=1, in a frame). */
const embedded = new URLSearchParams(location.search).has('embed') && window.parent !== window;
const editorRoot = document.querySelector('.editor');
const toastEl = document.querySelector('.toast');

for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));

let toastTimer = 0;
function toast(text, bad = false) {
  toastEl.textContent = text;
  toastEl.classList.toggle('bad', bad);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), bad ? 5000 : 2200);
}

// Opened from another page, Ctrl+S (and Save) hands the picture back to it instead of downloading.
const editor = new Editor(editorRoot, { onCopy: copy, onDownload: embedded ? saveToPage : download, onNew: capture, toast });

function show(picture) {
  start.hidden = true;
  editorRoot.hidden = false;
  editor.open(picture);
  editorRoot.querySelector('.stage').focus({ preventScroll: true });
}

/** Whether it's all right to replace the picture being edited. */
function mayReplace() {
  return editorRoot.hidden || !editor.dirty || confirm('Replace this picture? Your markup hasn’t been copied or downloaded.');
}

// ------------------------------------------------------------------ getting a picture

const canCapture = !!navigator.mediaDevices?.getDisplayMedia;
if (!canCapture) {
  for (const b of document.querySelectorAll('[data-act="capture"], [data-act="new"]')) b.disabled = true;
  document.querySelector('.start .why').textContent = 'This browser can’t capture the screen. Paste or drop a picture instead.';
}

async function capture() {
  if (!canCapture || !mayReplace()) return;
  let shot;
  try {
    shot = await grabScreen();
  } catch (e) {
    toast(`Couldn’t capture the screen: ${e.message}`, true);
    return;
  }
  if (!shot) return;
  const area = await selectArea(shot);
  if (!area) return;
  const whole = area.x === 0 && area.y === 0 && area.w === shot.width && area.h === shot.height;
  show(whole ? shot : cropCanvas(shot, area));
}

document.querySelector('.start [data-act="capture"]').addEventListener('click', capture);

async function openBlob(blob) {
  if (!mayReplace()) return;
  try {
    show(await canvasFromBlob(blob));
  } catch {
    toast('That picture couldn’t be opened.', true);
  }
}

addEventListener('paste', e => {
  if (e.target.closest?.('textarea, input')) return;
  const item = [...(e.clipboardData?.items ?? [])].find(i => i.type.startsWith('image/'));
  if (!item) return;
  e.preventDefault();
  openBlob(item.getAsFile());
});

addEventListener('dragover', e => {
  if ([...(e.dataTransfer?.items ?? [])].some(i => i.kind === 'file')) { e.preventDefault(); document.body.classList.add('dropping'); }
});
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', e => {
  document.body.classList.remove('dropping');
  const file = [...(e.dataTransfer?.files ?? [])].find(f => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();
  openBlob(file);
});

const fileInput = document.querySelector('.start input[type="file"]');
fileInput.addEventListener('change', () => { if (fileInput.files[0]) openBlob(fileInput.files[0]); fileInput.value = ''; });

// ------------------------------------------------------------------ getting it out

function pngBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('the picture couldn’t be made'))), 'image/png'));
}

async function copy() {
  if (!editor.base) return;
  try {
    // The picture is made while the clipboard waits, so the click still counts as the user's own.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob(editor.flatten()) })]);
    editor.dirty = false;
    toast('Copied · paste it anywhere');
  } catch (e) {
    toast(`Couldn’t copy (${e.message}). Download it instead.`, true);
  }
}

async function download() {
  if (!editor.base) return;
  const blob = await pngBlob(editor.flatten());
  const d = new Date(), two = n => String(n).padStart(2, '0');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `Grab Assistant ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  editor.dirty = false;
  toast('Downloaded');
}

addEventListener('beforeunload', e => { if (!embedded && !editorRoot.hidden && editor.dirty) e.preventDefault(); });

// ------------------------------------------------------------------ embedded in another page (embed.js)

// The page took the picture (of itself) and hands it over by message; Close hands control back.
function closeEmbedded() {
  if (!editorRoot.hidden && editor.dirty && !confirm('Close Grab Assistant? Your markup hasn’t been copied or downloaded.')) return;
  window.parent.postMessage({ type: 'grab-assistant:close' }, '*');
}

/** Save: the marked-up picture goes back to the page that opened the editor, which closes it. */
async function saveToPage() {
  if (!editor.base) return;
  const canvas = editor.flatten();
  const picture = await pngBlob(canvas);
  editor.dirty = false;
  window.parent.postMessage({ type: 'grab-assistant:save', picture, width: canvas.width, height: canvas.height }, '*');
}

if (embedded) {
  document.body.classList.add('embedded');
  // White label (embed.js data-branding="none"): no name or icon.
  if (new URLSearchParams(location.search).get('brand') === '0') {
    document.body.classList.add('unbranded');
    document.title = 'Picture editor';
  }
  start.hidden = true;
  editorRoot.querySelector('[data-act="close"]').addEventListener('click', closeEmbedded);
  editorRoot.querySelector('[data-act="save"]').addEventListener('click', saveToPage);
  addEventListener('message', async e => {
    if (e.source !== window.parent || e.data?.type !== 'grab-assistant:picture' || !(e.data.picture instanceof Blob)) return;
    let shot;
    try {
      shot = await canvasFromBlob(e.data.picture);
    } catch {
      window.parent.postMessage({ type: 'grab-assistant:close' }, '*');
      return;
    }
    const area = await selectArea(shot);
    if (!area) { window.parent.postMessage({ type: 'grab-assistant:close' }, '*'); return; }
    const whole = area.x === 0 && area.y === 0 && area.w === shot.width && area.h === shot.height;
    show(whole ? shot : cropCanvas(shot, area));
  });
  window.parent.postMessage({ type: 'grab-assistant:ready' }, '*');
}
