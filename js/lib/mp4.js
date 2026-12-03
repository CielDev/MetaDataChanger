// MP4 / MOV / M4V / 3GP: rewrite creation dates, location and device tags.
// Only the 'moov' box is read into memory; media data is passed through as
// Blob slices, so multi-GB videos work on phones too.

import { findBox, makeBox, makeFullBox, makeRemap, parseBoxes, scanTopLevel } from './bmff.js';
import {
  be16,
  be32,
  concatBytes,
  decodeUtf8,
  fourCC,
  fourCCBytes,
  iso6709,
  parseIso6709,
  parseIsoWithOffset,
  readRange,
  setU32,
  setU64,
  u16,
  u32,
  u64,
  utf8Encoder,
} from './util.js';
import { sanitizeXmpBytes } from './xmp.js';

const MAC_EPOCH_OFFSET = 2082844800; // seconds between 1904-01-01 and 1970-01-01
const RECURSE = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl']);
const UDTA_REPLACED = ['©xyz', '©mak', '©mod', '©swr', '©day'];
const XMP_UUID = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];
const TOP_TYPES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot', 'uuid']);

export function isMp4(u8) {
  return u8.length >= 12 && TOP_TYPES.has(fourCC(u8, 4));
}

/** Children of a 'meta' box, which is a FullBox in ISO files but not in QuickTime files. */
function metaChildren(u8, box) {
  const asQt = parseBoxes(u8, box.dataStart, box.end, true);
  if (asQt.boxes.length && asQt.boxes[0].type === 'hdlr') return asQt.boxes;
  return parseBoxes(u8, box.dataStart + 4, box.end, true).boxes;
}

function metaHandler(u8, box) {
  const hdlr = findBox(metaChildren(u8, box), 'hdlr');
  return hdlr && hdlr.dataStart + 12 <= hdlr.end ? fourCC(u8, hdlr.dataStart + 8) : null;
}

function readMdta(u8, metaBox) {
  const kids = metaChildren(u8, metaBox);
  const keysBox = findBox(kids, 'keys');
  const ilstBox = findBox(kids, 'ilst');
  const out = {};
  if (!keysBox || !ilstBox) return out;
  const keys = [];
  const n = u32(u8, keysBox.dataStart + 4);
  let p = keysBox.dataStart + 8;
  for (let i = 0; i < n && p + 8 <= keysBox.end; i++) {
    const size = u32(u8, p);
    if (size < 8 || p + size > keysBox.end) break;
    keys.push(decodeUtf8(u8.subarray(p + 8, p + size)));
    p += size;
  }
  for (const item of parseBoxes(u8, ilstBox.dataStart, ilstBox.end, true).boxes) {
    const idx = u32(u8, item.start + 4);
    const key = keys[idx - 1];
    if (!key) continue;
    const data = findBox(parseBoxes(u8, item.dataStart, item.end, true).boxes, 'data');
    if (!data || data.dataStart + 8 > data.end) continue;
    const typeInd = u32(u8, data.dataStart) & 0xffffff;
    if (typeInd === 1) out[key] = decodeUtf8(u8.subarray(data.dataStart + 8, data.end));
  }
  return out;
}

function readUdtaText(u8, box) {
  // QuickTime international text: u16 length, u16 language, text
  if (box.dataStart + 4 > box.end) return null;
  const len = u16(u8, box.dataStart);
  const start = box.dataStart + 4;
  const end = Math.min(box.end, start + len);
  if (len > 0 && end > start) return decodeUtf8(u8.subarray(start, end)).replace(/\0+$/, '');
  // Fallback: iTunes-style 'data' child
  const data = findBox(parseBoxes(u8, box.dataStart, box.end, true).boxes, 'data');
  return data ? decodeUtf8(u8.subarray(data.dataStart + 8, data.end)) : null;
}

function readTimes(u8, box) {
  const v = u8[box.dataStart];
  const d = box.dataStart + 4;
  if (v === 1) return { created: u64(u8, d), timescale: u32(u8, d + 16), duration: u64(u8, d + 20) };
  return { created: u32(u8, d), timescale: u32(u8, d + 8), duration: u32(u8, d + 12) };
}

