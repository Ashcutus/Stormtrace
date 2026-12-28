import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import C from "../core/index.js";

const MINUTE = 60000, HOUR = 60 * MINUTE, KM = 111.195, start = Date.UTC(2026, 6, 1, 12), radians = (degrees) => degrees * Math.PI / 180;
const tampa = { lat: 27.9, lon: -82.5 }, plymouth = { lat: 50.4, lon: -4.1 };
/** A point some way from another, in km east and north. */
const away = ({ lat, lon }, east, north) => { const to = lat + north / KM; return { lat: to, lon: ((lon + east / KM / Math.cos(radians((lat + to) / 2)) + 540) % 360 + 360) % 360 - 180 }; };
/** Always the same scatter, so a test that passes keeps passing. */
function scatter(seed) { let state = seed; return () => { state = (state * 16807) % 2147483647; return state / 2147483647 - 0.5; }; }
/**
 * Flashes of one storm, a few every minute from `from` to `to` (minutes after the start), carried towards `towards` at `kmh`.
 * `size` is its width and depth in km. The storm is at `at` when the hour is up.
 */
function storm({ at, towards = 0, kmh = 0, from = 0, to = 60, size = [30, 30], perMinute = 8, seed = 7, satellite = "goes19" }) {
  const random = scatter(seed), flashes = [];
  for (let minute = from; minute < to; minute += 1) for (let index = 0; index < (typeof perMinute === "function" ? perMinute(minute) : perMinute); index += 1) {
    const run = kmh * (minute + 0.5 - 60) / 60;
    flashes.push({ satellite, time: start + (minute + 0.5) * MINUTE, flashes: 1, ...away(at, run * Math.sin(radians(towards)) + random() * size[0], run * Math.cos(radians(towards)) + random() * size[1]) });
  }
  return flashes;
}
const now = start + HOUR, goes = (...storms) => C.groupFlashes(storms.flat());
/** The same flashes as Meteosat's pictures show them: spots about 10 km wide on a 0.05 degree grid, five minutes at a time. */
function meteosat(flashes, skip = []) {
  const cells = new Map(), spots = new Map();
  for (const { time, lat, lon } of flashes) {
    const frame = Math.floor(time / C.LIGHTNING_SLOT_MS) * C.LIGHTNING_SLOT_MS;
    if (skip.includes((frame - start) / MINUTE)) continue;
    for (let y = -1; y <= 1; y += 1) for (let x = -1; x <= 1; x += 1) { const key = [frame, Math.floor(lat / 0.05) + y, Math.floor(lon / 0.05) + x].join(); spots.set(key, (spots.get(key) || 0) + 1); }
  }
  for (const [key, count] of spots) {
    const [frame, row, column] = key.split(",").map(Number), lat = (row + 0.5) * 0.05, lon = (column + 0.5) * 0.05, id = `cell:meteosat:${frame}:${Math.floor(lat / 0.2)}:${Math.floor(lon / 0.2)}`;
    const cell = cells.get(id) || { id, satellite: "meteosat", time: frame, latest: frame + 5 * MINUTE, lat: 0, lon: 0, spots: 0, flashes: 0 };
    cell.lat += lat; cell.lon += lon; cell.spots += 1; cell.flashes = Math.max(cell.flashes, Math.min(20, count)); cells.set(id, cell);
  }
  return [...cells.values()].map(({ spots: number, ...cell }) => ({ ...cell, lat: cell.lat / number, lon: cell.lon / number }));
}
const turn = (a, b) => Math.abs((a - b + 540) % 360 - 180);
const strongest = (cells, at = now) => C.trackStorms({ cells, now: at }).storms[0];
function assertMotion(motion, towards, kmh, message) {
  assert.ok(motion, `${message}: no motion`);
  assert.ok(turn(motion.towards, towards) <= 20, `${message}: towards ${motion.towards}, not ${towards}`);
  assert.ok(Math.abs(motion.kmh - kmh) <= Math.max(12, kmh * 0.3), `${message}: ${motion.kmh} km/h, not ${kmh}`);
}

