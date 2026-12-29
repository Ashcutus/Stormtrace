import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deflateSync, inflateRawSync, crc32 } from "node:zlib";
import C from "../core/index.js";
import { RainWatch } from "../platform/rain-watch.js";

const MINUTE = 60000, AT = Date.parse("2026-06-15T13:45:00Z"), PLYMOUTH = { lat: 50.4, lon: -4.1 }, TAMPA = { lat: 27.9, lon: -82.5 };
const LEGEND = { unit: "mm/h", levels: [0.1, 0.5, 1, 2, 4, 8, 16, 32], colours: ["#62c7ff", "#3594ed", "#3dc76e", "#a9de45", "#ffda37", "#ff9738", "#ed4c55", "#c250db"] };
const UK = { source: "metoffice-radar", bounds: [-13, 48, 4, 62], width: 640, height: 800 };
const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));

/** A square of cells around the place, filled by a function of kilometres to the east and north. */
function grid(minutesBefore, rate, { reach = 200, cellKm = 4, pixelKm = 4 } = {}) {
  const half = reach / cellKm, size = half * 2 + 1, rates = new Float32Array(size * size);
  for (let j = 0, i = 0; j < size; j++) for (let k = 0; k < size; k++, i++) rates[i] = rate((k - half) * cellKm, (half - j) * cellKm);
  return { size, cellKm, pixelKm, observedAt: AT - minutesBefore * MINUTE, rates, readable: true };
}
/** Frames of a pattern that moves with a speed in km/h to the east and north. */
const moving = (pattern, east, north, times = [45, 30, 15, 0], options) => times.map((before) => grid(before, (x, y) => pattern(x + east * before / 60, y + north * before / 60), options));
// Uneven like real rain, so that there is something to follow along the band as well.
const texture = (x, y) => 2 + 1.6 * Math.sin(x / 9) * Math.cos(y / 13) + 0.8 * Math.sin((x + 2 * y) / 21);
const band = (left, right) => (x, y) => x > left && x < right && Math.abs(y) < 170 ? Math.max(0.3, texture(x, y)) : 0;
const minutes = (time) => (time - AT) / MINUTE;
/** Repeatable noise. */
function dice(seed) { return () => { seed = seed * 16807 % 2147483647; return seed / 2147483647; }; }