export function summarizeMoov(u8) {
  const root = parseBoxes(u8, 0, u8.length, true).boxes[0];
  if (!root || root.type !== 'moov') return null;
  const kids = parseBoxes(u8, root.dataStart, root.end, true).boxes;
  const res = { date: null, lat: null, lon: null, alt: null, make: null, model: null, software: null, duration: null, width: 0, height: 0 };
  const mvhd = findBox(kids, 'mvhd');
  if (mvhd) {
    const t = readTimes(u8, mvhd);
    if (t.created > MAC_EPOCH_OFFSET) res.date = { utc: (t.created - MAC_EPOCH_OFFSET) * 1000 };
    if (t.timescale) res.duration = t.duration / t.timescale;
  }
  for (const trak of kids.filter((k) => k.type === 'trak')) {
    const tkhd = findBox(parseBoxes(u8, trak.dataStart, trak.end, true).boxes, 'tkhd');
    if (tkhd && tkhd.end - tkhd.start >= 92) {
      const w = u32(u8, tkhd.end - 8) / 65536;
      const h = u32(u8, tkhd.end - 4) / 65536;
      if (w * h > res.width * res.height) {
        res.width = Math.round(w);
        res.height = Math.round(h);
      }
    }
  }
  const udta = findBox(kids, 'udta');
  if (udta) {
    for (const b of parseBoxes(u8, udta.dataStart, udta.end, true).boxes) {
      const text = UDTA_REPLACED.includes(b.type) ? readUdtaText(u8, b) : null;
      if (!text) continue;
      if (b.type === '©xyz') {
        const c = parseIso6709(text);
        if (c) Object.assign(res, { lat: c.lat, lon: c.lon, alt: c.alt });
      } else if (b.type === '©mak') res.make = text;
      else if (b.type === '©mod') res.model = text;
      else if (b.type === '©swr') res.software = text;
    }
  }
  const meta = kids.find((k) => k.type === 'meta' && metaHandler(u8, k) === 'mdta');
  if (meta) {
    const md = readMdta(u8, meta);
    const c = parseIso6709(md['com.apple.quicktime.location.ISO6709']);
    if (c) Object.assign(res, { lat: c.lat, lon: c.lon, alt: c.alt });
    if (md['com.apple.quicktime.make']) res.make = md['com.apple.quicktime.make'];
    if (md['com.apple.quicktime.model']) res.model = md['com.apple.quicktime.model'];
    if (md['com.apple.quicktime.software']) res.software = md['com.apple.quicktime.software'];
    const cd = parseIsoWithOffset(md['com.apple.quicktime.creationdate']);
    if (cd) res.date = { wall: cd.wall, offset: cd.offset };
  }
  return res;
}

async function readMoov(blob) {
  const { boxes, tailStart } = await scanTopLevel(blob);
  const moovBox = boxes.find((b) => b.type === 'moov');
  if (!moovBox) throw new Error('Este vídeo no tiene cabecera "moov" (puede estar incompleto o grabándose todavía)');
  if (moovBox.end - moovBox.start > 512 * 1024 * 1024) throw new Error('La cabecera del vídeo es demasiado grande');
  const moov = await readRange(blob, moovBox.start, moovBox.end);
  return { boxes, tailStart, moovBox, moov };
}

export async function readMp4Summary(blob) {
  const { moov } = await readMoov(blob);
  return summarizeMoov(moov);
}

// ---------------------------------------------------------------------------
// Writing

function textAtom(type, text, lang = 0x55c4) {
  const b = utf8Encoder.encode(text);
  return makeBox(type, be16(b.length), be16(lang), b);
}

function buildMdtaMeta(entries) {
  const hdlr = makeFullBox('hdlr', 0, 0, be32(0), fourCCBytes('mdta'), new Uint8Array(12), new Uint8Array(1));
  const keys = makeFullBox(
    'keys',
    0,
    0,
    be32(entries.length),
    ...entries.map(([k]) => {
      const kb = utf8Encoder.encode(k);
      return concatBytes([be32(kb.length + 8), fourCCBytes('mdta'), kb]);
    }),
  );
  const ilst = makeBox(
    'ilst',
    ...entries.map(([, v], i) => {
      const data = makeBox('data', be32(1), be32(0), utf8Encoder.encode(v));
      return concatBytes([be32(data.length + 8), be32(i + 1), data]);
    }),
  );
  return makeBox('meta', hdlr, keys, ilst);
}

function patchTimes(u8, box, qt) {
  const out = u8.slice(box.start, box.end);
  const d = box.dataStart - box.start;
  const v = out[d];
  if (v === 1) {
    if (d + 20 > out.length) return out;
    setU64(out, d + 4, qt);
    setU64(out, d + 12, qt);
  } else {
    if (d + 12 > out.length) return out;
    const t = Math.min(qt, 0xffffffff);
    setU32(out, d + 4, t);
    setU32(out, d + 8, t);
  }
  return out;
}

