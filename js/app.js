import { detectFormat, formatLabel, isVideoFormat, readSummary, writeMetadata } from './lib/metadata.js';
import { DEVICES, PLACES, resolveDevice } from './lib/presets.js';
import {
  isoLocalString,
  isValidTimeZone,
  parseLocalInput,
  seededRandom,
  tzOffsetMinutes,
  utcToWall,
  wallFields,
  wallToUtc,
} from './lib/util.js';
import { makeZip } from './lib/zip.js';

const $ = (id) => document.getElementById(id);
const DAY = 86400000;
const MIN_WALL = Date.UTC(1971, 0, 1);
const MAX_WALL = Date.UTC(2099, 11, 31, 23, 59, 59);

const DEFAULTS = Object.freeze({
  dateMode: 'shift',
  days: 2,
  hours: 0,
  minutes: 0,
  dir: -1,
  exact: null,
  place: 'nicasio',
  lat: 40.42995,
  lon: -3.69845,
  alt: 690,
  tz: 'Europe/Madrid',
  jitter: true,
  device: 'iphone15pro',
  make: 'Apple',
  model: 'iPhone 15 Pro',
  strip: true,
});

let settings = { ...DEFAULTS };
const items = [];
let queue = Promise.resolve();

// ---------------------------------------------------------------------------
// Small helpers

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) el.append(c);
  return el;
}

function icon(name, cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function uid() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function offsetLabel(min) {
  const sign = min < 0 ? '−' : '+';
  const a = Math.abs(min);
  const hh = Math.floor(a / 60);
  const mm = a % 60;
  return `UTC${sign}${hh}${mm ? `:${String(mm).padStart(2, '0')}` : ''}`;
}

let dateFmt;
function formatWall(wall) {
  if (!dateFmt) {
    dateFmt = new Intl.DateTimeFormat('es-ES', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZone: 'UTC',
    });
  }
  return dateFmt.format(new Date(wall));
}

function describeDate(d, tz) {
  if (!d) return null;
  if (d.wall != null) return formatWall(d.wall) + (d.offset != null ? ` (${offsetLabel(d.offset)})` : '');
  if (d.utc != null) return `${formatWall(utcToWall(d.utc, tz))} (${offsetLabel(tzOffsetMinutes(d.utc, tz))})`;
  return null;
}

function describePlace(lat, lon) {
  if (lat == null || lon == null) return null;
  let p = null;
  let best = 0.006; // ≈ 600 m
  for (const x of PLACES) {
    if (x.lat == null) continue;
    const d = Math.hypot(x.lat - lat, x.lon - lon);
    if (d < best) {
      best = d;
      p = x;
    }
  }
  const coords = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  return p ? `${p.label.split(',')[0]} · ${coords}` : coords;
}

function describeDevice(make, model) {
  if (!make && !model) return null;
  if (make && model && model.toLowerCase().startsWith(make.toLowerCase())) return model;
  return [make, model].filter(Boolean).join(' ');
}

function friendlyError(e) {
  const msg = (e && e.message) || String(e);
  if (/NotReadable|could not be read|NotFound/i.test(msg)) return 'No se ha podido leer el archivo. Prueba a añadirlo otra vez.';
  if (/out of memory|allocation/i.test(msg)) return 'No hay memoria suficiente para procesar este archivo en este dispositivo.';
  return msg;
}

// ---------------------------------------------------------------------------
// Settings form

