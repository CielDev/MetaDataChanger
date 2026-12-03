// Minimal, dependency-free EXIF (TIFF) reader and writer.

import {
  concatBytes,
  decodeUtf8,
  exifDateString,
  offsetString,
  parseExifDate,
  parseOffset,
  wallFields,
} from './util.js';

export const T = {
  BYTE: 1,
  ASCII: 2,
  SHORT: 3,
  LONG: 4,
  RATIONAL: 5,
  SBYTE: 6,
  UNDEFINED: 7,
  SSHORT: 8,
  SLONG: 9,
  SRATIONAL: 10,
  FLOAT: 11,
  DOUBLE: 12,
  IFD: 13,
};
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];

export const TAG = {
  // IFD0
  Make: 0x010f,
  Model: 0x0110,
  Orientation: 0x0112,
  XResolution: 0x011a,
  YResolution: 0x011b,
  ResolutionUnit: 0x0128,
  Software: 0x0131,
  DateTime: 0x0132,
  HostComputer: 0x013c,
  YCbCrPositioning: 0x0213,
  ExifIFD: 0x8769,
  GPSIFD: 0x8825,
  // Exif IFD
  ExposureTime: 0x829a,
  FNumber: 0x829d,
  ExposureProgram: 0x8822,
  ISO: 0x8827,
  ExifVersion: 0x9000,
  DateTimeOriginal: 0x9003,
  DateTimeDigitized: 0x9004,
  OffsetTime: 0x9010,
  OffsetTimeOriginal: 0x9011,
  OffsetTimeDigitized: 0x9012,
  ComponentsConfiguration: 0x9101,
  ShutterSpeedValue: 0x9201,
  ApertureValue: 0x9202,
  BrightnessValue: 0x9203,
  ExposureBiasValue: 0x9204,
  MeteringMode: 0x9207,
  Flash: 0x9209,
  FocalLength: 0x920a,
  SubSecTimeOriginal: 0x9291,
  SubSecTimeDigitized: 0x9292,
  FlashpixVersion: 0xa000,
  ColorSpace: 0xa001,
  PixelXDimension: 0xa002,
  PixelYDimension: 0xa003,
  SensingMethod: 0xa217,
  SceneType: 0xa301,
  ExposureMode: 0xa402,
  WhiteBalance: 0xa403,
  FocalLengthIn35mmFilm: 0xa405,
  SceneCaptureType: 0xa406,
  LensSpecification: 0xa432,
  LensMake: 0xa433,
  LensModel: 0xa434,
  // GPS IFD
  GPSVersionID: 0x0000,
  GPSLatitudeRef: 0x0001,
  GPSLatitude: 0x0002,
  GPSLongitudeRef: 0x0003,
  GPSLongitude: 0x0004,
  GPSAltitudeRef: 0x0005,
  GPSAltitude: 0x0006,
  GPSTimeStamp: 0x0007,
  GPSSpeedRef: 0x000c,
  GPSSpeed: 0x000d,
  GPSImgDirectionRef: 0x0010,
  GPSImgDirection: 0x0011,
  GPSDestBearingRef: 0x0017,
  GPSDestBearing: 0x0018,
  GPSDateStamp: 0x001d,
  GPSHPositioningError: 0x001f,
};

// ---------------------------------------------------------------------------
// Reading

function decodeValue(dv, u8, off, type, count, le) {
  switch (type) {
    case T.BYTE:
    case T.SBYTE:
    case T.UNDEFINED:
      return u8.slice(off, off + count);
    case T.ASCII: {
      let end = off;
      const max = off + count;
      while (end < max && u8[end] !== 0) end++;
      return decodeUtf8(u8.subarray(off, end)).trim();
    }
    default: {
      const out = [];
      for (let i = 0; i < count; i++) {
        switch (type) {
          case T.SHORT: out.push(dv.getUint16(off + i * 2, le)); break;
          case T.SSHORT: out.push(dv.getInt16(off + i * 2, le)); break;
          case T.LONG:
          case T.IFD: out.push(dv.getUint32(off + i * 4, le)); break;
          case T.SLONG: out.push(dv.getInt32(off + i * 4, le)); break;
          case T.RATIONAL: out.push([dv.getUint32(off + i * 8, le), dv.getUint32(off + i * 8 + 4, le)]); break;
          case T.SRATIONAL: out.push([dv.getInt32(off + i * 8, le), dv.getInt32(off + i * 8 + 4, le)]); break;
          case T.FLOAT: out.push(dv.getFloat32(off + i * 4, le)); break;
          case T.DOUBLE: out.push(dv.getFloat64(off + i * 8, le)); break;
          default: return null;
        }
      }
      return out;
    }
  }
}