/** A picture as the providers draw it: transparent, with squares of a colour around some places. */
function picture({ bounds, width, height }, spots) {
  const data = new Uint8ClampedArray(width * height * 4), [west, south, east, north] = bounds;
  for (const { lat, lon, half = 3, rgba } of spots) {
    const px = Math.floor((lon - west) / (east - west) * width), py = Math.floor((merc(north) - merc(lat)) / (merc(north) - merc(south)) * height);
    for (let y = Math.max(0, py - half); y <= Math.min(height - 1, py + half); y++) for (let x = Math.max(0, px - half); x <= Math.min(width - 1, px + half); x++) data.set(rgba, (y * width + x) * 4);
  }
  return { width, height, data };
}
function png({ width, height, data }) {
  const chunk = (kind, body) => { const out = Buffer.alloc(body.length + 12); out.writeUInt32BE(body.length, 0); out.write(kind, 4, "latin1"); body.copy(out, 8); out.writeUInt32BE(crc32(out.subarray(4, body.length + 8)), body.length + 8); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height); for (let y = 0; y < height; y++) rows.set(data.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

test("every place gets the radar pictures that show it best", () => {
  const expected = {
    "metoffice-radar": [[50.4, -4.1], [51.5, -0.1], [51.13, 1.31], [60.15, -1.15], [58.2, -6.4], [54.6, -5.9], [53.35, -6.26], [51.9, -10.3], [49.2, -2.1], [49.45, -2.55], [52.6, 1.73]],
    "opera-radar": [[50.95, 1.86], [49.64, -1.62], [48.85, 2.35], [48.4, -4.5], [52.5, 13.4], [59.9, 10.75], [38.7, -9.1], [64.1, -21.9], [51.05, 3.7]],
    "eccc-rain": [[43.65, -79.38], [45.5, -73.57], [49.28, -123.12], [48.43, -123.37], [42.3, -83.03], [44.65, -63.57], [46.52, -84.33], [49.9, -97.14], [60.72, -135.05], [47.56, -52.71], [45.27, -66.06]],
    "noaa-conus": [[27.9, -82.5], [24.55, -81.78], [42.34, -83.06], [42.89, -78.88], [44.48, -73.21], [47.6, -122.3], [40.7, -74], [32.72, -117.16], [31.76, -106.45], [25.95, -97.45], [46.87, -68.01], [48.6, -93.4], [44.72, -67.46]],
    "noaa-alaska": [[61.2, -149.9], [58.3, -134.4], [55.35, -131.65]], "noaa-hawaii": [[21.3, -157.85], [19.7, -155.1]], "noaa-carib": [[18.45, -66.1], [18.34, -64.93]], "noaa-guam": [[13.47, 144.75], [15.2, 145.75]],
  };
  for (const [source, places] of Object.entries(expected)) for (const [lat, lon] of places) assert.equal(C.radarSourceFor(lat, lon), source, `${lat},${lon}`);
  for (const [lat, lon] of [[35.7, 139.7], [-33.9, 151.2], [19.4, -99.1], [25.67, -100.3], [25.05, -77.35], [23.1, -82.4], [64.2, -51.7], [0, 0], [NaN, 1], [91, 0], [undefined, undefined]]) assert.equal(C.radarSourceFor(lat, lon), null, `${lat},${lon}`);
});

test("the usual radar ranges tell seen places from unseen ones", () => {
  for (const [source, seen, unseen] of [
    ["metoffice-radar", [[50.4, -4.1], [51.5, -0.1], [53.35, -6.26], [57.15, -2.1]], [[61.5, -12], [49, -12.5]]],
    ["opera-radar", [[52.5, 13.4], [48.85, 2.35], [59.9, 10.75], [40.4, -3.7]], [[39.9, 32.8], [36.75, 25], [45, -20]]],
    ["eccc-rain", [[43.65, -79.38], [49.28, -123.12], [49.9, -97.14]], [[63.75, -68.5], [62, -100]]],
    ["noaa-alaska", [[61.2, -149.9]], [[52, -178]]],
  ]) {
    const range = C.radarRange(source), bounds = { "metoffice-radar": UK.bounds, "opera-radar": [-40, 30, 60, 72], "eccc-rain": [-141, 41, -52, 67], "noaa-alaska": [-180, 48, -129, 72] }[source];
    for (const [lat, lon] of seen) assert.equal(C.inRadarRange(range, bounds, { lat, lon }), true, `${source} ${lat},${lon}`);
    for (const [lat, lon] of unseen) assert.equal(C.inRadarRange(range, bounds, { lat, lon }), false, `${source} ${lat},${lon}`);
  }
  assert.equal(C.radarRange("noaa-hawaii"), null);
  assert.equal(C.inRadarRange(null, [-161, 18, -154, 23], { lat: 21.3, lon: -157.85 }), true);
  assert.equal(C.inRadarRange(null, [-161, 18, -154, 23], { lat: 30, lon: -157.85 }), false);
  const hatched = picture({ bounds: [0, 0, 1, 1], width: 32, height: 16 }, []); for (let y = 0; y < 16; y += 4) hatched.data[(y * 32 + 20) * 4 + 3] = 40;
  assert.deepEqual([...C.radarRangeFromHatching(hatched).cells], [1, 1, 0, 1, 1, 1, 0, 1]);
});

test("colours become rain rates, and colours off the scale become unknown", () => {
  const uk = C.rainScale("metoffice-radar", LEGEND), us = C.rainScale("noaa-conus", null), canada = C.rainScale("eccc-rain", null);
  assert.ok(Math.abs(uk.rate(0x62, 0xc7, 0xff) - Math.sqrt(0.05)) < 1e-9); assert.ok(Math.abs(uk.rate(0xc2, 0x50, 0xdb) - Math.sqrt(32 * 64)) < 1e-9); assert.ok(Number.isNaN(uk.rate(1, 2, 3)));
  // 23 dBZ is 1 mm/h; what is below 15 dBZ hardly ever reaches the ground.
  assert.ok(Math.abs(us.rate(41, 214, 77) - 1) < 0.1); assert.equal(us.rate(67, 94, 159), 0); assert.ok(us.rate(250, 0, 0) > 45); assert.ok(Number.isNaN(us.rate(120, 60, 0)));
  // Checked against the numbers GeoMet gives for its own picture.
  for (const [colour, rate] of [[[139, 199, 255], 0.18], [[0, 178, 0], 6.04], [[0, 236, 64], 2.73], [[147, 190, 0], 14.3], [[0, 107, 0], 11.5]]) assert.ok(Math.abs(canada.rate(...colour) / rate - 1) < 0.05, colour.join());
  assert.equal(C.rainScale("eccc-ptype", { unit: "category", categories: [] }), null); assert.equal(C.rainScale("eccc-snow", { unit: "cm/h" }), null); assert.equal(C.rainScale("noaa-ptype-conus", null), null); assert.equal(C.rainScale("metoffice-radar", null), null);
});

test("the grid puts rain where it is, and keeps no radar apart from dry", () => {
  const scale = C.rainScale(UK.source, LEGEND), wet = [0x3d, 0xc7, 0x6e, 195], near = (list, value) => list.some((v) => Math.abs(v - value) < 0.01);
  // 0.9 degrees north is 100 km; 1.41 degrees east at this latitude is 100 km.
  const image = picture(UK, [{ lat: 51.3, lon: -4.1, rgba: wet }, { lat: 50.4, lon: -2.69, rgba: wet }, { lat: 50.4, lon: -4.1, half: 1, rgba: [0, 0, 0, 1] }]);
  const g = C.rainGrid({ image, bounds: UK.bounds, scale, place: PLYMOUTH, observedAt: AT }), half = (g.size - 1) / 2, at = (x, y) => g.rates[(half - y / g.cellKm) * g.size + half + x / g.cellKm];
  assert.equal(g.cellKm, 2); assert.equal(g.size, 201); assert.equal(g.observedAt, AT); assert.equal(g.readable, true); assert.ok(g.pixelKm > 1.8 && g.pixelKm < 2);
  assert.ok(near([at(0, 100)], Math.SQRT2)); assert.ok(near([at(100, 0)], Math.SQRT2)); assert.equal(at(0, -100), 0); assert.equal(at(-100, 0), 0); assert.equal(at(0, 60), 0);
  assert.ok(Number.isNaN(at(0, 0)), "a trace of opacity marks no radar");
  assert.ok(Number.isNaN(C.rainGrid({ image, bounds: UK.bounds, scale, place: { lat: 48.5, lon: -4.5 } }).rates.at(-1)), "outside the picture");
  const ranged = C.rainGrid({ image, bounds: UK.bounds, scale, place: { lat: 60, lon: -10.5 }, range: C.radarRange(UK.source) });
  assert.ok(ranged.rates.some(Number.isNaN) && ranged.rates.some((v) => v === 0));
  assert.equal(C.rainGrid({ image: picture(UK, [{ ...PLYMOUTH, rgba: [9, 9, 9, 255] }]), bounds: UK.bounds, scale, place: PLYMOUTH }).readable, false);
  assert.equal(C.rainGrid({ image: picture({ bounds: [-126, 24, -66, 50], width: 960, height: 600 }, []), bounds: [-126, 24, -66, 50], scale, place: TAMPA }).cellKm, 4);
});

test("a band of rain on its way is timed, and further away means a wider range", () => {
  const widths = [];
  for (const [edge, arrives] of [[-20, 20], [-30, 30], [-45, 45]]) {
    const result = C.rainNowcast({ grids: moving(band(edge - 90, edge), 60, 0), now: AT });
    assert.equal(result.state, "starting"); assert.ok(minutes(result.from) <= arrives && minutes(result.to) >= arrives, `${edge}: ${minutes(result.from)} to ${minutes(result.to)}`);
    assert.ok(Math.abs(result.motion.kmh - 60) < 8 && Math.abs(result.motion.towards - 90) < 8); assert.equal(result.observedAt, AT); widths.push(result.to - result.from);
  }
  assert.ok(widths[2] > widths[0] && widths[0] >= 15 * MINUTE, widths.join());
  // The picture is older than the moment it is read: the rain has moved on in the meantime.
  const later = C.rainNowcast({ grids: moving(band(-135, -45), 60, 0), now: AT + 15 * MINUTE });
  assert.ok(minutes(later.from) <= 45 && minutes(later.to) >= 45 && minutes(later.from) >= 15);
  const across = C.rainNowcast({ grids: moving((x, y) => y > 25 && y < 110 ? Math.max(0.3, texture(x, y)) : 0, 0, -50), now: AT });
  assert.equal(across.state, "starting"); assert.ok(Math.abs(across.motion.towards - 180) < 10);
});

test("rain that ends, goes on, passes by or moves away is told apart", () => {
  const ends = C.rainNowcast({ grids: moving(band(-15, 80), 60, 0), now: AT });
  assert.equal(ends.state, "stopping"); assert.ok(minutes(ends.from) <= 15 && minutes(ends.to) >= 15 && ends.from !== null);
  // An end further off is not timed, only hinted at.
  const later = C.rainNowcast({ grids: moving(band(-45, 80), 60, 0), now: AT });
  assert.deepEqual([later.state, later.from, later.to], ["raining", null, null]); assert.ok(later.chance > 0.7 && minutes(later.until) >= 30 && minutes(later.until) <= 50); assert.equal(C.rainLine(later, { now: AT }).title, "Rain likely now, may ease within the hour");
  const on = C.rainNowcast({ grids: moving(band(-190, 60), 40, 0), now: AT });
  assert.equal(on.state, "raining"); assert.ok(minutes(on.until) >= 50 && on.from === null);
  for (const grids of [moving(band(30, 120), 60, 0), moving((x, y) => y > 60 && y < 130 ? Math.max(0.3, texture(x, y)) : 0, 60, 0)]) { const result = C.rainNowcast({ grids, now: AT }); assert.equal(result.state, "dry"); assert.ok(result.chance < 0.1); assert.ok(minutes(result.until) >= 60); assert.equal(result.peak, null); }
  // Rain that hangs over hills stays there and does not reach the valley beside it.
  const hills = moving((x, y) => x < -16 && x > -70 && Math.abs(y) < 60 ? Math.max(0.3, texture(x, y)) : 0, 0, 0), valley = C.rainNowcast({ grids: hills, now: AT });
  assert.ok(valley.motion.kmh < 5); assert.notEqual(valley.state, "starting");
});

test("strength is judged by the rain that is coming", () => {
  const strong = (factor) => C.rainNowcast({ grids: moving((x, y) => band(-110, -20)(x, y) * factor, 60, 0), now: AT });
  assert.equal(strong(0.3).peak, "light"); assert.equal(strong(1.2).peak, "moderate"); assert.equal(strong(12).peak, "heavy");
});

test("nothing is promised from dry pictures, specks, fading showers or noise", () => {
  const dry = C.rainNowcast({ grids: moving(() => 0, 0, 0), now: AT });
  assert.deepEqual([dry.state, dry.chance, dry.motion, dry.from, dry.to, dry.peak], ["dry", 0, null, null, null, null]);
  // Lone specks of clutter, wherever they are.
  const specks = C.rainNowcast({ grids: moving((x, y) => x % 24 === 0 && y % 24 === 0 ? 5 : 0, 0, 0), now: AT });
  assert.equal(specks.state, "dry"); assert.equal(specks.chance, 0);
  // Showers that come and go at random places have no motion to follow.
  const roll = dice(11), showers = [45, 30, 15, 0].map((before) => { const spots = Array.from({ length: 40 }, () => [roll() * 400 - 200, roll() * 400 - 200]); return grid(before, (x, y) => spots.some(([a, b]) => Math.hypot(a - x, b - y) < 10) ? 3 : 0); });
  const random = C.rainNowcast({ grids: showers, now: AT }); assert.ok(random.from === null && ["dry", "raining"].includes(random.state));
});

test("too little to go on gives no answer, or a careful one", () => {
  const rain = band(-110, -20);
  assert.equal(C.rainNowcast({ grids: [], now: AT }), null);
  assert.equal(C.rainNowcast({ grids: moving(rain, 60, 0), now: AT + 46 * MINUTE }), null, "too old");
  assert.equal(C.rainNowcast({ grids: moving(rain, 60, 0), now: AT - 10 * MINUTE })?.observedAt, AT - 15 * MINUTE, "a picture from the future is left out");
  assert.equal(C.rainNowcast({ grids: moving((x, y) => Math.hypot(x, y) < 30 ? NaN : rain(x, y), 0, 0), now: AT }), null, "no radar here");
  assert.equal(C.rainNowcast({ grids: moving(rain, 60, 0).map((g) => ({ ...g, readable: false })), now: AT }), null, "unknown colours");
  // Fast rain from beyond the edge of radar: the picture ends 12 minutes upwind.
  const edge = [45, 30, 15, 0].map((before) => grid(before, (x, y) => x < -20 ? NaN : Math.max(0, texture(x + 100 * before / 60, y) - 2))); assert.equal(C.rainNowcast({ grids: edge, now: AT }), null, "blind upwind");
  const single = C.rainNowcast({ grids: moving(rain, 60, 0, [0]), now: AT }); assert.equal(single.motion, null); assert.equal(single.state, "dry"); assert.ok(single.chance >= 0.1, "rain near by without a known motion is no dry spell");
  // One picture missing, and pictures at uneven times as the map services give them.
  for (const times of [[45, 15, 0], [45, 30, 0], [52, 37, 22, 0]]) { const result = C.rainNowcast({ grids: moving(rain, 60, 0, times), now: AT }); assert.equal(result.state, "starting"); assert.ok(minutes(result.from) <= 20 && minutes(result.to) >= 20, times.join()); }
  const grids = moving(rain, 60, 0); assert.deepEqual(C.rainNowcast({ grids: [...grids].reverse(), now: AT }), C.rainNowcast({ grids: moving(rain, 60, 0), now: AT }), "order does not matter and answers repeat");
});

test("the words are an estimate with round times, and only heavy rain soon is urgent", () => {
  const base = { observedAt: AT, source: "metoffice-radar", chance: 0.9, confidence: 0.8, peak: "moderate", from: null, to: null, until: null, motion: null, snow: false }, now = AT + 12 * MINUTE, say = (result, options) => C.rainLine({ ...base, ...result }, { now, ...options });
  const starting = { state: "starting", from: now + 22 * MINUTE, to: now + 34 * MINUTE };
  assert.deepEqual(say(starting), { title: "Rain likely in about 20 to 35 minutes", detail: "Estimate from Met Office radar at 14:45, 12 min ago.", urgent: false });
  assert.deepEqual(say({ ...starting, peak: "heavy" }), { title: "Heavy rain likely in about 20 to 35 minutes", detail: "Estimate from Met Office radar at 14:45, 12 min ago.", urgent: true });
  assert.equal(say({ ...starting, peak: "heavy", from: now + 41 * MINUTE, to: now + 58 * MINUTE }).urgent, false);
  assert.equal(say({ ...starting, from: now, to: now + 13 * MINUTE }).title, "Rain likely within about 15 minutes");
  assert.equal(say({ state: "stopping", peak: "heavy", from: now + 15 * MINUTE, to: now + 30 * MINUTE }).title, "Rain easing in about 15 to 30 minutes"); assert.equal(say({ state: "stopping", peak: "heavy", from: now, to: now + 30 * MINUTE }).urgent, false);
  assert.equal(say({ state: "dry", chance: 0.02, until: now + 60 * MINUTE }).title, "Dry for the next hour or so"); assert.equal(say({ state: "dry", chance: 0.02, until: now + 33 * MINUTE }).title, "Dry for the next 30 minutes or so");
  assert.equal(say({ state: "dry", chance: 0.3, until: now + 20 * MINUTE }).title, "Rain possible in the next hour or so");
  assert.equal(say({ state: "raining", chance: 0.1, until: now + 60 * MINUTE }).title, "Rain likely for the next hour or so"); assert.equal(say({ state: "raining", chance: 0.6, until: now + 40 * MINUTE }).title, "Rain likely now, may ease within the hour");
  assert.equal(say({ ...starting, snow: true, source: "eccc-rain" }).title, "Rain or snow likely in about 20 to 35 minutes"); assert.match(say({ ...starting, source: "noaa-conus" }).detail, /NOAA radar/); assert.match(say(starting, { time: () => "9:45 AM" }).detail, /at 9:45 AM,/);
  // A card that is written again later counts from then, and goes quiet once its time has passed.
  assert.equal(say(starting, { now: now + 10 * MINUTE }).title, "Rain likely in about 10 to 25 minutes"); assert.equal(say(starting, { now: now + 40 * MINUTE }), null);
  assert.equal(C.rainLine(null, { now }), null); assert.equal(say(starting, { now: AT + 50 * MINUTE }), null);
});

test("snow is only allowed for where and when it is likely", () => {
  const winter = Date.parse("2026-01-15T12:00:00Z");
  assert.equal(C.mayBeSnow("eccc-rain", { lat: 45.5, lon: -73.6 }, winter), true); assert.equal(C.mayBeSnow("eccc-rain", { lat: 45.5, lon: -73.6 }, AT), false); assert.equal(C.mayBeSnow("noaa-conus", TAMPA, winter), false);
  assert.equal(C.mayBeSnow("noaa-conus", { lat: 44, lon: -72 }, winter), true); assert.equal(C.mayBeSnow("opera-radar", { lat: 52.5, lon: 13.4 }, winter), true); assert.equal(C.mayBeSnow("metoffice-radar", PLYMOUTH, winter), false);
});

// Small squares of real pictures (Met Office, NOAA MRMS and EUMETNET OPERA), with what the pictures after them showed.
const LEVELS = LEGEND.levels, bandRate = (value) => value === 9 ? NaN : value ? Math.sqrt(LEVELS[value - 1] * (LEVELS[value] ?? 64)) : 0;
for (const sample of JSON.parse(readFileSync(new URL("./fixtures/rain/pictures.json", import.meta.url), "utf8"))) test(`real pictures: ${sample.name}`, () => {
  const last = Date.parse(sample.observedAt), now = last + sample.now * MINUTE, { size, cellKm, pixelKm } = sample;
  const grids = sample.grids.map((packed, i) => ({ size, cellKm, pixelKm, readable: true, observedAt: last - sample.minutesBefore[i] * MINUTE, rates: Float32Array.from(inflateRawSync(Buffer.from(packed, "base64")), bandRate) }));
  const result = C.rainNowcast({ grids, now }), wet = sample.seenLater.map(([after, cells]) => [last + after * MINUTE, cells >= 5]);
  if (sample.name === "showers-nearby") { assert.equal(result.state, "dry"); assert.match(C.rainLine(result, { now }).title, /^Rain possible/); return; }
  const starts = sample.name.endsWith("arrives"), change = wet.findIndex(([, rains]) => rains === starts), before = change ? wet[change - 1][0] : last;
  assert.equal(result.state, starts ? "starting" : "stopping"); assert.ok(result.from <= wet[change][0] && result.to >= before, "the change falls inside the range");
});

/** A provider with rain that comes from the west at 60 km/h, and a record of what was asked of it. */
function provider({ edgeKm = 30, times = [45, 30, 15, 0], missingDependencies = [], fail = () => null, legend = LEGEND, at = AT, extra = {} } = {}) {
  const calls = []; let busy = 0;
  const records = times.map((before) => ({ id: `frame-${at - before * MINUTE}`, observedAt: at - before * MINUTE, bounds: UK.bounds, ...extra }));
  return {
    calls, records, most: 0,
    async frames() { const error = fail("frames"); if (error) throw error; return { records, legend, missingDependencies, health: {} }; },
    async image(id) {
      calls.push(id); const error = fail(id); if (error) throw error;
      this.most = Math.max(this.most, ++busy); await new Promise((done) => setTimeout(done, 1)); busy--;
      const before = (at - Number(id.split("-")[1])) / MINUTE, spots = [];
      for (let x = -edgeKm - 100; x < -edgeKm; x += 6) for (let y = -120; y < 120; y += 6) if (texture(x, y) > 0.8) spots.push({ lat: PLYMOUTH.lat + y / 111.2, lon: PLYMOUTH.lon + (x - before) / 70.9, half: 1, rgba: texture(x, y) > 2.4 ? [0xa9, 0xde, 0x45, 195] : [0x3d, 0xc7, 0x6e, 195] });
      return png(picture(UK, spots));
    },
  };
}

test("the watch reads each picture once, one after the other, and keeps only the surroundings", async () => {
  const radar = provider(); let now = AT + 6 * MINUTE;
  const watch = new RainWatch({ providers: { "metoffice-radar": radar }, now: () => now }), { result, source, reason } = await watch.check(PLYMOUTH);
  assert.deepEqual([source, reason, result.state, result.source, result.snow], ["metoffice-radar", null, "starting", "metoffice-radar", false]); assert.ok(minutes(result.from) <= 30 && minutes(result.to) >= 30, `${minutes(result.from)} to ${minutes(result.to)}`);
  assert.equal(radar.calls.length, 4); assert.equal(radar.most, 1);
  now += MINUTE; const both = await Promise.all([watch.check(PLYMOUTH), watch.check(PLYMOUTH)]); assert.equal(both[0].result.state, "starting"); assert.equal(radar.calls.length, 4);
  let bytes = 0; const seen = new Set(), weigh = (value) => { if (!value || typeof value !== "object" || seen.has(value)) return; seen.add(value); if (ArrayBuffer.isView(value)) bytes += value.byteLength; else for (const item of value instanceof Map ? value.values() : Object.values(value)) weigh(item); }; weigh(watch.kept); assert.ok(bytes < 8e6, `${bytes} bytes kept`);
  // The next picture replaces the oldest one.
  radar.records.push({ ...radar.records.at(-1), id: `frame-${AT + 15 * MINUTE}`, observedAt: AT + 15 * MINUTE }); now = AT + 21 * MINUTE; await watch.check(PLYMOUTH);
  assert.equal(radar.calls.length, 5); assert.equal(watch.kept.grids.size, 4); assert.ok(!watch.kept.grids.has(radar.records[0].id));
  await watch.check({ lat: 51.5, lon: -0.1 }); assert.equal(radar.calls.length, 9, "another place needs its own surroundings");
});

test("the watch says why there is no answer and never throws", async () => {
  const look = async (radar, place = PLYMOUTH, now = AT + 6 * MINUTE) => { const { result, reason } = await new RainWatch({ providers: { "metoffice-radar": radar }, now: () => now }).check(place); assert.equal(result === null, reason !== null); return reason; };
  const failure = (code) => new C.ProviderError(code, "metoffice-radar", "render");
  assert.equal(await look(provider()), null);
  assert.equal(await look(provider(), { lat: 35.7, lon: 139.7 }), "no-source"); assert.equal(await look(provider(), TAMPA), "no-source"); assert.equal(await look(provider(), null), "no-source"); assert.equal(await look(undefined), "no-source");
  assert.equal(await look(provider({ missingDependencies: ["h5py"] })), "decoder"); assert.equal(await look(provider({ fail: () => failure("configuration") })), "decoder"); assert.equal(await look(provider({ fail: (id) => id === "frames" ? null : failure("configuration") })), "decoder");
  assert.equal(await look(provider(), PLYMOUTH, AT + 50 * MINUTE), "stale"); assert.equal(await look(provider({ times: [] })), "unavailable"); assert.equal(await look(provider({ fail: () => failure("network") })), "unavailable");
  assert.equal(await look(provider({ fail: (id) => id === `frame-${AT}` ? failure("timeout") : null })), "unavailable", "without the newest picture there is nothing to say");
  assert.equal(await look(provider({ fail: (id) => id === `frame-${AT - 15 * MINUTE}` ? failure("timeout") : null })), null, "an older one may be missing");
  assert.equal(await look(provider({ legend: null })), "unavailable"); assert.equal(await look({ ...provider(), image: async () => Buffer.from("not a picture") }), "unavailable"); assert.equal(await look({ frames: async () => ({}) }), "unavailable"); assert.equal(await look({}), "unavailable");
  const europe = provider({ extra: { bounds: [-40, 30, 60, 72] } }), ankara = await new RainWatch({ providers: { "opera-radar": europe }, now: () => AT + 6 * MINUTE }).check({ lat: 39.9, lon: 32.8 });
  assert.deepEqual([ankara.reason, ankara.source, europe.calls.length], ["too-far", "opera-radar", 0], "no picture is read for a place that no radar sees");
  const outage = provider({ extra: { coverage: {} }, fail: () => null }), image = outage.image.bind(outage), hatched = picture(UK, [{ ...PLYMOUTH, half: 30, rgba: [0, 0, 0, 50] }]); outage.image = (id) => id.endsWith("@coverage") ? Promise.resolve(png(hatched)) : image(id);
  assert.equal(await look(outage), "too-far", "a radar that is out does not make a dry day");
  const blind = provider({ extra: { coverage: {} } }), read = blind.image.bind(blind); let damaged = true, now = AT + 6 * MINUTE; blind.image = (id) => id.endsWith("@coverage") ? damaged ? Promise.resolve(Buffer.from("damaged")) : Promise.resolve(png(hatched)) : read(id);
  const again = new RainWatch({ providers: { "metoffice-radar": blind }, now: () => now }); assert.equal((await again.check(PLYMOUTH)).reason, "unavailable", "clear pixels say nothing without the source's own range");
  damaged = false; now += MINUTE; assert.equal((await again.check(PLYMOUTH)).reason, "too-far", "and it is asked for again at the next check");
  assert.equal(await look(provider({ legend: { unit: "mm/h", levels: [], colours: [] } })), "unavailable");
});

test("a question about a place that was left is not worked out any further", async () => {
  const radar = provider(), watch = new RainWatch({ providers: { "metoffice-radar": radar }, now: () => AT + 6 * MINUTE }), places = [PLYMOUTH, { lat: 51.5, lon: -0.1 }, { lat: 53.4, lon: -2.2 }];
  const answers = await Promise.all(places.map((place) => watch.check(place))); assert.deepEqual(answers.map(({ reason }) => reason === "superseded"), [true, true, false]); assert.ok(radar.calls.length <= 5);
  assert.notEqual((await watch.check(PLYMOUTH)).reason, "superseded");
});

test("rain that should be over is no longer called likely now", () => {
  const result = { state: "raining", peak: "light", chance: 0.5, until: AT + 15 * MINUTE, observedAt: AT, source: "metoffice-radar" };
  assert.match(C.rainLine(result, { now: AT + 12 * MINUTE }).title, /^Rain likely now/); assert.equal(C.rainLine(result, { now: AT + 30 * MINUTE }), null);
});
