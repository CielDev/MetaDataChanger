// JPEG: replace the APP1/Exif segment, optionally strip XMP / IPTC / comments.

import { readTiff, withExifHeader } from './exif.js';
import { be16, concatBytes, startsWithBytes } from './util.js';
import { sanitizeXmpBytes } from './xmp.js';

const NO_LENGTH = (m) => m === 0x01 || (m >= 0xd0 && m <= 0xd7);
const SOF = (m) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

export function isJpeg(u8) {
  return u8.length > 3 && u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff;
}

export function parseJpeg(u8) {
  if (!isJpeg(u8)) throw new Error('No es un archivo JPEG');
  const segments = [];
  let pos = 2;
  let scanStart = -1;
  let width = 0;
  let height = 0;
  while (pos < u8.length) {
    if (u8[pos] !== 0xff) throw new Error('JPEG dañado (marcador no válido)');
    let m = pos + 1;
    while (m < u8.length && u8[m] === 0xff) m++;
    if (m >= u8.length) break;
    const marker = u8[m];
    const start = pos;
    pos = m + 1;
    if (marker === 0xd9) {
      scanStart = start;
      break;
    }
    if (NO_LENGTH(marker)) {
      segments.push({ marker, start, dataStart: pos, end: pos });
      continue;
    }
    if (pos + 2 > u8.length) throw new Error('JPEG dañado (archivo incompleto)');
    const len = (u8[pos] << 8) | u8[pos + 1];
    if (len < 2 || pos + len > u8.length) throw new Error('JPEG dañado (longitud de segmento no válida)');
    const seg = { marker, start, dataStart: pos + 2, end: pos + len };
    if (marker === 0xda) {
      scanStart = start;
      break;
    }
    if (SOF(marker) && len >= 7) {
      height = (u8[pos + 3] << 8) | u8[pos + 4];
      width = (u8[pos + 5] << 8) | u8[pos + 6];
    }
    segments.push(seg);
    pos = seg.end;
  }
  if (scanStart < 0) throw new Error('JPEG dañado (sin datos de imagen)');
  return { segments, scanStart, width, height };
}

const XMP_NS = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_EXT_NS = 'http://ns.adobe.com/xmp/extension/\0';
const isExifSeg = (u8, s) => s.marker === 0xe1 && startsWithBytes(u8, s.dataStart, 'Exif\0');
const isMainXmp = (u8, s) => s.marker === 0xe1 && startsWithBytes(u8, s.dataStart, XMP_NS);
const isExtXmp = (u8, s) => s.marker === 0xe1 && startsWithBytes(u8, s.dataStart, XMP_EXT_NS);
const latin1Bytes = (str) => Uint8Array.from(str, (c) => c.charCodeAt(0) & 0xff);

export function readJpegTiff(u8) {
  const { segments } = parseJpeg(u8);
  const seg = segments.find((s) => isExifSeg(u8, s));
  return seg ? readTiff(u8.subarray(seg.dataStart + 6, seg.end)) : null;
}

export function jpegDimensions(u8) {
  const { width, height } = parseJpeg(u8);
  return { width, height };
}

/** Adjusts MPF (multi-picture, e.g. iPhone gain maps) offsets by `delta`. */
function patchMpf(segBytes, delta) {
  // segBytes: full segment incl. FFE2 + length. Data: "MPF\0" + TIFF
  const t = 8; // 2 marker + 2 len + 4 "MPF\0"
  if (segBytes.length < t + 8) return;
  const le = segBytes[t] === 0x49;
  const dv = new DataView(segBytes.buffer, segBytes.byteOffset, segBytes.byteLength);
  const ifd = t + dv.getUint32(t + 4, le);
  if (ifd + 2 > segBytes.length) return;
  const n = dv.getUint16(ifd, le);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > segBytes.length) return;
    if (dv.getUint16(e, le) !== 0xb002) continue;
    const count = dv.getUint32(e + 4, le);
    const off = t + dv.getUint32(e + 8, le);
    for (let k = 0; k + 16 <= count; k += 16) {
      const p = off + k + 8;
      if (p + 4 > segBytes.length) return;
      const v = dv.getUint32(p, le);
      if (v !== 0) dv.setUint32(p, v + delta, le);
    }
  }
}

/**
 * Returns an array of Uint8Array parts forming the new JPEG.
 */
export function writeJpeg(u8, tiff, { strip = true } = {}) {
  const { segments, scanStart } = parseJpeg(u8);
  const payload = withExifHeader(tiff);
  if (payload.length + 2 > 0xffff) throw new Error('El bloque EXIF es demasiado grande');
  const exifSeg = new Uint8Array(payload.length + 4);
  exifSeg.set([0xff, 0xe1]);
  exifSeg.set(be16(payload.length + 2), 2);
  exifSeg.set(payload, 4);

  const parts = [u8.subarray(0, 2)];
  let inserted = false;
  let mpfIndex = -1;
  let deltaAfterMpf = 0; // size change of everything following the MPF segment
  for (const s of segments) {
    const oldLen = s.end - s.start;
    const remove =
      isExifSeg(u8, s) ||
      (strip && ((s.marker === 0xe1 && !isMainXmp(u8, s) && !isExtXmp(u8, s)) || s.marker === 0xed || s.marker === 0xfe));
    if (remove) {
      if (mpfIndex >= 0) deltaAfterMpf -= oldLen;
      continue;
    }
    if (!inserted && s.marker !== 0xe0) {
      parts.push(exifSeg);
      inserted = true;
    }
    let bytes = u8.subarray(s.start, s.end);
    if (strip && isMainXmp(u8, s)) {
      const xmp = sanitizeXmpBytes(u8.subarray(s.dataStart + XMP_NS.length, s.end));
      bytes = concatBytes([new Uint8Array([0xff, 0xe1]), be16(2 + XMP_NS.length + xmp.length), latin1Bytes(XMP_NS), xmp]);
      if (mpfIndex >= 0) deltaAfterMpf += bytes.length - oldLen;
    }
    if (s.marker === 0xe2 && startsWithBytes(u8, s.dataStart, 'MPF\0')) {
      bytes = bytes.slice();
      mpfIndex = parts.length;
    }
    parts.push(bytes);
  }
  if (!inserted) parts.push(exifSeg);
  if (mpfIndex >= 0 && deltaAfterMpf) patchMpf(parts[mpfIndex], deltaAfterMpf);
  parts.push(u8.subarray(scanStart));
  return parts;
}