test("a storm with a known motion is given that motion, on both kinds of satellite", () => {
  for (const [towards, kmh] of [[45, 60], [90, 40], [200, 50], [300, 80]]) {
    const flashes = storm({ at: tampa, towards, kmh });
    assertMotion(strongest(goes(flashes)).motion, towards, kmh, `GOES ${towards}`);
    const overUk = storm({ at: plymouth, towards, kmh });
    assertMotion(strongest(meteosat(overUk), now + 10 * MINUTE).motion, towards, kmh, `Meteosat ${towards}`);
  }
  const answer = C.trackStorms({ cells: goes(storm({ at: tampa, towards: 45, kmh: 60 })), now });
  assert.equal(answer.observedAt, start + 59.5 * MINUTE); assert.equal(answer.storms[0].observedAt, answer.observedAt);
  assert.equal(answer.storms[0].motion.confidence, "good"); assert.ok(answer.storms[0].radiusKm >= 10 && answer.storms[0].radiusKm <= 60);
});

test("a storm that stays does not move with the steps of the grid", () => {
  // On the corner of four cells its lightning hops 0.2 degrees within five minutes, which would be over 200 km/h.
  for (const seed of [3, 11, 29]) {
    const flashes = storm({ at: { lat: 28, lon: -82.4 }, size: [24, 24], perMinute: 1, seed });
    assert.ok((strongest(goes(flashes)).motion?.kmh ?? 0) < 20); assert.ok((strongest(meteosat(flashes), now + 10 * MINUTE).motion?.kmh ?? 0) < 20);
  }
});

test("the motion across a line of storms is found although the motion along it cannot be", () => {
  const { motion } = strongest(goes(storm({ at: tampa, towards: 90, kmh: 60, size: [20, 400], perMinute: 60 })));
  const across = motion.kmh * Math.sin(radians(motion.towards));
  assert.ok(Math.abs(across - 60) < 18, `across the line ${across}`);
});

test("storms far apart have their own motions", () => {
  const other = away(tampa, 0, 700), { storms } = C.trackStorms({ cells: goes(storm({ at: tampa, towards: 90, kmh: 50, perMinute: 12 }), storm({ at: other, towards: 270, kmh: 50, seed: 5 })), now });
  assertMotion(storms.find((item) => Math.abs(item.lat - tampa.lat) < 1).motion, 90, 50, "southern");
  assertMotion(storms.find((item) => Math.abs(item.lat - other.lat) < 1).motion, 270, 50, "northern");
});

test("the date line and high latitudes change nothing", () => {
  const taveuni = { lat: -16.8, lon: -179.98 }, tromso = { lat: 69.6, lon: 19 };
  const across = goes(storm({ at: taveuni, towards: 90, kmh: 60, satellite: "goes18" })), { storms } = C.trackStorms({ cells: across, now });
  assert.ok(storms.length <= 2, "one storm is not cut in two by the date line"); assertMotion(storms[0].motion, 90, 60, "date line"); assert.ok(Math.abs(storms[0].lon) > 178);
  const result = C.approachingStorm({ cells: goes(storm({ at: away(taveuni, -65, 0), towards: 90, kmh: 60, satellite: "goes18", perMinute: 20 })), place: taveuni, radiusMiles: 20, now });
  assert.equal(result.state, "approaching"); assert.equal(result.direction, "west");
  assertMotion(strongest(meteosat(storm({ at: tromso, towards: 0, kmh: 50 })), now + 10 * MINUTE).motion, 0, 50, "high latitude");
});

test("an approaching storm is announced with a window that holds its real arrival", () => {
  // 90 km to the south-west at 60 km/h: its edge meets the 32 km circle some 45 minutes from now.
  const cells = goes(storm({ at: away(tampa, -64, -64), towards: 45, kmh: 60, perMinute: 25 })), result = C.approachingStorm({ cells, place: tampa, radiusMiles: 20, now });
  assert.equal(result.state, "approaching"); assert.equal(result.direction, "south-west"); assert.notEqual(result.confidence, "low");
  assert.ok(turn(result.towards, 45) <= 20); assert.ok(Math.abs(result.mph - 37) <= 11); assert.ok(result.miles > 35 && result.miles < 56); assert.ok(result.closestMiles < 20);
  const arrival = now + 42 * MINUTE;
  assert.ok(result.arrival.from <= arrival && result.arrival.to >= arrival); assert.ok(result.arrival.to - result.arrival.from >= 15 * MINUTE); assert.ok(result.arrival.to <= now + 90 * MINUTE);
  const line = C.stormLine(result, { now, radiusMiles: 20 });
  assert.equal(line.title, "Storm heading your way");
  assert.match(line.detail, /^\d+ miles to the south-west\. Could come within 20 miles in (?:about \d+ to \d+|the next \d+) minutes\. Estimate from lightning (?:just now|\d+ min ago)\.$/);
});