/**
 * Parses a TIFF structure (starting with "II*\0" or "MM\0*").
 * Returns { ifd0, exif, gps } maps of tag -> { type, count, value } or null.
 */
export function readTiff(u8) {
  try {
    if (!u8 || u8.length < 8) return null;
    let le;
    if (u8[0] === 0x49 && u8[1] === 0x49) le = true;
    else if (u8[0] === 0x4d && u8[1] === 0x4d) le = false;
    else return null;
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (dv.getUint16(2, le) !== 42) return null;
    const out = { ifd0: new Map(), exif: new Map(), gps: new Map() };
    const seen = new Set();
    const readIfd = (off, map) => {
      if (!off || seen.has(off) || off + 2 > u8.length) return;
      seen.add(off);
      const n = dv.getUint16(off, le);
      for (let i = 0; i < n && i < 1000; i++) {
        const e = off + 2 + i * 12;
        if (e + 12 > u8.length) break;
        const tag = dv.getUint16(e, le);
        const type = dv.getUint16(e + 2, le);
        const count = dv.getUint32(e + 4, le);
        const size = TYPE_SIZE[type];
        if (!size) continue;
        const total = size * count;
        if (total > u8.length) continue;
        const vOff = total <= 4 ? e + 8 : dv.getUint32(e + 8, le);
        if (vOff + total > u8.length) continue;
        const value = decodeValue(dv, u8, vOff, type, count, le);
        if (value != null) map.set(tag, { type, count, value });
      }
    };
    readIfd(dv.getUint32(4, le), out.ifd0);
    const exifPtr = out.ifd0.get(TAG.ExifIFD);
    const gpsPtr = out.ifd0.get(TAG.GPSIFD);
    if (exifPtr && Array.isArray(exifPtr.value)) readIfd(exifPtr.value[0], out.exif);
    if (gpsPtr && Array.isArray(gpsPtr.value)) readIfd(gpsPtr.value[0], out.gps);
    return out;
  } catch {
    return null;
  }
}

function num(entry) {
  if (!entry || entry.value == null) return null;
  const v = Array.isArray(entry.value) ? entry.value[0] : entry.value[0];
  if (v == null) return null;
  if (Array.isArray(v)) return v[1] ? v[0] / v[1] : null;
  return typeof v === 'number' ? v : null;
}
function str(entry) {
  return entry && typeof entry.value === 'string' && entry.value ? entry.value : null;
}
function dms(entry) {
  if (!entry || !Array.isArray(entry.value) || entry.value.length < 3) return null;
  const [d, m, s] = entry.value.map((r) => (Array.isArray(r) ? (r[1] ? r[0] / r[1] : 0) : r));
  const v = d + m / 60 + s / 3600;
  return Number.isFinite(v) ? v : null;
}

/** Normalised summary used by the UI. */
export function summarizeTiff(tiff) {
  if (!tiff) return null;
  const { ifd0, exif, gps } = tiff;
  const dateStr = str(exif.get(TAG.DateTimeOriginal)) || str(exif.get(TAG.DateTimeDigitized)) || str(ifd0.get(TAG.DateTime));
  const wall = parseExifDate(dateStr);
  const offStr = str(exif.get(TAG.OffsetTimeOriginal)) || str(exif.get(TAG.OffsetTime));
  let lat = dms(gps.get(TAG.GPSLatitude));
  let lon = dms(gps.get(TAG.GPSLongitude));
  if (lat != null && str(gps.get(TAG.GPSLatitudeRef)) === 'S') lat = -lat;
  if (lon != null && str(gps.get(TAG.GPSLongitudeRef)) === 'W') lon = -lon;
  let alt = num(gps.get(TAG.GPSAltitude));
  const altRef = gps.get(TAG.GPSAltitudeRef);
  if (alt != null && altRef && altRef.value && altRef.value[0] === 1) alt = -alt;
  return {
    date: wall != null ? { wall, offset: parseOffset(offStr) } : null,
    lat: lat != null && lon != null ? lat : null,
    lon: lat != null && lon != null ? lon : null,
    alt,
    make: str(ifd0.get(TAG.Make)),
    model: str(ifd0.get(TAG.Model)),
    software: str(ifd0.get(TAG.Software)),
    lens: str(exif.get(TAG.LensModel)),
    orientation: num(ifd0.get(TAG.Orientation)),
  };
}

