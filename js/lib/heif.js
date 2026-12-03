// HEIF / HEIC / AVIF: replace (or add) the Exif item.
// The new Exif payload goes into a new 'mdat' at the end of the file, the
// 'iloc' box is rebuilt (all file offsets are shifted for the size change of
// 'meta'), and the old Exif bytes are wiped.

import { readTiff, withExifHeader } from './exif.js';
import { sanitizeXmpBytes } from './xmp.js';
import { findBox, makeBox, makeFullBox, parseBoxes } from './bmff.js';
import { be16, be32, beN, concatBytes, fourCC, fourCCBytes, latin1, readUIntN, startsWithBytes, u16, u32 } from './util.js';

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'mif1', 'mif2', 'avif', 'avci', 'heif']);
const SEQUENCE_BRANDS = new Set(['msf1', 'hevc', 'hevx', 'avis']);

export function isHeif(u8) {
  if (u8.length < 16 || !startsWithBytes(u8, 4, 'ftyp')) return false;
  const size = Math.min(u32(u8, 0), u8.length);
  const major = fourCC(u8, 8);
  if (SEQUENCE_BRANDS.has(major)) return false;
  if (HEIF_BRANDS.has(major)) return true;
  // Some files have a generic major brand with heif compatible brands.
  let image = false;
  for (let p = 16; p + 4 <= size; p += 4) {
    const b = fourCC(u8, p);
    if (b === 'heic' || b === 'avif' || b === 'heix') image = true;
  }
  return image && major !== 'qt  ' && major !== 'isom' && major !== 'mp41' && major !== 'mp42';
}

function parseMeta(u8) {
  const top = parseBoxes(u8, 0, u8.length, true).boxes;
  const meta = findBox(top, 'meta');
  if (!meta) throw new Error('HEIC dañado (falta la caja meta)');
  const children = parseBoxes(u8, meta.dataStart + 4, meta.end, true);
  const get = (t) => findBox(children.boxes, t);

  const pitmBox = get('pitm');
  let primary = null;
  if (pitmBox) primary = u8[pitmBox.dataStart] === 0 ? u16(u8, pitmBox.dataStart + 4) : u32(u8, pitmBox.dataStart + 4);

  const iinfBox = get('iinf');
  if (!iinfBox) throw new Error('HEIC dañado (falta la caja iinf)');
  const iinfVer = u8[iinfBox.dataStart];
  const iinfEntriesStart = iinfBox.dataStart + 4 + (iinfVer === 0 ? 2 : 4);
  const infes = parseBoxes(u8, iinfEntriesStart, iinfBox.end, true).boxes.filter((b) => b.type === 'infe');
  const items = infes.map((b) => {
    const v = u8[b.dataStart];
    const d = b.dataStart + 4;
    if (v >= 2) {
      const id = v === 2 ? u16(u8, d) : u32(u8, d);
      const t = v === 2 ? d + 4 : d + 6;
      const type = fourCC(u8, t);
      let contentType = null;
      if (type === 'mime') {
        let p = t + 4;
        while (p < b.end && u8[p] !== 0) p++; // item_name
        const s = ++p;
        while (p < b.end && u8[p] !== 0) p++;
        contentType = latin1(u8, s, Math.min(p, b.end));
      }
      return { id, type, contentType };
    }
    return { id: u16(u8, d), type: null };
  });

  const ilocBox = get('iloc');
  if (!ilocBox) throw new Error('HEIC dañado (falta la caja iloc)');
  const iloc = parseIloc(u8, ilocBox);
  return { top, meta, children, primary, iinfBox, iinfVer, infes, items, ilocBox, iloc, idat: get('idat'), iref: get('iref') };
}

function parseIloc(u8, box) {
  const v = u8[box.dataStart];
  if (v > 2) throw new Error('HEIC no compatible (versión de iloc)');
  let p = box.dataStart + 4;
  const offSize = u8[p] >> 4;
  const lenSize = u8[p] & 15;
  const baseSize = u8[p + 1] >> 4;
  const idxSize = v === 1 || v === 2 ? u8[p + 1] & 15 : 0;
  p += 2;
  const count = v < 2 ? u16(u8, p) : u32(u8, p);
  p += v < 2 ? 2 : 4;
  const entries = [];
  for (let i = 0; i < count; i++) {
    const id = v < 2 ? u16(u8, p) : u32(u8, p);
    p += v < 2 ? 2 : 4;
    let cm = 0;
    if (v === 1 || v === 2) {
      cm = u16(u8, p) & 15;
      p += 2;
    }
    const dri = u16(u8, p);
    p += 2;
    const base = readUIntN(u8, p, baseSize);
    p += baseSize;
    const extCount = u16(u8, p);
    p += 2;
    const extents = [];
    for (let k = 0; k < extCount; k++) {
      const index = idxSize ? readUIntN(u8, p, idxSize) : 0;
      p += idxSize;
      const offset = readUIntN(u8, p, offSize);
      p += offSize;
      const length = readUIntN(u8, p, lenSize);
      p += lenSize;
      extents.push({ index, offset, length });
    }
    if (p > box.end) throw new Error('HEIC dañado (iloc desbordado)');
    entries.push({ id, cm, dri, base, extents });
  }
  return { version: v, offSize, lenSize, baseSize, idxSize, entries };
}