test("a late picture is carried on from when it was taken", () => {
  const flashes = storm({ at: away(plymouth, -100, 0), towards: 90, kmh: 60, perMinute: 25 }), cells = meteosat(flashes);
  const early = C.approachingStorm({ cells, place: plymouth, radiusMiles: 20, now }), late = C.approachingStorm({ cells, place: plymouth, radiusMiles: 20, now: now + 15 * MINUTE });
  assert.equal(early.observedAt, start + HOUR); assert.equal(late.observedAt, start + HOUR);
  // A quarter of an hour at 60 km/h is 15 km, or some 9 miles.
  assert.ok(Math.abs(early.miles - late.miles - 9) < 4, `${early.miles} then ${late.miles}`);
  assert.match(C.stormLine(late, { now: now + 15 * MINUTE, radiusMiles: 20 }).detail, /Estimate from lightning 15 min ago\.$/);
});

test("missing pictures leave the motion as it was", () => {
  const flashes = storm({ at: plymouth, towards: 60, kmh: 55 });
  assertMotion(strongest(meteosat(flashes, [20, 25, 40, 50]), now + 10 * MINUTE).motion, 60, 55, "with gaps");
});

test("storms that pass or leave do not head your way", () => {
  const passing = C.approachingStorm({ cells: goes(storm({ at: away(tampa, -70, 85), towards: 90, kmh: 60 })), place: tampa, radiusMiles: 20, now });
  assert.equal(passing.state, "passing"); assert.equal(passing.arrival, null); assert.ok(passing.closestMiles > 30 && passing.closestMiles < 60); assert.equal(passing.closestDirection, "north");
  const leaving = C.approachingStorm({ cells: goes(storm({ at: away(tampa, 80, 0), towards: 90, kmh: 60 })), place: tampa, radiusMiles: 20, now });
  assert.equal(leaving.state, "leaving"); assert.equal(leaving.direction, "east"); assert.equal(C.stormLine(leaving, { now, radiusMiles: 20 }).title, "Storm moving away");
  assert.equal(C.stormLine(leaving, { now, radiusMiles: 20 }).urgent, false);
});

test("lightning inside the circle is here, and only called leaving when nothing follows it", () => {
  const ask = (...storms) => C.approachingStorm({ cells: goes(...storms), place: tampa, radiusMiles: 20, now }), gone = storm({ at: away(tampa, 30, 0), towards: 90, kmh: 70, size: [15, 15], perMinute: 2 });
  const alone = ask(gone), followed = ask(gone, storm({ at: away(tampa, -75, 0), towards: 90, kmh: 70, perMinute: 30, seed: 5 }));
  assert.equal(alone.state, "here"); assert.equal(alone.course, "away"); assert.equal(C.stormLine(alone, { now, radiusMiles: 20 }).title, "Storm within 20 miles, moving away");
  assert.equal(followed.state, "here"); assert.notEqual(followed.course, "away"); assert.equal(C.stormLine(followed, { now, radiusMiles: 20 }).urgent, true);
});

test("a single flash has no motion, and far lightning is nothing to speak of", () => {
  const flash = (at, minute = 58) => C.groupFlashes([{ satellite: "goes19", time: start + minute * MINUTE, flashes: 1, ...at }]);
  assert.equal(strongest(flash(tampa)).motion, null);
  const near = C.approachingStorm({ cells: flash(away(tampa, 60, 0)), place: tampa, radiusMiles: 20, now });
  assert.equal(near.state, "unclear"); assert.equal(near.towards, null); assert.equal(near.mph, null); assert.equal(near.confidence, "low"); assert.equal(near.arrival, null);
  assert.equal(C.stormLine(near, { now, radiusMiles: 20 }).title, "Storm nearby, path unclear");
  assert.equal(C.stormLine(C.approachingStorm({ cells: flash(away(tampa, 150, 0)), place: tampa, radiusMiles: 20, now }), { now, radiusMiles: 20 }), null);
  assert.equal(C.approachingStorm({ cells: flash(away(tampa, 260, 0)), place: tampa, radiusMiles: 20, now }), null);
});