// ---------------------------------------------------------------------------
// Writing (always big-endian, like Apple devices)

function encodeValue(type, value) {
  let bytes;
  let count;
  switch (type) {
    case T.ASCII: {
      const b = new TextEncoder().encode(String(value));
      bytes = new Uint8Array(b.length + 1);
      bytes.set(b);
      count = bytes.length;
      break;
    }
    case T.BYTE:
    case T.SBYTE:
    case T.UNDEFINED:
      bytes = value instanceof Uint8Array ? value.slice() : Uint8Array.from(value);
      count = bytes.length;
      break;
    default: {
      const arr = Array.isArray(value) ? value : [value];
      count = arr.length;
      const size = TYPE_SIZE[type];
      bytes = new Uint8Array(size * count);
      const dv = new DataView(bytes.buffer);
      arr.forEach((v, i) => {
        const o = i * size;
        switch (type) {
          case T.SHORT: dv.setUint16(o, v); break;
          case T.SSHORT: dv.setInt16(o, v); break;
          case T.LONG:
          case T.IFD: dv.setUint32(o, v); break;
          case T.SLONG: dv.setInt32(o, v); break;
          case T.RATIONAL: dv.setUint32(o, v[0]); dv.setUint32(o + 4, v[1]); break;
          case T.SRATIONAL: dv.setInt32(o, v[0]); dv.setInt32(o + 4, v[1]); break;
          case T.FLOAT: dv.setFloat32(o, v); break;
          case T.DOUBLE: dv.setFloat64(o, v); break;
          default: throw new Error(`No se puede codificar el tipo EXIF ${type}`);
        }
      });
    }
  }
  return { bytes, count };
}

function ifdSize(entries) {
  let data = 0;
  for (const e of entries) {
    if (e.enc.bytes.length > 4) data += e.enc.bytes.length + (e.enc.bytes.length & 1);
  }
  return 2 + entries.length * 12 + 4 + data;
}

function writeIfd(out, dv, base, entries) {
  entries.sort((a, b) => a.tag - b.tag);
  dv.setUint16(base, entries.length);
  let dataOff = base + 2 + entries.length * 12 + 4;
  entries.forEach((e, i) => {
    const p = base + 2 + i * 12;
    dv.setUint16(p, e.tag);
    dv.setUint16(p + 2, e.type);
    dv.setUint32(p + 4, e.enc.count);
    if (e.enc.bytes.length <= 4) {
      out.set(e.enc.bytes, p + 8);
    } else {
      dv.setUint32(p + 8, dataOff);
      out.set(e.enc.bytes, dataOff);
      dataOff += e.enc.bytes.length + (e.enc.bytes.length & 1);
    }
  });
  dv.setUint32(base + 2 + entries.length * 12, 0); // no next IFD
}

/**
 * Builds a TIFF block. Each IFD is an array of [tag, type, value].
 */
export function buildTiff({ ifd0 = [], exif = [], gps = [] }) {
  const prep = (list) =>
    list
      .filter(([tag]) => tag !== TAG.ExifIFD && tag !== TAG.GPSIFD)
      .map(([tag, type, value]) => ({ tag, type, enc: encodeValue(type, value) }));
  const i0 = prep(ifd0);
  const ie = prep(exif);
  const ig = prep(gps);
  const exifPtr = ie.length ? { tag: TAG.ExifIFD, type: T.LONG, enc: encodeValue(T.LONG, 0) } : null;
  const gpsPtr = ig.length ? { tag: TAG.GPSIFD, type: T.LONG, enc: encodeValue(T.LONG, 0) } : null;
  if (exifPtr) i0.push(exifPtr);
  if (gpsPtr) i0.push(gpsPtr);
  const off0 = 8;
  const offE = off0 + ifdSize(i0);
  const offG = offE + (ie.length ? ifdSize(ie) : 0);
  const total = offG + (ig.length ? ifdSize(ig) : 0);
  if (exifPtr) exifPtr.enc = encodeValue(T.LONG, offE);
  if (gpsPtr) gpsPtr.enc = encodeValue(T.LONG, offG);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]);
  writeIfd(out, dv, off0, i0);
  if (ie.length) writeIfd(out, dv, offE, ie);
  if (ig.length) writeIfd(out, dv, offG, ig);
  return out;
}

