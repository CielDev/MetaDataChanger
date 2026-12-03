// Device and location presets.

const iosForYear = (year) => {
  if (year <= 2020) return '14.2';
  if (year === 2021) return '15.1';
  if (year === 2022) return '16.1';
  if (year === 2023) return '17.1';
  if (year === 2024) return '18.1';
  return '18.6';
};

const apple = (model, lens, focalLength, fNumber, focal35, lensSpec, minYear) => ({
  make: 'Apple',
  model,
  lensMake: 'Apple',
  lensModel: lens,
  focalLength,
  fNumber,
  focal35,
  lensSpec,
  software: (year) => iosForYear(Math.max(year, minYear)),
  hostComputer: model,
});

export const DEVICES = [
  { id: 'iphone12', label: 'iPhone 12', ...apple('iPhone 12', 'iPhone 12 back dual wide camera 4.2mm f/1.6', 4.2, 1.6, 26, [1.54, 4.2, 1.6, 2.4], 2020) },
  { id: 'iphone12pro', label: 'iPhone 12 Pro', ...apple('iPhone 12 Pro', 'iPhone 12 Pro back triple camera 4.2mm f/1.6', 4.2, 1.6, 26, [1.54, 6, 1.6, 2.4], 2020) },
  { id: 'iphone13', label: 'iPhone 13', ...apple('iPhone 13', 'iPhone 13 back dual wide camera 5.1mm f/1.6', 5.1, 1.6, 26, [1.54, 5.1, 1.6, 2.4], 2021) },
  { id: 'iphone14pro', label: 'iPhone 14 Pro', ...apple('iPhone 14 Pro', 'iPhone 14 Pro back triple camera 6.86mm f/1.78', 6.86, 1.78, 24, [2.22, 9, 1.78, 2.8], 2022) },
  { id: 'iphone15', label: 'iPhone 15', ...apple('iPhone 15', 'iPhone 15 back dual wide camera 6.06mm f/1.6', 6.06, 1.6, 26, [2.22, 6.06, 1.6, 2.4], 2023) },
  { id: 'iphone15pro', label: 'iPhone 15 Pro', ...apple('iPhone 15 Pro', 'iPhone 15 Pro back triple camera 6.765mm f/1.78', 6.765, 1.78, 24, [2.22, 9, 1.78, 2.8], 2023) },
  { id: 'iphone16pro', label: 'iPhone 16 Pro', ...apple('iPhone 16 Pro', 'iPhone 16 Pro back triple camera 6.765mm f/1.78', 6.765, 1.78, 24, [2.22, 15.66, 1.78, 2.8], 2024) },
  {
    id: 's23', label: 'Samsung Galaxy S23', make: 'samsung', model: 'SM-S911B', software: () => 'S911BXXS6CXK1',
    focalLength: 5.4, fNumber: 1.8, focal35: 23,
  },
  {
    id: 'pixel8', label: 'Google Pixel 8', make: 'Google', model: 'Pixel 8', software: () => 'HDR+ 1.0.641377693zd',
    lensMake: 'Google', lensModel: 'Pixel 8 back camera 6.9mm f/1.68', focalLength: 6.9, fNumber: 1.68, focal35: 25,
  },
  { id: 'custom', label: 'Personalizado…', make: '', model: '' },
];

export const PLACES = [
  { id: 'nicasio', label: 'Nicasio Gallego 12, Chamberí', lat: 40.42995, lon: -3.69845, alt: 690, tz: 'Europe/Madrid' },
  { id: 'madrid', label: 'Madrid centro (Sol), España', lat: 40.416775, lon: -3.70379, alt: 657, tz: 'Europe/Madrid' },
  { id: 'barcelona', label: 'Barcelona, España', lat: 41.387015, lon: 2.170047, alt: 12, tz: 'Europe/Madrid' },
  { id: 'paris', label: 'París, Francia', lat: 48.856613, lon: 2.352222, alt: 35, tz: 'Europe/Paris' },
  { id: 'london', label: 'Londres, Reino Unido', lat: 51.507351, lon: -0.127758, alt: 11, tz: 'Europe/London' },
  { id: 'rome', label: 'Roma, Italia', lat: 41.902782, lon: 12.496366, alt: 21, tz: 'Europe/Rome' },
  { id: 'berlin', label: 'Berlín, Alemania', lat: 52.520008, lon: 13.404954, alt: 34, tz: 'Europe/Berlin' },
  { id: 'lisbon', label: 'Lisboa, Portugal', lat: 38.722252, lon: -9.139337, alt: 45, tz: 'Europe/Lisbon' },
  { id: 'newyork', label: 'Nueva York, EE. UU.', lat: 40.758, lon: -73.985542, alt: 16, tz: 'America/New_York' },
  { id: 'losangeles', label: 'Los Ángeles, EE. UU.', lat: 34.052235, lon: -118.243683, alt: 89, tz: 'America/Los_Angeles' },
  { id: 'mexico', label: 'Ciudad de México, México', lat: 19.432608, lon: -99.133209, alt: 2240, tz: 'America/Mexico_City' },
  { id: 'buenosaires', label: 'Buenos Aires, Argentina', lat: -34.603722, lon: -58.381592, alt: 25, tz: 'America/Argentina/Buenos_Aires' },
  { id: 'tokyo', label: 'Tokio, Japón', lat: 35.689487, lon: 139.691711, alt: 40, tz: 'Asia/Tokyo' },
  { id: 'dubai', label: 'Dubái, EAU', lat: 25.197197, lon: 55.274376, alt: 5, tz: 'Asia/Dubai' },
  { id: 'sydney', label: 'Sídney, Australia', lat: -33.856784, lon: 151.215297, alt: 6, tz: 'Australia/Sydney' },
  { id: 'custom', label: 'Coordenadas personalizadas…' },
  { id: 'none', label: 'Sin ubicación (quitar GPS)' },
];

export function resolveDevice(preset, make, model, year) {
  const base = DEVICES.find((d) => d.id === preset) || DEVICES[0];
  if (base.id === 'custom' || make !== base.make || model !== base.model) {
    // User-edited device: keep only what they typed.
    return { make: make.trim(), model: model.trim(), software: '' };
  }
  return { ...base, software: typeof base.software === 'function' ? base.software(year) : base.software || '' };
}