function sizeFor(max) {
  return max > 0xffffffff ? 8 : 4;
}

function buildIloc(iloc) {
  const v = iloc.version;
  let maxOff = 0;
  let maxLen = 0;
  let maxBase = 0;
  for (const e of iloc.entries) {
    maxBase = Math.max(maxBase, e.base);
    for (const x of e.extents) {
      maxOff = Math.max(maxOff, x.offset);
      maxLen = Math.max(maxLen, x.length);
    }
  }
  const offSize = sizeFor(maxOff);
  const lenSize = sizeFor(maxLen);
  const baseSize = maxBase ? sizeFor(maxBase) : 0;
  const idxSize = v === 1 || v === 2 ? iloc.idxSize : 0;
  const parts = [new Uint8Array([(offSize << 4) | lenSize, (baseSize << 4) | idxSize])];
  parts.push(v < 2 ? be16(iloc.entries.length) : be32(iloc.entries.length));
  for (const e of iloc.entries) {
    parts.push(v < 2 ? be16(e.id) : be32(e.id));
    if (v === 1 || v === 2) parts.push(be16(e.cm));
    parts.push(be16(e.dri), beN(e.base, baseSize), be16(e.extents.length));
    for (const x of e.extents) {
      if (idxSize) parts.push(beN(x.index, idxSize));
      parts.push(beN(x.offset, offSize), beN(x.length, lenSize));
    }
  }
  return makeFullBox('iloc', v, 0, ...parts);
}

function readItemData(u8, m, entry) {
  const parts = [];
  for (const x of entry.extents) {
    let start;
    if (entry.cm === 0) start = entry.base + x.offset;
    else if (entry.cm === 1 && m.idat) start = m.idat.dataStart + entry.base + x.offset;
    else return null;
    const end = x.length ? start + x.length : entry.cm === 1 ? m.idat.end : u8.length;
    if (start > u8.length || end > u8.length) return null;
    parts.push(u8.subarray(start, end));
  }
  return concatBytes(parts);
}

function exifTiffFromItem(data) {
  if (!data || data.length < 10) return null;
  const off = u32(data, 0);
  let t = 4 + off;
  if (t + 4 <= data.length && (data[t] === 0x49 || data[t] === 0x4d)) return data.subarray(t);
  for (let i = 0; i + 6 < Math.min(data.length, 64); i++) {
    if (startsWithBytes(data, i, 'Exif\0\0')) return data.subarray(i + 6);
  }
  t = 4;
  if (data[t] === 0x49 || data[t] === 0x4d) return data.subarray(t);
  return null;
}

export function readHeifTiff(u8) {
  const m = parseMeta(u8);
  const exifItem = m.items.find((i) => i.type === 'Exif');
  if (!exifItem) return null;
  const entry = m.iloc.entries.find((e) => e.id === exifItem.id);
  if (!entry) return null;
  return readTiff(exifTiffFromItem(readItemData(u8, m, entry)));
}