export function toRational(x, maxDen = 1000000) {
  if (!Number.isFinite(x) || x < 0) return [0, 1];
  if (Number.isInteger(x)) return [x, 1];
  let den = 1;
  while (den < maxDen && Math.abs(Math.round(x * den) - x * den) > 1e-9) den *= 10;
  let n = Math.round(x * den);
  const g = gcd(n, den);
  return [n / g, den / g];
}
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

function toDms(value) {
  const v = Math.abs(value);
  const d = Math.floor(v);
  const mFloat = (v - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 10000);
  // carry handling for rounding (e.g. 59.99999 -> 60)
  if (s >= 600000) return m + 1 >= 60 ? [[d + 1, 1], [0, 1], [0, 10000]] : [[d, 1], [m + 1, 1], [0, 10000]];
  return [[d, 1], [m, 1], [s, 10000]];
}

// Tags that are copied from the original photo when present (they describe
// the actual image/exposure, so dropping them would look odd).
const CARRY_EXIF = [
  [TAG.ExposureTime, [T.RATIONAL]],
  [TAG.ExposureProgram, [T.SHORT]],
  [TAG.ISO, [T.SHORT, T.LONG]],
  [TAG.ShutterSpeedValue, [T.SRATIONAL]],
  [TAG.BrightnessValue, [T.SRATIONAL]],
  [TAG.ExposureBiasValue, [T.SRATIONAL]],
  [TAG.MeteringMode, [T.SHORT]],
  [TAG.Flash, [T.SHORT]],
  [TAG.ColorSpace, [T.SHORT]],
  [TAG.ExposureMode, [T.SHORT]],
  [TAG.WhiteBalance, [T.SHORT]],
  [TAG.SceneCaptureType, [T.SHORT]],
];

/**
 * Builds a fresh EXIF block for the given parameters.
 * @param {object|null} orig  result of readTiff() on the original (or null)
 * @param {object} p  { wall, utc, offsetMin, location:{lat,lon,alt}|null, device, width, height, keepOrientation }
 */
