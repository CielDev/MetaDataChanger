// Format detection plus a single read/write API used by the UI.

import { buildExif, summarizeTiff } from './exif.js';
import { isHeif, readHeifTiff, writeHeif } from './heif.js';
import { isJpeg, jpegDimensions, readJpegTiff, writeJpeg } from './jpeg.js';
import { isMp4, readMp4Summary, writeMp4 } from './mp4.js';
import { isPng, pngDimensions, readPngTiff, writePng } from './png.js';
import { readAll, readRange, tzOffsetMinutes, wallFields, wallToUtc } from './util.js';
import { isWebp, readWebpTiff, webpDimensions, writeWebp } from './webp.js';

const IMAGE = {
  jpeg: { read: readJpegTiff, dims: jpegDimensions, write: writeJpeg, mime: 'image/jpeg', label: 'JPEG' },
  png: { read: readPngTiff, dims: pngDimensions, write: writePng, mime: 'image/png', label: 'PNG' },
  webp: { read: readWebpTiff, dims: webpDimensions, write: writeWebp, mime: 'image/webp', label: 'WebP' },
  heif: { read: readHeifTiff, dims: () => ({ width: 0, height: 0 }), write: writeHeif, mime: 'image/heic', label: 'HEIC' },
};

export async function detectFormat(file) {
  const head = await readRange(file, 0, 64);
  if (isJpeg(head)) return 'jpeg';
  if (isPng(head)) return 'png';
  if (isWebp(head)) return 'webp';
  if (isHeif(head)) return 'heif';
  if (isMp4(head)) return 'mp4';
  if ((file.type || '').startsWith('image/')) return 'convert';
  return null;
}

export function formatLabel(format, file) {
  if (format === 'mp4') {
    const ext = (file.name.split('.').pop() || '').toUpperCase();
    return ['MOV', 'MP4', 'M4V', '3GP'].includes(ext) ? ext : 'Vídeo';
  }
  if (format === 'heif') {
    const ext = (file.name.split('.').pop() || '').toUpperCase();
    return ['HEIC', 'HEIF', 'AVIF'].includes(ext) ? ext : 'HEIC';
  }
  if (format === 'convert') return `${(file.type.split('/')[1] || 'imagen').toUpperCase()} → JPEG`;
  return IMAGE[format]?.label || '';
}

export function isVideoFormat(format) {
  return format === 'mp4';
}

const EMPTY = { date: null, lat: null, lon: null, alt: null, make: null, model: null, software: null, width: 0, height: 0 };

/** Reads the current metadata of a file. Never throws for unreadable metadata. */
export async function readSummary(file, format) {
  if (format === 'mp4') return { ...EMPTY, ...(await readMp4Summary(file)) };
  const f = IMAGE[format];
  if (!f) return { ...EMPTY };
  const u8 = await readAll(file);
  let s = null;
  try {
    s = summarizeTiff(f.read(u8));
  } catch {
    s = null;
  }
  let dims = { width: 0, height: 0 };
  try {
    dims = f.dims(u8);
  } catch {
    /* ignore */
  }
  return { ...EMPTY, ...(s || {}), ...dims };
}

async function convertToJpeg(file) {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('Este formato de imagen no es compatible');
  }
  let bmp;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error('Tu navegador no puede abrir este formato de imagen');
  }
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.95));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('No se ha podido convertir esta imagen');
  return new Uint8Array(await blob.arrayBuffer());
}

function replaceExt(name, ext) {
  const i = name.lastIndexOf('.');
  return (i > 0 ? name.slice(0, i) : name) + ext;
}

/**
 * Writes new metadata.
 * @param {File|Blob} file
 * @param {string} format
 * @param {object} opts { wall, tz, location:{lat,lon,alt}|null, device, strip, subsec, name }
 * @returns {Promise<{blob: Blob, name: string}>}
 */
export async function writeMetadata(file, format, opts) {
  const utc = wallToUtc(opts.wall, opts.tz);
  const offsetMin = tzOffsetMinutes(utc, opts.tz);
  const name = opts.name || file.name || 'file';
  const common = { ...opts, utc, offsetMin };

  if (format === 'mp4') {
    const parts = await writeMp4(file, common);
    const type = file.type || (/\.mov$/i.test(name) ? 'video/quicktime' : 'video/mp4');
    return { blob: new Blob(parts, { type }), name };
  }

  let fmt = format;
  let u8;
  let outName = name;
  let keepOrientation = true;
  if (format === 'convert') {
    u8 = await convertToJpeg(file);
    fmt = 'jpeg';
    outName = replaceExt(name, '.jpg');
    keepOrientation = false; // the browser already applied the rotation
  } else {
    u8 = await readAll(file);
  }
  const f = IMAGE[fmt];
  if (!f) throw new Error('Tipo de archivo no compatible');
  let orig = null;
  try {
    orig = f.read(u8);
  } catch {
    orig = null;
  }
  let dims = { width: 0, height: 0 };
  try {
    dims = f.dims(u8);
  } catch {
    /* ignore */
  }
  const dev = { ...opts.device };
  if (typeof dev.software === 'function') dev.software = dev.software(wallFields(opts.wall).y);
  const tiff = buildExif(orig, { ...common, device: dev, keepOrientation, width: dims.width, height: dims.height });
  const parts = f.write(u8, tiff, { strip: opts.strip });
  const type = fmt === 'heif' ? file.type || 'image/heic' : f.mime;
  return { blob: new Blob(parts, { type }), name: outName };
}
