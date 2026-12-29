// Rebuilds core/warning-outlines.js from Natural Earth's 1:50m countries and their parts (public domain):
//   node scripts/build-warning-outlines.mjs ne_50m_admin_0_countries.geojson ne_50m_admin_0_map_subunits.geojson
import { readFileSync, writeFileSync } from 'node:fs';
import C from '../core/index.js';

const CODES = {
  'metoffice-warnings-esri': 'GBR', 'nws-warnings': 'USA PRI GUM VIR ASM MNP', 'eccc-warnings': 'CAN', austria: 'AUT', belgium: 'BEL', 'bosnia-herzegovina': 'BIH', bulgaria: 'BGR',
  croatia: 'HRV', cyprus: 'CYP CYN', czechia: 'CZE', denmark: 'DNK', estonia: 'EST', finland: 'FIN ALD', france: 'FRA', germany: 'DEU', greece: 'GRC', hungary: 'HUN', iceland: 'ISL', ireland: 'IRL',
  israel: 'ISR', italy: 'ITA', latvia: 'LVA', lithuania: 'LTU', luxembourg: 'LUX', malta: 'MLT', moldova: 'MDA', montenegro: 'MNE', netherlands: 'NLD', norway: 'NOR', poland: 'POL', portugal: 'PRT',
  'republic-of-north-macedonia': 'MKD', romania: 'ROU', serbia: 'SRB', slovakia: 'SVK', slovenia: 'SVN', spain: 'ESP', sweden: 'SWE', switzerland: 'CHE', ukraine: 'UKR',
};
const box = (west, south, east, north) => [[west, south], [east, south], [east, north], [west, north], [west, south]];
// Places the 1:50m data leaves out: the Isles of Scilly, Ceuta and Melilla, Porto Santo, Borkum, the Manu'a islands, and Crimea.
const SCILLY = box(-6.4, 49.86, -6.24, 49.98);
const EXTRA = {
  'metoffice-warnings-esri': [SCILLY], england: [SCILLY],
  spain: [box(-5.40, 35.86, -5.27, 35.93), box(-2.98, 35.26, -2.91, 35.33)], portugal: [box(-16.42, 33, -16.28, 33.12)], germany: [box(6.62, 53.55, 6.8, 53.62)],
  'nws-warnings': [box(-169.7, -14.27, -169.42, -14.15)], ukraine: [[[33.5, 46.2], [32.4, 45.4], [33.4, 44.4], [34.2, 44.35], [36.6, 45], [36.6, 45.5], [35, 45.9], [33.5, 46.2]]],
};
const inEurope = ([lon, lat]) => lat > 27 && lon > -32 && lon < 45;
const area = (ring) => Math.abs(ring.slice(1).reduce((sum, [x, y], i) => sum + ring[i][0] * y - x * ring[i][1], 0) / 2);

/** Douglas-Peucker, on a ring that is cut at its farthest point. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const [[x1, y1], [x2, y2]] = [points[0], points.at(-1)], length = Math.hypot(x2 - x1, y2 - y1);
  let far = 0, index = 0;
  points.forEach(([x, y], i) => { const d = length ? Math.abs((x2 - x1) * (y1 - y) - (x1 - x) * (y2 - y1)) / length : Math.hypot(x - x1, y - y1); if (d > far) { far = d; index = i; } });
  return far <= tolerance ? [points[0], points.at(-1)] : [...simplify(points.slice(0, index + 1), tolerance).slice(0, -1), ...simplify(points.slice(index), tolerance)];
}
/** Steps in hundredths of a degree, as in the encoded polyline format. */
function encode(ring) {
  let x = 0, y = 0, out = '';
  const put = (n) => { let v = n < 0 ? ~(n << 1) : n << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const [lon, lat] of ring) { const a = Math.round(lon * 100), b = Math.round(lat * 100); put(a - x); put(b - y); x = a; y = b; }
  return out;
}

const countries = JSON.parse(readFileSync(process.argv[2], 'utf8')).features, outlines = {}; let count = 0;
const england = JSON.parse(readFileSync(process.argv[3], 'utf8')).features.filter(({ properties }) => properties.SU_A3 === 'ENG');
for (const region of [...C.WARNING_REGIONS, { id: 'england', group: 'uk' }]) {
  const name = region.id.replace('meteoalarm-', ''), codes = CODES[name]?.split(' '), tolerance = region.group === 'canada' || region.group === 'us' ? 0.03 : 0.015;
  const shapes = (codes ? countries.filter(({ properties }) => codes.includes(properties.ADM0_A3)) : england).flatMap(({ geometry }) => geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);
  const rings = [...shapes.flat().filter((ring) => region.group !== 'europe' || inEurope(ring[0]) || ring[0][1] > 60), ...(EXTRA[name] || [])]
    .filter((ring) => area(ring) > (region.group === 'canada' ? 0.02 : 0.0004)).map((ring) => simplify(ring, tolerance)).filter((ring) => ring.length > 3);
  if (!rings.length) throw new Error(`No outline for ${region.id}`);
  outlines[region.id] = rings.map(encode); count += rings.reduce((sum, ring) => sum + ring.length, 0);
}
writeFileSync(new URL('../core/warning-outlines.js', import.meta.url), `(() => {
  "use strict";
  // Built with scripts/build-warning-outlines.mjs from Natural Earth 1:50m countries (public domain), simplified.
  // Which national warning service to ask about a place. Never drawn, and never decides whether a warning applies.
  globalThis.StormtraceCore ||= {};
  globalThis.StormtraceCore.WARNING_OUTLINES = ${JSON.stringify(outlines, null, 1).replace(/\n\s+"(?=[^"]*"[,\n])/g, '"').replace(/\n \]/g, ']')};
})();
`);
console.log(`${Object.keys(outlines).length} outlines, ${count} points`);