function fillSelects() {
  const place = $('place');
  for (const p of PLACES) place.append(h('option', { value: p.id, text: p.label }));

  const device = $('device');
  for (const d of DEVICES) device.append(h('option', { value: d.id, text: d.label }));

  let zones = [];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  const set = new Set(zones);
  for (const p of PLACES) if (p.tz) set.add(p.tz);
  set.add('UTC');
  try {
    set.add(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    /* ignore */
  }
  const tz = $('tz');
  [...set]
    .filter((z) => z && isValidTimeZone(z))
    .sort()
    .forEach((z) => tz.append(h('option', { value: z, text: z.replace(/_/g, ' ') })));
}

function defaultExact() {
  const now = Math.floor(Date.now() / 1000) * 1000;
  return utcToWall(now, settings.tz) - 2 * DAY;
}

function writeForm() {
  document.querySelector(`input[name="dateMode"][value="${settings.dateMode}"]`).checked = true;
  $('shift-days').value = settings.days;
  $('shift-hours').value = settings.hours;
  $('shift-minutes').value = settings.minutes;
  $('shift-dir').value = String(settings.dir);
  if (settings.exact == null) settings.exact = defaultExact();
  $('exact-date').value = isoLocalString(settings.exact);
  $('place').value = settings.place;
  $('lat').value = settings.lat != null ? String(settings.lat) : '';
  $('lon').value = settings.lon != null ? String(settings.lon) : '';
  $('lat').classList.remove('invalid');
  $('lon').classList.remove('invalid');
  $('tz').value = settings.tz;
  $('jitter').checked = settings.jitter;
  $('device').value = settings.device;
  $('make').value = settings.make;
  $('model').value = settings.model;
  $('strip').checked = settings.strip;
  syncVisibility();
}

function syncVisibility() {
  const exact = settings.dateMode === 'exact';
  $('shift-fields').hidden = exact;
  $('shift-hint').hidden = exact;
  $('exact-fields').hidden = !exact;
  const noLoc = settings.place === 'none';
  $('coords').hidden = noLoc;
  $('jitter-row').hidden = noLoc;
  $('map-link').hidden = noLoc;
  if (!noLoc && settings.lat != null) {
    $('map-link').href = `https://www.openstreetmap.org/?mlat=${settings.lat}&mlon=${settings.lon}#map=14/${settings.lat}/${settings.lon}`;
  }
  const parts = [];
  if (settings.days) parts.push(`${settings.days} día${settings.days === 1 ? '' : 's'}`);
  if (settings.hours) parts.push(`${settings.hours} hora${settings.hours === 1 ? '' : 's'}`);
  if (settings.minutes) parts.push(`${settings.minutes} minuto${settings.minutes === 1 ? '' : 's'}`);
  $('shift-hint').textContent = parts.length
    ? `Cada archivo recibe su propia fecha: ${parts.join(', ').replace(/, ([^,]*)$/, ' y $1')} ${settings.dir < 0 ? 'antes' : 'después'} de cuando se hizo.`
    : 'Cada archivo mantiene su fecha y hora originales.';
}

function intIn(el, min, max) {
  const v = parseInt(el.value, 10);
  if (!Number.isFinite(v)) return 0;
  return Math.min(max, Math.max(min, v));
}

function parseCoord(el, limit) {
  const v = parseFloat(String(el.value).replace(',', '.').trim());
  const ok = Number.isFinite(v) && Math.abs(v) <= limit && /^\s*[-+]?\d+([.,]\d+)?\s*$/.test(el.value);
  el.classList.toggle('invalid', !ok);
  return ok ? v : null;
}

let reprocessTimer;
function settingsChanged() {
  syncVisibility();
  clearTimeout(reprocessTimer);
  reprocessTimer = setTimeout(() => {
    for (const it of items) if (it.format) scheduleProcess(it);
  }, 220);
}

function bindForm() {
  document.querySelectorAll('input[name="dateMode"]').forEach((r) =>
    r.addEventListener('change', () => {
      settings.dateMode = r.value;
      settingsChanged();
    }),
  );
  const shiftInputs = [
    ['shift-days', 'days', 36500],
    ['shift-hours', 'hours', 23],
    ['shift-minutes', 'minutes', 59],
  ];
  for (const [id, key, max] of shiftInputs) {
    $(id).addEventListener('input', () => {
      settings[key] = intIn($(id), 0, max);
      settingsChanged();
    });
    $(id).addEventListener('blur', () => {
      $(id).value = settings[key];
    });
  }
  $('shift-dir').addEventListener('change', () => {
    settings.dir = $('shift-dir').value === '1' ? 1 : -1;
    settingsChanged();
  });
  $('exact-date').addEventListener('change', () => {
    const w = parseLocalInput($('exact-date').value);
    const ok = w != null && w >= MIN_WALL && w <= MAX_WALL;
    $('exact-date').classList.toggle('invalid', !ok);
    if (!ok) return;
    settings.exact = w;
    settingsChanged();
  });

  $('place').addEventListener('change', () => {
    const p = PLACES.find((x) => x.id === $('place').value);
    settings.place = p.id;
    if (p.lat != null) {
      Object.assign(settings, { lat: p.lat, lon: p.lon, alt: p.alt, tz: p.tz });
      $('lat').value = p.lat;
      $('lon').value = p.lon;
      $('tz').value = p.tz;
      $('lat').classList.remove('invalid');
      $('lon').classList.remove('invalid');
    } else if (p.id === 'custom') {
      settings.alt = null;
      $('lat').focus();
    }
    settingsChanged();
  });
  const onCoord = () => {
    const lat = parseCoord($('lat'), 90);
    const lon = parseCoord($('lon'), 180);
    if (lat == null || lon == null) return;
    const preset = PLACES.find((x) => x.lat === lat && x.lon === lon);
    settings.lat = lat;
    settings.lon = lon;
    if (preset) {
      settings.place = preset.id;
      settings.alt = preset.alt;
    } else {
      settings.place = 'custom';
      settings.alt = null;
    }
    $('place').value = settings.place;
    settingsChanged();
  };
  $('lat').addEventListener('input', onCoord);
  $('lon').addEventListener('input', onCoord);
  $('tz').addEventListener('change', () => {
    settings.tz = $('tz').value;
    settingsChanged();
  });
  $('jitter').addEventListener('change', () => {
    settings.jitter = $('jitter').checked;
    settingsChanged();
  });

  $('device').addEventListener('change', () => {
    const d = DEVICES.find((x) => x.id === $('device').value);
    settings.device = d.id;
    if (d.id !== 'custom') {
      settings.make = d.make;
      settings.model = d.model;
      $('make').value = d.make;
      $('model').value = d.model;
    } else {
      $('make').focus();
    }
    settingsChanged();
  });
  const onDevText = () => {
    settings.make = $('make').value;
    settings.model = $('model').value;
    const match = DEVICES.find((d) => d.id !== 'custom' && d.make === settings.make.trim() && d.model === settings.model.trim());
    settings.device = match ? match.id : 'custom';
    $('device').value = settings.device;
    settingsChanged();
  };
  $('make').addEventListener('input', onDevText);
  $('model').addEventListener('input', onDevText);

  $('strip').addEventListener('change', () => {
    settings.strip = $('strip').checked;
    settingsChanged();
  });

  $('reset').addEventListener('click', () => {
    settings = { ...DEFAULTS };
    for (const it of items) {
      it.override = null;
      it.ui.overrideBox.hidden = true;
      it.ui.overrideBtn.hidden = false;
    }
    writeForm();
    settingsChanged();
    toast('Ajustes restablecidos');
  });
}

// ---------------------------------------------------------------------------
// Per-file computation

function baseWall(item, tz) {
  const d = item.summary && item.summary.date;
  if (d && d.wall != null) return d.wall;
  const utc = d && d.utc != null ? d.utc : item.file.lastModified || Date.now();
  return utcToWall(utc, tz);
}

function paramsFor(item) {
  const tz = settings.tz;
  let wall;
  if (item.override != null) wall = item.override;
  else if (settings.dateMode === 'exact') wall = settings.exact;
  else {
    const delta = settings.days * DAY + settings.hours * 3600000 + settings.minutes * 60000;
    wall = baseWall(item, tz) + settings.dir * delta;
  }
  wall = Math.floor(wall / 1000) * 1000;
  if (!(wall >= MIN_WALL && wall <= MAX_WALL)) throw new Error('La nueva fecha está fuera de rango (1971 – 2099). Cambia los ajustes de fecha.');

  let location = null;
  if (settings.place !== 'none' && settings.lat != null && settings.lon != null) {
    location = { lat: settings.lat, lon: settings.lon, alt: settings.alt };
    if (settings.jitter) {
      const r = seededRandom(`${item.id}:loc`);
      const dLat = (r() - 0.5) * 0.0018;
      const dLon = ((r() - 0.5) * 0.0018) / Math.max(0.2, Math.cos((settings.lat * Math.PI) / 180));
      location.lat = Math.max(-90, Math.min(90, +(settings.lat + dLat).toFixed(6)));
      location.lon = Math.max(-180, Math.min(180, +(settings.lon + dLon).toFixed(6)));
    }
  }
  const device = resolveDevice(settings.device, settings.make, settings.model, wallFields(wall).y);
  const subsec = Math.floor(seededRandom(`${item.id}:ss`)() * 1000);
  return { wall, tz, location, device, strip: settings.strip, subsec };
}

// ---------------------------------------------------------------------------
// Processing

function enqueue(fn) {
  queue = queue.then(fn).catch((e) => console.error(e));
  return queue;
}

function scheduleProcess(item) {
  if (item.removed || !item.format) return;
  const gen = ++item.gen;
  item.status = 'working';
  render(item);
  updateToolbar();
  enqueue(() => (gen === item.gen && !item.removed ? processItem(item, gen) : null));
}

async function analyze(item) {
  if (item.removed) return;
  try {
    const format = await detectFormat(item.file);
    if (!format) throw new Error('Este tipo de archivo no es compatible. Usa JPEG, HEIC, PNG, WebP, MOV o MP4.');
    item.summary = await readSummary(item.file, format);
    item.format = format;
    item.isVideo = isVideoFormat(format);
    render(item, true);
    scheduleProcess(item);
  } catch (e) {
    item.status = 'error';
    item.error = friendlyError(e);
    render(item, true);
    updateToolbar();
  }
}

async function processItem(item, gen) {
  try {
    const p = paramsFor(item);
    const out = await writeMetadata(item.file, item.format, { ...p, name: item.file.name });
    if (gen !== item.gen || item.removed) return;
    let outSummary = null;
    try {
      outSummary = await readSummary(out.blob, item.format === 'convert' ? 'jpeg' : item.format);
    } catch {
      outSummary = null;
    }
    if (gen !== item.gen || item.removed) return;
    if (item.outUrl) URL.revokeObjectURL(item.outUrl);
    item.outUrl = null;
    item.result = { ...out, wall: p.wall, utc: wallToUtc(p.wall, p.tz), params: p };
    item.outSummary = outSummary;
    item.status = 'ready';
    item.error = null;
  } catch (e) {
    if (gen !== item.gen || item.removed) return;
    item.status = 'error';
    item.error = friendlyError(e);
    item.result = null;
  }
  render(item);
  updateToolbar();
}

function addFiles(list) {
  if (document.documentElement.classList.contains('locked')) return;
  const files = [...list].filter((f) => f && f.size > 0);
  if (!files.length) return;
  for (const file of files) {
    const item = {
      id: uid(),
      file,
      format: null,
      isVideo: (file.type || '').startsWith('video/'),
      summary: null,
      status: 'reading',
      error: null,
      result: null,
      outSummary: null,
      override: null,
      gen: 0,
      removed: false,
      srcUrl: null,
      outUrl: null,
      el: null,
    };
    items.push(item);
    createCard(item);
    enqueue(() => analyze(item));
  }
  document.body.classList.add('has-files');
  $('files-area').hidden = false;
  updateToolbar();
  if (files.length && window.matchMedia('(max-width: 959px)').matches) {
    items[items.length - files.length].el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function removeItem(item) {
  item.removed = true;
  item.gen++;
  if (item.srcUrl) URL.revokeObjectURL(item.srcUrl);
  if (item.outUrl) URL.revokeObjectURL(item.outUrl);
  item.el.remove();
  items.splice(items.indexOf(item), 1);
  if (!items.length) {
    document.body.classList.remove('has-files');
    $('files-area').hidden = true;
  }
  updateToolbar();
}

// ---------------------------------------------------------------------------
// Cards

function createCard(item) {
  const thumb = h('button', { class: 'thumb', type: 'button', 'aria-label': `Ver ${item.file.name}` });
  thumb.addEventListener('click', () => openViewer(item));
  const name = h('span', { class: 'card-name', title: item.file.name, text: item.file.name });
  const tag = h('span', { class: 'tag', text: '…' });
  const remove = h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Quitar ${item.file.name}`, title: 'Quitar' }, icon('x'));
  remove.addEventListener('click', () => removeItem(item));
  const status = h('div', { class: 'status' });
  const changes = h('dl', { class: 'changes' });
  const errorBox = h('p', { class: 'error-msg', hidden: true });

  const download = h('button', { class: 'btn primary', type: 'button', disabled: true }, icon('download'), h('span', { text: 'Descargar' }));
  download.addEventListener('click', () => downloadItem(item));
  const share = h('button', { class: 'btn secondary', type: 'button', hidden: !canShareFiles() }, icon('share'), h('span', { text: 'Guardar / Compartir' }));
  share.addEventListener('click', () => shareItems([item]));

  const overrideBtn = h('button', { class: 'text-btn', type: 'button', text: 'Otra fecha para este archivo' });
  const overrideInput = h('input', { class: 'input', type: 'datetime-local', step: '1', 'aria-label': 'Otra fecha para este archivo' });
  const overrideReset = h('button', { type: 'button', text: 'Usar la de por defecto' });
  const overrideBox = h('div', { class: 'override', hidden: true }, overrideInput, overrideReset);
  overrideBtn.addEventListener('click', () => {
    overrideBtn.hidden = true;
    overrideBox.hidden = false;
    const w = item.result ? item.result.wall : null;
    if (w != null) overrideInput.value = isoLocalString(w);
    overrideInput.focus();
  });
  overrideInput.addEventListener('change', () => {
    const w = parseLocalInput(overrideInput.value);
    const ok = w != null && w >= MIN_WALL && w <= MAX_WALL;
    overrideInput.classList.toggle('invalid', !ok);
    if (!ok) return;
    item.override = w;
    scheduleProcess(item);
  });
  overrideReset.addEventListener('click', () => {
    item.override = null;
    overrideBox.hidden = true;
    overrideBtn.hidden = false;
    scheduleProcess(item);
  });

  const actions = h('div', { class: 'card-actions' }, download, share, overrideBtn, overrideBox);
  const main = h('div', { class: 'card-main' }, h('div', { class: 'card-title' }, name, tag, remove), status, changes, errorBox);
  const el = h('li', { class: 'card' }, thumb, main, actions);
  item.el = el;
  item.ui = { thumb, tag, status, changes, errorBox, download, share, overrideBtn, overrideBox, overrideInput };
  $('files').append(el);
  render(item, true);
}

function renderThumb(item) {
  const { thumb } = item.ui;
  thumb.textContent = '';
  if (!item.srcUrl) item.srcUrl = URL.createObjectURL(item.file);
  const fallback = () => {
    thumb.textContent = '';
    thumb.append(icon(item.isVideo ? 'video' : 'image'));
  };
  if (item.isVideo) {
    fallback();
    const v = h('video', { muted: true, playsinline: true, preload: 'metadata', 'aria-hidden': 'true' });
    v.muted = true;
    v.addEventListener('loadeddata', () => {
      thumb.textContent = '';
      thumb.append(v, h('span', { class: 'play' }, icon('play')));
    });
    v.addEventListener('error', fallback);
    v.src = `${item.srcUrl}#t=0.1`;
  } else {
    fallback();
    const img = h('img', { alt: '', decoding: 'async' });
    img.addEventListener('load', () => {
      thumb.textContent = '';
      thumb.append(img);
    });
    img.addEventListener('error', fallback);
    img.src = item.srcUrl;
  }
}

function row(label, oldText, newText) {
  const dd = h('dd');
  if (oldText !== undefined) {
    dd.append(h('span', { class: oldText ? 'old' : 'old none', text: oldText || 'sin datos' }));
    dd.append(icon('arrow', 'arrow'));
  }
  dd.append(h('span', { class: 'new', text: newText || '—' }));
  return h('div', {}, h('dt', { text: label }), dd);
}

function render(item, full = false) {
  if (!item.ui || item.removed) return;
  const u = item.ui;
  if (full) {
    renderThumb(item);
    u.tag.textContent = item.format ? formatLabel(item.format, item.file) : (item.file.name.split('.').pop() || '').toUpperCase().slice(0, 5);
  }

  // Status
  u.status.textContent = '';
  u.status.className = 'status';
  if (item.status === 'reading' || item.status === 'working') {
    u.status.append(h('span', { class: 'spinner' }), h('span', { text: item.status === 'reading' ? 'Leyendo…' : 'Actualizando…' }));
  } else if (item.status === 'ready') {
    u.status.classList.add('ok');
    u.status.append(icon('check'), h('span', { text: `Listo · ${formatBytes(item.result.blob.size)}` }));
  } else if (item.status === 'error') {
    u.status.classList.add('err');
    u.status.append(icon('alert'), h('span', { text: 'No se ha podido procesar' }));
  }

  u.errorBox.hidden = item.status !== 'error';
  u.errorBox.textContent = item.error || '';
  u.download.disabled = item.status !== 'ready';
  u.share.disabled = item.status !== 'ready';
  u.overrideBtn.disabled = !item.result;

  // Before -> after
  u.changes.textContent = '';
  const s = item.summary;
  if (s && item.status !== 'error') {
    let p = null;
    try {
      p = paramsFor(item);
    } catch {
      p = null;
    }
    const o = item.status === 'ready' ? item.outSummary : null;
    const tz = settings.tz;
    const oldDate = describeDate(s.date, tz) || `${describeDate({ utc: item.file.lastModified || Date.now() }, tz)} · fecha del archivo`;
    let newDate = null;
    if (o && o.date) newDate = describeDate(o.date, tz);
    else if (p) newDate = `${formatWall(p.wall)} (${offsetLabel(tzOffsetMinutes(wallToUtc(p.wall, tz), tz))})`;
    u.changes.append(row('Fecha', oldDate, newDate));
    const newPlace = o ? describePlace(o.lat, o.lon) : p && p.location ? describePlace(p.location.lat, p.location.lon) : null;
    u.changes.append(row('Lugar', describePlace(s.lat, s.lon), newPlace || 'Eliminado'));
    const newDev = o ? describeDevice(o.make, o.model) : p ? describeDevice(p.device.make, p.device.model) : null;
    u.changes.append(row('Equipo', describeDevice(s.make, s.model), newDev || 'Eliminado'));
  }
  if (item.override != null && document.activeElement !== u.overrideInput) {
    u.overrideBox.hidden = false;
    u.overrideBtn.hidden = true;
    u.overrideInput.value = isoLocalString(item.override);
  }
}

// ---------------------------------------------------------------------------
// Toolbar, downloads, sharing

function readyItems() {
  return items.filter((i) => i.status === 'ready' && i.result);
}

function updateToolbar() {
  const ready = readyItems();
  const busy = items.filter((i) => i.status === 'reading' || i.status === 'working').length;
  const failed = items.filter((i) => i.status === 'error').length;
  const count = $('files-count');
  count.textContent = `${items.length} archivo${items.length === 1 ? '' : 's'}`;
  const sub = [];
  if (busy) sub.push(`${busy} actualizando`);
  if (ready.length) sub.push(`${ready.length} listo${ready.length === 1 ? '' : 's'}`);
  if (failed) sub.push(`${failed} con error`);
  if (sub.length) count.append(h('small', { text: sub.join(' · ') }));
  const dl = $('download-all');
  dl.disabled = !ready.length || busy > 0;
  dl.querySelector('span').textContent = ready.length > 1 ? `Descargar todo (${ready.length})` : 'Descargar';
  const sh = $('share-all');
  sh.hidden = !canShareFiles();
  sh.disabled = !ready.length || busy > 0;
}

function triggerDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name, style: 'display:none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function downloadItem(item) {
  if (!item.result) return;
  triggerDownload(item.result.blob, item.result.name);
}

async function downloadAll() {
  const ready = readyItems();
  if (!ready.length) return;
  if (ready.length === 1) {
    downloadItem(ready[0]);
    return;
  }
  const btn = $('download-all');
  btn.disabled = true;
  const label = btn.querySelector('span');
  try {
    const zip = await makeZip(
      ready.map((i) => ({ name: i.result.name, blob: i.result.blob, wall: i.result.wall })),
      (done, total) => {
        label.textContent = `Creando ZIP… ${total ? Math.round((done / total) * 100) : 100}%`;
      },
    );
    triggerDownload(zip, 'MetaDataChanger.zip');
    toast(`Descargando ${ready.length} archivos en un ZIP`);
  } catch (e) {
    toast(friendlyError(e));
  } finally {
    updateToolbar();
  }
}

let shareSupport = null;
function canShareFiles() {
  if (shareSupport != null) return shareSupport;
  try {
    const f = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'a.jpg', { type: 'image/jpeg' });
    shareSupport = !!(navigator.canShare && navigator.share && navigator.canShare({ files: [f] }));
  } catch {
    shareSupport = false;
  }
  return shareSupport;
}