export function buildExif(orig, p) {
  const dev = p.device;
  const dateStr = exifDateString(p.wall);
  const offStr = offsetString(p.offsetMin);
  const origExif = orig ? orig.exif : new Map();
  const origIfd0 = orig ? orig.ifd0 : new Map();

  let orientation = 1;
  if (p.keepOrientation !== false) {
    const o = origIfd0.get(TAG.Orientation);
    if (o && Array.isArray(o.value) && o.value[0] >= 1 && o.value[0] <= 8) orientation = o.value[0];
  }

  const ifd0 = [
    [TAG.Orientation, T.SHORT, [orientation]],
    [TAG.XResolution, T.RATIONAL, [[72, 1]]],
    [TAG.YResolution, T.RATIONAL, [[72, 1]]],
    [TAG.ResolutionUnit, T.SHORT, [2]],
    [TAG.DateTime, T.ASCII, dateStr],
    [TAG.YCbCrPositioning, T.SHORT, [1]],
  ];
  if (dev.make) ifd0.push([TAG.Make, T.ASCII, dev.make]);
  if (dev.model) ifd0.push([TAG.Model, T.ASCII, dev.model]);
  if (dev.software) ifd0.push([TAG.Software, T.ASCII, dev.software]);
  if (dev.hostComputer) ifd0.push([TAG.HostComputer, T.ASCII, dev.hostComputer]);

  const exif = [
    [TAG.ExifVersion, T.UNDEFINED, [0x30, 0x32, 0x33, 0x32]],
    [TAG.DateTimeOriginal, T.ASCII, dateStr],
    [TAG.DateTimeDigitized, T.ASCII, dateStr],
    [TAG.OffsetTime, T.ASCII, offStr],
    [TAG.OffsetTimeOriginal, T.ASCII, offStr],
    [TAG.OffsetTimeDigitized, T.ASCII, offStr],
    [TAG.ComponentsConfiguration, T.UNDEFINED, [1, 2, 3, 0]],
    [TAG.FlashpixVersion, T.UNDEFINED, [0x30, 0x31, 0x30, 0x30]],
    [TAG.SensingMethod, T.SHORT, [2]],
    [TAG.SceneType, T.UNDEFINED, [1]],
  ];
  const subsec = String(p.subsec ?? 0).padStart(3, '0').slice(0, 3);
  exif.push([TAG.SubSecTimeOriginal, T.ASCII, subsec], [TAG.SubSecTimeDigitized, T.ASCII, subsec]);
  if (dev.fNumber) {
    exif.push([TAG.FNumber, T.RATIONAL, [toRational(dev.fNumber, 1000)]]);
    exif.push([TAG.ApertureValue, T.RATIONAL, [toRational(Math.round(2 * Math.log2(dev.fNumber) * 1e6) / 1e6, 1000000)]]);
  }
  if (dev.focalLength) exif.push([TAG.FocalLength, T.RATIONAL, [toRational(dev.focalLength, 1000)]]);
  if (dev.focal35) exif.push([TAG.FocalLengthIn35mmFilm, T.SHORT, [dev.focal35]]);
  if (dev.lensSpec) exif.push([TAG.LensSpecification, T.RATIONAL, dev.lensSpec.map((v) => toRational(v, 1000000000))]);
  if (dev.lensMake) exif.push([TAG.LensMake, T.ASCII, dev.lensMake]);
  if (dev.lensModel) exif.push([TAG.LensModel, T.ASCII, dev.lensModel]);
  if (p.width > 0 && p.height > 0) {
    exif.push([TAG.PixelXDimension, T.LONG, [p.width]], [TAG.PixelYDimension, T.LONG, [p.height]]);
  }
  const have = new Set(exif.map((e) => e[0]));
  for (const [tag, types] of CARRY_EXIF) {
    const e = origExif.get(tag);
    if (e && types.includes(e.type) && !have.has(tag) && e.value && e.value.length) {
      exif.push([tag, e.type, e.value]);
      have.add(tag);
    }
  }
  const defaults = [
    [TAG.ExposureTime, T.RATIONAL, [[1, 120]]],
    [TAG.ExposureProgram, T.SHORT, [2]],
    [TAG.ISO, T.SHORT, [50]],
    [TAG.ExposureBiasValue, T.SRATIONAL, [[0, 1]]],
    [TAG.MeteringMode, T.SHORT, [5]],
    [TAG.Flash, T.SHORT, [16]],
    [TAG.ColorSpace, T.SHORT, [1]],
    [TAG.ExposureMode, T.SHORT, [0]],
    [TAG.WhiteBalance, T.SHORT, [0]],
    [TAG.SceneCaptureType, T.SHORT, [0]],
  ];
  for (const d of defaults) if (!have.has(d[0])) exif.push(d);

  const gps = [];
  const loc = p.location;
  if (loc && Number.isFinite(loc.lat) && Number.isFinite(loc.lon)) {
    const u = wallFields(p.utc);
    gps.push(
      [TAG.GPSVersionID, T.BYTE, [2, 3, 0, 0]],
      [TAG.GPSLatitudeRef, T.ASCII, loc.lat < 0 ? 'S' : 'N'],
      [TAG.GPSLatitude, T.RATIONAL, toDms(loc.lat)],
      [TAG.GPSLongitudeRef, T.ASCII, loc.lon < 0 ? 'W' : 'E'],
      [TAG.GPSLongitude, T.RATIONAL, toDms(loc.lon)],
      [TAG.GPSTimeStamp, T.RATIONAL, [[u.h, 1], [u.mi, 1], [u.s, 1]]],
      [TAG.GPSDateStamp, T.ASCII, `${String(u.y).padStart(4, '0')}:${String(u.mo).padStart(2, '0')}:${String(u.d).padStart(2, '0')}`],
      [TAG.GPSSpeedRef, T.ASCII, 'K'],
      [TAG.GPSSpeed, T.RATIONAL, [[0, 1]]],
      [TAG.GPSHPositioningError, T.RATIONAL, [[5, 1]]],
    );
    if (Number.isFinite(loc.alt)) {
      gps.push(
        [TAG.GPSAltitudeRef, T.BYTE, [loc.alt < 0 ? 1 : 0]],
        [TAG.GPSAltitude, T.RATIONAL, [toRational(Math.round(Math.abs(loc.alt) * 1000) / 1000, 1000)]],
      );
    }
    if (Number.isFinite(loc.direction)) {
      const dir = toRational(Math.round(loc.direction * 100) / 100, 100);
      gps.push(
        [TAG.GPSImgDirectionRef, T.ASCII, 'T'],
        [TAG.GPSImgDirection, T.RATIONAL, [dir]],
        [TAG.GPSDestBearingRef, T.ASCII, 'T'],
        [TAG.GPSDestBearing, T.RATIONAL, [dir]],
      );
    }
  }
  return buildTiff({ ifd0, exif, gps });
}

export const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]); // "Exif\0\0"

export function withExifHeader(tiff) {
  return concatBytes([EXIF_HEADER, tiff]);
}