function patchChunkOffsets(u8, box, remap) {
  if (!remap) return u8.subarray(box.start, box.end);
  const out = u8.slice(box.start, box.end);
  const d = box.dataStart - box.start + 4;
  const n = u32(out, d);
  const wide = box.type === 'co64';
  const step = wide ? 8 : 4;
  if (d + 4 + n * step > out.length) throw new Error('Vídeo dañado (tabla de posiciones)');
  for (let i = 0; i < n; i++) {
    const p = d + 4 + i * step;
    if (wide) setU64(out, p, remap(u64(out, p)));
    else {
      const nv = remap(u32(out, p));
      if (nv > 0xffffffff) throw new Error('El vídeo es demasiado grande para editarlo');
      setU32(out, p, nv);
    }
  }
  return out;
}

function rebuildBox(u8, box, ctx) {
  const t = box.type;
  if (t === 'mvhd' || t === 'tkhd' || t === 'mdhd') return patchTimes(u8, box, ctx.qt);
  if (t === 'stco' || t === 'co64') return patchChunkOffsets(u8, box, ctx.remap);
  if (!RECURSE.has(t)) return u8.subarray(box.start, box.end);
  const { boxes, trailing } = parseBoxes(u8, box.dataStart, box.end, true);
  let kids = boxes.map((b) => rebuildBox(u8, b, ctx));
  if (t === 'moov') kids = editMoovChildren(u8, boxes, kids, ctx);
  return makeBox(t, ...kids, trailing);
}

function editMoovChildren(u8, boxes, kids, ctx) {
  const out = [];
  let udtaDone = false;
  boxes.forEach((b, i) => {
    if (b.type === 'meta' && metaHandler(u8, b) === 'mdta') return; // replaced below
    if (b.type === 'udta' && !udtaDone) {
      udtaDone = true;
      const { boxes: items, trailing } = parseBoxes(u8, b.dataStart, b.end, true);
      const keep = items
        .filter((x) => !UDTA_REPLACED.includes(x.type))
        .map((x) =>
          ctx.strip && x.type === 'XMP_'
            ? makeBox('XMP_', sanitizeXmpBytes(u8.subarray(x.dataStart, x.end)))
            : u8.subarray(x.start, x.end),
        );
      out.push(makeBox('udta', ...keep, ...ctx.udtaAtoms, trailing.some((x) => x !== 0) ? trailing : new Uint8Array(0)));
      return;
    }
    out.push(kids[i]);
  });
  if (!udtaDone && ctx.udtaAtoms.length) out.push(makeBox('udta', ...ctx.udtaAtoms));
  out.push(ctx.mdtaMeta);
  return out;
}

async function isXmpUuid(blob, box) {
  if (box.type !== 'uuid' || box.end - box.start < box.hdr + 16) return false;
  const id = await readRange(blob, box.start + box.hdr, box.start + box.hdr + 16);
  return XMP_UUID.every((b, i) => id[i] === b);
}

function patchMoof(u8, remap) {
  let changed = false;
  const top = parseBoxes(u8, 0, u8.length, true).boxes[0];
  if (!top) return false;
  for (const traf of parseBoxes(u8, top.dataStart, top.end, true).boxes) {
    if (traf.type !== 'traf') continue;
    for (const b of parseBoxes(u8, traf.dataStart, traf.end, true).boxes) {
      if (b.type !== 'tfhd') continue;
      const flags = (u8[b.dataStart + 1] << 16) | (u8[b.dataStart + 2] << 8) | u8[b.dataStart + 3];
      if (flags & 1 && b.dataStart + 16 <= b.end) {
        const p = b.dataStart + 8;
        const v = u64(u8, p);
        const nv = remap(v);
        if (nv !== v) {
          setU64(u8, p, nv);
          changed = true;
        }
      }
    }
  }
  return changed;
}

function patchMfra(u8, remap) {
  const top = parseBoxes(u8, 0, u8.length, true).boxes[0];
  for (const b of parseBoxes(u8, top.dataStart, top.end, true).boxes) {
    if (b.type !== 'tfra') continue;
    const v = u8[b.dataStart];
    let p = b.dataStart + 8;
    const w = u32(u8, p);
    const extra = (((w >> 4) & 3) + 1) + (((w >> 2) & 3) + 1) + ((w & 3) + 1);
    const n = u32(u8, p + 4);
    p += 8;
    for (let i = 0; i < n; i++) {
      const tSize = v === 1 ? 8 : 4;
      const o = p + tSize;
      if (o + tSize > b.end) break;
      if (v === 1) setU64(u8, o, remap(u64(u8, o)));
      else setU32(u8, o, remap(u32(u8, o)));
      p += tSize * 2 + extra;
    }
  }
}