test("no lightning, old lightning and hourly history give no storms", () => {
  assert.deepEqual(C.trackStorms({ cells: [], now }), { observedAt: null, storms: [] });
  assert.equal(C.approachingStorm({ cells: [], place: tampa, radiusMiles: 20, now }), null); assert.equal(C.stormLine(null, { now, radiusMiles: 20 }), null);
  const cells = goes(storm({ at: away(tampa, -60, 0), towards: 90, kmh: 60 }));
  assert.equal(C.approachingStorm({ cells, place: tampa, radiusMiles: 20, now: now + 45 * MINUTE }), null, "too old to say where the storm is now");
  assert.deepEqual(C.trackStorms({ cells: C.mergeOlderCells(cells), now }).storms, []);
  // The satellite has gone on reporting, so a storm without lightning for a quarter of an hour is over.
  const over = goes(storm({ at: away(tampa, -60, 0), towards: 90, kmh: 60, to: 44 }), storm({ at: away(tampa, 2000, 0) }));
  assert.equal(C.approachingStorm({ cells: over, place: tampa, radiusMiles: 20, now }), null);
});

test("two satellites side by side share a storm, and one that has stopped does not hold up the other", () => {
  const denver = { lat: 39.7, lon: -105 }, flashes = storm({ at: away(denver, -75, 0), towards: 90, kmh: 60, perMinute: 25 }), seam = away(denver, -80, 0).lon;
  const split = goes(flashes.map((flash) => ({ ...flash, satellite: flash.lon < seam ? "goes18" : "goes19" }))), whole = C.approachingStorm({ cells: split, place: denver, radiusMiles: 20, now });
  assert.equal(whole.state, "approaching"); assert.ok(turn(whole.towards, 90) <= 20);
  assertMotion(strongest(split).motion, 90, 60, "across the seam");
  const stopped = goes(storm({ at: away(denver, -75, 0), towards: 90, kmh: 60, to: 20, satellite: "goes18" }), storm({ at: away(denver, 75, 0), towards: 270, kmh: 60, perMinute: 25 }));
  const other = C.approachingStorm({ cells: stopped, place: denver, radiusMiles: 20, now });
  assert.equal(other.direction, "east"); assert.equal(other.state, "approaching");
});

test("growing and fading storms are told apart", () => {
  const trend = (perMinute) => strongest(goes(storm({ at: tampa, towards: 90, kmh: 40, perMinute }))).trend;
  assert.equal(trend(8), "steady"); assert.equal(trend((minute) => minute < 50 ? 4 : 16), "growing"); assert.equal(trend((minute) => minute < 50 ? 16 : 4), "fading");
});

test("the order of the cells does not matter and nothing given is changed", () => {
  const cells = goes(storm({ at: away(tampa, -64, -64), towards: 45, kmh: 60, perMinute: 25 })), copy = structuredClone(cells), ask = (list) => C.approachingStorm({ cells: list, place: tampa, radiusMiles: 20, now });
  const { chance, ...one } = ask(cells), { chance: again, ...two } = ask([...cells].reverse());
  assert.ok(Math.abs(chance - again) < 1e-6); assert.equal(one.state, two.state); assert.ok(Math.abs(one.miles - two.miles) < 0.01); assert.deepEqual(cells, copy);
});