async function shareItems(list) {
  const ready = list.filter((i) => i.result);
  if (!ready.length) return;
  const files = ready.map(
    (i) => new File([i.result.blob], i.result.name, { type: i.result.blob.type || 'application/octet-stream', lastModified: i.result.utc }),
  );
  try {
    if (!navigator.canShare({ files })) throw new Error('unsupported');
    await navigator.share({ files });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('No se pueden compartir estos archivos: usa Descargar');
  }
}

// ---------------------------------------------------------------------------
// Viewer

function openViewer(item) {
  const dlg = $('viewer');
  const body = $('viewer-body');
  body.textContent = '';
  const blob = item.result ? item.result.blob : item.file;
  if (item.outUrl == null && item.result) item.outUrl = URL.createObjectURL(item.result.blob);
  const url = item.result ? item.outUrl : item.srcUrl || (item.srcUrl = URL.createObjectURL(blob));
  $('viewer-title').textContent = item.result ? `${item.result.name} (archivo exportado)` : item.file.name;
  const noPreview = () => {
    body.textContent = '';
    body.append(
      h(
        'div',
        { class: 'no-preview' },
        h('p', { text: 'Este navegador no puede mostrar este formato, pero tu archivo está listo para descargar.' }),
      ),
    );
  };
  if (item.isVideo) {
    const v = h('video', { controls: true, playsinline: true, autoplay: true });
    v.addEventListener('error', noPreview);
    v.src = url;
    body.append(v);
  } else {
    const img = h('img', { alt: item.file.name });
    img.addEventListener('error', noPreview);
    img.src = url;
    body.append(img);
  }
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

function closeViewer() {
  const dlg = $('viewer');
  const v = dlg.querySelector('video');
  if (v) {
    v.pause();
    v.removeAttribute('src');
    v.load();
  }
  $('viewer-body').textContent = '';
  if (dlg.open) {
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  }
}

// ---------------------------------------------------------------------------
// Input wiring

function bindInputs() {
  const input = $('file-input');
  input.addEventListener('change', () => {
    addFiles(input.files);
    input.value = '';
  });
  const dz = $('dropzone');
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });

  const overlay = $('drag-overlay');
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    overlay.classList.add('show');
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) overlay.classList.remove('show');
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    overlay.classList.remove('show');
    addFiles(e.dataTransfer.files);
  });
  window.addEventListener('paste', (e) => {
    const files = e.clipboardData && e.clipboardData.files;
    if (files && files.length && !(e.target instanceof HTMLInputElement)) addFiles(files);
  });

  $('download-all').addEventListener('click', downloadAll);
  $('to-settings').addEventListener('click', () => $('settings').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  $('share-all').addEventListener('click', () => shareItems(readyItems()));
  $('clear-all').addEventListener('click', () => {
    for (const it of [...items]) removeItem(it);
  });

  const dlg = $('viewer');
  $('viewer-close').addEventListener('click', closeViewer);
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) closeViewer();
  });
  dlg.addEventListener('close', closeViewer);
}

function init() {
  fillSelects();
  writeForm();
  bindForm();
  bindInputs();
  updateToolbar();
}

init();