/**
 * @param {Blob} blob
 * @param {object} p { utc, wall, offsetMin, location, device, strip }
 * @returns {Promise<Array<Blob|Uint8Array>>}
 */
export async function writeMp4(blob, p) {
  const { boxes, tailStart, moovBox, moov } = await readMoov(blob);
  // Top-level XMP boxes get their date/location/device fields removed.
  const replaced = new Map();
  if (p.strip) {
    for (const b of boxes) {
      if (b.end - b.start > 16 * 1024 * 1024 || !(await isXmpUuid(blob, b))) continue;
      const bytes = await readRange(blob, b.start, b.end);
      const dataStart = b.hdr + 16;
      replaced.set(b, makeBox('uuid', bytes.subarray(b.hdr, dataStart), sanitizeXmpBytes(bytes.subarray(dataStart))));
    }
  }

  const dev = p.device;
  const created = iso8601(p.wall, p.offsetMin);
  const udtaAtoms = [];
  const md = [];
  if (p.location) {
    const loc = iso6709(p.location.lat, p.location.lon, Number.isFinite(p.location.alt) ? p.location.alt : null);
    udtaAtoms.push(textAtom('©xyz', iso6709(p.location.lat, p.location.lon, null), 0x15c7));
    md.push(['com.apple.quicktime.location.accuracy.horizontal', '5.000000'], ['com.apple.quicktime.location.ISO6709', loc]);
  }
  if (dev.make) {
    udtaAtoms.push(textAtom('©mak', dev.make));
    md.push(['com.apple.quicktime.make', dev.make]);
  }
  if (dev.model) {
    udtaAtoms.push(textAtom('©mod', dev.model));
    md.push(['com.apple.quicktime.model', dev.model]);
  }
  if (dev.software) {
    udtaAtoms.push(textAtom('©swr', dev.software));
    md.push(['com.apple.quicktime.software', dev.software]);
  }
  udtaAtoms.push(textAtom('©day', created));
  md.push(['com.apple.quicktime.creationdate', created]);

  const ctx = {
    qt: Math.max(0, Math.floor(p.utc / 1000) + MAC_EPOCH_OFFSET),
    remap: null,
    strip: p.strip,
    udtaAtoms,
    mdtaMeta: buildMdtaMeta(md),
  };
  const root = { type: 'moov', start: 0, end: moov.length, dataStart: moovBox.hdr };
  const first = rebuildBox(moov, root, ctx);

  // Lay out the new file to know where each original byte ends up.
  const segments = [];
  let pos = 0;
  for (const b of boxes) {
    if (replaced.has(b)) {
      pos += replaced.get(b).length;
      continue;
    }
    if (b === moovBox) {
      pos += first.length;
      continue;
    }
    segments.push({ oldStart: b.start, oldEnd: b.end, newStart: pos });
    pos += b.end - b.start;
  }
  const moved = segments.some((s) => s.oldStart !== s.newStart);
  let newMoov = first;
  let remap = null;
  if (moved) {
    remap = makeRemap(segments);
    ctx.remap = remap;
    newMoov = rebuildBox(moov, root, ctx);
    if (newMoov.length !== first.length) throw new Error('Error interno (tamaño de moov distinto)');
  }

  const parts = [];
  for (const b of boxes) {
    if (replaced.has(b)) parts.push(replaced.get(b));
    else if (b === moovBox) parts.push(newMoov);
    else if (remap && (b.type === 'moof' || b.type === 'mfra') && b.end - b.start < 64 * 1024 * 1024) {
      const bytes = await readRange(blob, b.start, b.end);
      if (b.type === 'moof') {
        parts.push(patchMoof(bytes, remap) ? bytes : blob.slice(b.start, b.end));
      } else {
        patchMfra(bytes, remap);
        parts.push(bytes);
      }
    } else parts.push(blob.slice(b.start, b.end));
  }
  if (tailStart < blob.size) parts.push(blob.slice(tailStart));
  return parts;
}

function iso8601(wall, offsetMin) {
  const d = new Date(wall);
  const pad = (n) => String(n).padStart(2, '0');
  const sign = offsetMin < 0 ? '-' : '+';
  const a = Math.abs(offsetMin);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` +
    `${sign}${pad(Math.floor(a / 60))}${pad(a % 60)}`
  );
}