export function writeHeif(u8, tiff, { strip = true } = {}) {
  const m = parseMeta(u8);
  if (findBox(m.top, 'moov')) throw new Error('Las secuencias de imágenes HEIC no son compatibles');
  const iloc = {
    ...m.iloc,
    entries: m.iloc.entries.map((e) => ({ ...e, extents: e.extents.map((x) => ({ ...x })) })),
  };
  const out = u8.slice();

  // Items whose data we rewrite: the Exif item and (optionally) XMP items.
  const replacements = []; // { id, payload }
  const replaceItem = (id, payload) => {
    const entry = iloc.entries.find((e) => e.id === id);
    // Wipe the old bytes so the old metadata is really gone.
    if (entry && entry.cm === 0 && entry.dri === 0) {
      for (const x of entry.extents) {
        const start = entry.base + x.offset;
        const end = x.length ? start + x.length : start;
        if ((end <= m.meta.start || start >= m.meta.end) && end <= u8.length) out.fill(0, start, end);
      }
    }
    iloc.entries = iloc.entries.filter((e) => e.id !== id);
    replacements.push({ id, payload });
  };

  const exifPayload = concatBytes([be32(6), withExifHeader(tiff)]);
  let newIinf = null;
  let newIref = null;
  const exifItem = m.items.find((i) => i.type === 'Exif');
  if (exifItem) {
    replaceItem(exifItem.id, exifPayload);
  } else {
    // Add a brand new Exif item.
    const maxId = Math.max(0, ...m.items.map((i) => i.id), ...iloc.entries.map((e) => e.id));
    const id = maxId + 1;
    const infe =
      id <= 0xffff
        ? makeFullBox('infe', 2, 0, be16(id), be16(0), fourCCBytes('Exif'), new Uint8Array([0]))
        : makeFullBox('infe', 3, 0, be32(id), be16(0), fourCCBytes('Exif'), new Uint8Array([0]));
    const count = m.infes.length + 1;
    newIinf = makeFullBox(
      'iinf',
      m.iinfVer,
      0,
      m.iinfVer === 0 ? be16(count) : be32(count),
      ...m.infes.map((b) => u8.subarray(b.start, b.end)),
      infe,
    );
    if (m.primary != null) {
      const v = m.iref ? u8[m.iref.dataStart] : id > 0xffff || m.primary > 0xffff ? 1 : 0;
      const idb = (n) => (v === 0 ? be16(n) : be32(n));
      const cdsc = makeBox('cdsc', idb(id), be16(1), idb(m.primary));
      if (m.iref) {
        newIref = makeBox('iref', u8.subarray(m.iref.dataStart, m.iref.end), cdsc);
      } else {
        newIref = makeFullBox('iref', v, 0, cdsc);
      }
    }
    replacements.push({ id, payload: exifPayload });
  }
  if (strip) {
    for (const item of m.items) {
      if (item.type !== 'mime' || !/rdf\+xml/i.test(item.contentType || '')) continue;
      const entry = iloc.entries.find((e) => e.id === item.id);
      const data = entry && readItemData(u8, m, entry);
      if (data) replaceItem(item.id, sanitizeXmpBytes(data));
    }
  }

  // Measure the new meta to know how far later data moves.
  const buildMeta = (ilocBox) => {
    const kids = [];
    for (const c of m.children.boxes) {
      if (c.type === 'iloc') kids.push(ilocBox);
      else if (c.type === 'iinf' && newIinf) {
        kids.push(newIinf);
        if (newIref && !m.iref) kids.push(newIref);
      } else if (c.type === 'iref' && newIref) kids.push(newIref);
      else kids.push(u8.subarray(c.start, c.end));
    }
    if (m.children.trailing.length) kids.push(m.children.trailing);
    return makeBox('meta', u8.subarray(m.meta.dataStart, m.meta.dataStart + 4), ...kids);
  };

  const oldMetaSize = m.meta.end - m.meta.start;
  const shiftFor = (delta) => (abs) => (abs >= m.meta.end ? abs + delta : abs);
  // The size of iloc depends on its field widths only, so two passes converge.
  let delta = 0;
  let metaBytes;
  for (let pass = 0; pass < 3; pass++) {
    const shift = shiftFor(delta);
    const entries = iloc.entries.map((e) => {
      if (e.cm !== 0 || e.dri !== 0) return e;
      return {
        ...e,
        base: 0,
        extents: e.extents.map((x) => ({ ...x, offset: shift(e.base + x.offset) })),
      };
    });
    const fileLenBeforeNew = u8.length + delta;
    const newOffset = fileLenBeforeNew + 8; // after the new mdat header
    let off = newOffset;
    for (const r of replacements) {
      entries.push({ id: r.id, cm: 0, dri: 0, base: 0, extents: [{ index: 0, offset: off, length: r.payload.length }] });
      off += r.payload.length;
    }
    metaBytes = buildMeta(buildIloc({ ...iloc, entries }));
    const newDelta = metaBytes.length - oldMetaSize;
    if (newDelta === delta) break;
    delta = newDelta;
  }

  // Top-level boxes with size 0 ("until end of file") must get an explicit
  // size because we append a new box after them.
  for (const b of m.top) {
    if (u32(u8, b.start) === 0) {
      const size = b.end - b.start;
      if (size > 0xffffffff) throw new Error('El archivo es demasiado grande');
      out.set(be32(size), b.start);
    }
  }
  const tail = makeBox('mdat', ...replacements.map((r) => r.payload));
  return [out.subarray(0, m.meta.start), metaBytes, out.subarray(m.meta.end), tail];
}

