// PNG: write an eXIf chunk, optionally strip text/time chunks.

import { readTiff } from './exif.js';
import { sanitizeXmpBytes } from './xmp.js';
import { be32, concatBytes, crc32, fourCC, fourCCBytes, startsWithBytes, u32 } from './util.js';

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPng(u8) {
  return u8.length > 8 && SIG.every((b, i) => u8[i] === b);
}

function parseChunks(u8) {
  if (!isPng(u8)) throw new Error('No es un archivo PNG');
  const chunks = [];
  let pos = 8;
  while (pos + 12 <= u8.length) {
    const len = u32(u8, pos);
    const type = fourCC(u8, pos + 4);
    const end = pos + 12 + len;
    if (end > u8.length) throw new Error('PNG dañado (bloque incompleto)');
    chunks.push({ type, start: pos, dataStart: pos + 8, end: pos + 8 + len, chunkEnd: end });
    pos = end;
    if (type === 'IEND') break;
  }
  if (!chunks.length || chunks[0].type !== 'IHDR') throw new Error('PNG dañado (sin cabecera)');
  return chunks;
}

function exifTiffFromData(data) {
  // Some writers wrongly prefix "Exif\0\0".
  return startsWithBytes(data, 0, 'Exif\0') ? data.subarray(6) : data;
}

export function readPngTiff(u8) {
  const c = parseChunks(u8).find((x) => x.type === 'eXIf');
  return c ? readTiff(exifTiffFromData(u8.subarray(c.dataStart, c.end))) : null;
}

export function pngDimensions(u8) {
  const ihdr = parseChunks(u8)[0];
  return { width: u32(u8, ihdr.dataStart), height: u32(u8, ihdr.dataStart + 4) };
}

function makeChunk(type, data) {
  const t = fourCCBytes(type);
  return concatBytes([be32(data.length), t, data, be32(crc32(concatBytes([t, data])))]);
}

const STRIP = new Set(['tEXt', 'zTXt', 'tIME']);

/** Sanitised copy of an uncompressed XMP iTXt chunk, or null to drop it. */
function cleanXmpChunk(u8, c) {
  const data = u8.subarray(c.dataStart, c.end);
  const KEY = 'XML:com.adobe.xmp\0';
  if (!startsWithBytes(data, 0, KEY)) return null;
  let p = KEY.length;
  if (data[p] !== 0) return null; // compressed: drop it
  p += 2;
  for (let n = 0; n < 2; n++) {
    while (p < data.length && data[p] !== 0) p++;
    p++;
  }
  if (p > data.length) return null;
  return makeChunk('iTXt', concatBytes([data.subarray(0, p), sanitizeXmpBytes(data.subarray(p))]));
}

export function writePng(u8, tiff, { strip = true } = {}) {
  const chunks = parseChunks(u8);
  const parts = [u8.subarray(0, 8)];
  for (const c of chunks) {
    if (c.type === 'eXIf') continue;
    if (strip && c.type === 'iTXt') {
      const x = cleanXmpChunk(u8, c);
      if (x) parts.push(x);
      continue;
    }
    if (strip && STRIP.has(c.type)) continue;
    parts.push(u8.subarray(c.start, c.chunkEnd));
    if (c.type === 'IHDR') parts.push(makeChunk('eXIf', tiff));
  }
  return parts;
}