test("the card is short, never certain and urgent only for storms that are here or sure and close in time", () => {
  const base = { state: "approaching", miles: 34.6, direction: "south-west", towards: 45, mph: 35, course: "nearer", closestMiles: 4, closestDirection: "north", arrival: { from: now + 41 * MINUTE, to: now + 58 * MINUTE }, observedAt: now - 6 * MINUTE, confidence: "good", chance: 0.7 };
  const line = (changes) => C.stormLine({ ...base, ...changes }, { now, radiusMiles: 20 });
  assert.deepEqual(line({}), { title: "Storm heading your way", detail: "35 miles to the south-west. Could come within 20 miles in about 40 to 60 minutes. Estimate from lightning 6 min ago.", urgent: false });
  const soon = line({ miles: 22, arrival: { from: now + 2 * MINUTE, to: now + 23 * MINUTE } });
  assert.match(C.stormLine({ ...base, arrival: { from: now, to: now + 23 * MINUTE } }, { now, radiusMiles: 20, inside: true }).detail, /Some lightning has already been within 20 miles\. More could come in the next 25 minutes\./);
  assert.equal(soon.urgent, true); assert.equal(soon.detail, "About 20 miles to the south-west. Could come within 20 miles in the next 25 minutes. Estimate from lightning 6 min ago.");
  const low = line({ confidence: "low", arrival: { from: now, to: now + 30 * MINUTE } });
  assert.equal(low.title, "Storm may come your way"); assert.equal(low.urgent, false); assert.match(low.detail, /About an even chance of lightning within 20 miles in the next 90 minutes\./);
  assert.equal(line({ state: "passing" }).title, "Storm may pass to the north"); assert.equal(line({ state: "leaving", miles: 60 }), null); assert.equal(line({ state: "here", miles: 3 }).detail, "Within about 5 miles. Estimate from lightning 6 min ago.");
  for (const state of ["here", "approaching", "passing", "leaving", "unclear"]) for (const confidence of ["low", "fair", "good"]) for (const course of ["nearer", "away", "unclear"]) {
    const { title, detail } = line({ state, confidence, course });
    assert.ok(title.length < 60, title); assert.match(detail, /Estimate from lightning/); assert.doesNotMatch(`${title} ${detail}`, /\bwill\b|certain|\d:\d\d/);
  }
});

test("thousands of cells are worked through quickly", () => {
  const cells = goes(...Array.from({ length: 90 }, (_, index) => storm({ at: { lat: 20 + index % 10 * 3, lon: -110 + Math.floor(index / 10) * 5 }, towards: 60, kmh: 50, size: [70, 70], seed: index + 2 })));
  assert.ok(cells.length > 5000);
  const before = performance.now(), { storms } = C.trackStorms({ cells, now }), took = performance.now() - before;
  assert.ok(storms.length >= 90); assert.ok(took < 1500, `${took} ms`); // About 50 ms on a desktop; slow machines get room.
});

// Real lightning, cut out around well-known cities. What came afterwards is noted in each file.
function sample(name) {
  const file = JSON.parse(readFileSync(new URL(`./fixtures/storm-track/${name}.json`, import.meta.url), "utf8")), from = Date.parse(file.start);
  const cells = file.cells.map(([time, latest, lat, lon, flashes], index) => ({ id: `cell:${file.satellite}:${index}`, satellite: file.satellite, time: from + time * 1000, latest: from + latest * 1000, lat: lat / 1000, lon: lon / 1000, flashes }));
  const at = Date.parse(file.now), result = C.approachingStorm({ cells, place: file.place, radiusMiles: 20, now: at });
  return { result, line: C.stormLine(result, { now: at, radiusMiles: 20 }), came: file.lightningWithin20MilesAfterMinutes, minutes: (time) => (time - at) / MINUTE };
}

test("real storms ahead of a cold front are announced before they arrive", () => {
  const { result, line, came, minutes } = sample("cold-front-shreveport");
  assert.equal(result.state, "approaching"); assert.notEqual(result.confidence, "low"); assert.equal(result.direction, "west"); assert.ok(turn(result.towards, 60) <= 25);
  assert.equal(came, 12); assert.ok(minutes(result.arrival.from) <= came && minutes(result.arrival.to) >= came); assert.equal(line.urgent, true);
});

test("real Meteosat storms are announced where they went and not where they had been", () => {
  const munich = sample("summer-storms-munich"), berlin = sample("summer-storms-berlin");
  assert.equal(munich.result.state, "approaching"); assert.ok(turn(munich.result.towards, 85) <= 25);
  assert.equal(munich.came, 53); assert.ok(munich.minutes(munich.result.arrival.from) <= 53 && munich.minutes(munich.result.arrival.to) >= 53);
  assert.equal(berlin.came, null); assert.equal(berlin.result.state, "leaving"); assert.equal(berlin.line.title, "Storm moving away");
});
