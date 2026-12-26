import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import "../core/index.js";
import "../core/lightning.js";
import "../providers/satellite-lightning.js";
import "../client/lightning-feed.js";
import { loadApp } from "./helpers/app-harness.js";

const C = globalThis.StormtraceCore, Feed = globalThis.StormtraceLightningFeed;
const reader = vm.createContext({ console, TextDecoder });
vm.runInContext(readFileSync(new URL("../vendor/jsfive/hdf5.js", import.meta.url), "utf8"), reader);
const fixture = readFileSync(new URL("./fixtures/glm/goes18-quiet.nc", import.meta.url));
const key = "GLM-L2-LCFA/2026/360/20/OR_GLM-L2-LCFA_G18_s20263602000000_e20263602000200_c20263602000219.nc";
const total = (cells) => cells.reduce((sum, cell) => sum + cell.flashes, 0);
const headers = (values = {}) => ({ get: (name) => values[name] ?? null });

test("each place has one satellite, and places without one say so", () => {
  const name = (lat, lon) => C.lightningSatellite(lat, lon)?.id ?? null;
  assert.deepEqual([[51.5, -0.1], [6.5, 3.4], [25.2, 55.3], [40.7, -74], [-23.5, -46.6], [47.6, -122.3], [21.3, -157.9]].map((place) => name(...place)),
    ["meteosat", "meteosat", "meteosat", "goes19", "goes19", "goes18", "goes18"]);
  assert.deepEqual([[28.6, 77.2], [-33.9, 151.2], [35.7, 139.7], [80, 0], [NaN, 0], [95, 0]].map((place) => name(...place)), [null, null, null, null, null, null]);
  assert.deepEqual([...C.satellitesInView({ south: 49, north: 60, west: -8, east: 2 })], ["meteosat"]);
  assert.deepEqual([...C.satellitesInView({ south: -89, north: 89, west: -400, east: 400 })].sort(), ["goes18", "goes19", "meteosat"]);
  assert.equal(C.satellitesInView({ south: -40, north: -20, west: 120, east: 150 }).size, 0);
});

test("grouping keeps every flash, the first and last times, and one place per cell", () => {
  const start = Date.UTC(2026, 11, 26, 20), flash = (minutes, lat, lon) => ({ id: `${minutes}`, satellite: "goes19", time: start + minutes * 60000, lat, lon, flashes: 1 });
  const cells = C.groupFlashes([flash(1, -10.01, -50.01), flash(4, -10.19, -50.19), flash(6, -10.01, -50.01), flash(1, -12, -50)]);
  assert.equal(cells.length, 3); assert.equal(total(cells), 4);
  const pair = cells.find((cell) => cell.flashes === 2);
  assert.equal(pair.time, start + 60000); assert.equal(pair.latest, start + 4 * 60000); assert.ok(Math.abs(pair.lat + 10.1) < 1e-9);
  assert.ok(cells.every(C.isRecentCell));
  const hours = C.mergeOlderCells(cells);
  assert.equal(total(hours), 4); assert.equal(hours.length, 2); assert.ok(!hours.some(C.isRecentCell));
  assert.equal(C.cellSettled(pair, start + 5 * 60000), false); assert.equal(C.cellSettled(pair, start + 6 * 60000), true);
});

test("a real GOES file gives its flashes with unsigned packed times and full provenance", () => {
  const file = new reader.hdf5.File(fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.length), key);
  const flashes = C.normalizeGoesFile(file, key, "goes18", 5), start = Date.UTC(2026, 11, 26, 20);
  assert.equal(C.goesStart(key), start);
  assert.equal(flashes.length, 2);
  assert.deepEqual(flashes.map((flash) => flash.lat.toFixed(2)), ["-38.31", "37.60"]);
  for (const [index, packed] of [-17189, -15679].entries()) assert.equal(flashes[index].time, Math.round(start + ((packed + 65536) * 0.00038147560553625226 - 5) * 1000));
  assert.ok(flashes.every((flash) => flash.time >= start && flash.time < start + 20000));
  assert.equal(flashes[0].provenance.provider, "goes-glm"); assert.equal(flashes[0].provenance.upstreamId, key.split("/").pop()); assert.equal(flashes[0].provenance.observedAt, start);
  // The neighbouring satellite reports the same flashes from its own files.
  assert.equal(C.normalizeGoesFile(file, key, "goes19", 5).length, 0);
  assert.throws(() => C.normalizeGoesFile({ get: () => undefined }, key, "goes18", 5), { code: "malformed" });
});

test("GOES polling starts on a cell boundary, continues from the last file and comes back for one that failed", async () => {
  let now = Date.UTC(2026, 0, 1, 0, 7), fail = "", listed = [];
  const name = (time) => { const base = C.goesKeyBefore("goes18", time); return `${base}0_e20260010000000_c20260010000000.nc`; };
  const provider = new C.GoesLightningProvider({ id: "goes18", now: () => now, fetch: async (url, options) => {
    assert.equal(options.credentials, "omit");
    if (!url.includes("list-type")) { if (fail && url.endsWith(fail)) return { ok: false, status: 503, headers: headers() }; return { ok: true, headers: headers(), arrayBuffer: async () => new ArrayBuffer(1) }; }
    const after = decodeURIComponent(/start-after=([^&]+)/.exec(url)[1]); listed.push(after);
    const keys = []; for (let time = now - 30 * 60000; time <= now - 40000; time += 20000) if (name(time) > after) keys.push(name(time));
    return { ok: true, headers: headers(), text: async () => `<ListBucketResult>${keys.map((item) => `<Key>${item}</Key>`).join("")}<Key>../other</Key></ListBucketResult>` };
  }, readFile: () => ({ get: (column) => ({ value: { flash_lat: [40], flash_lon: [-130], flash_quality_flag: [0], flash_time_offset_of_first_event: [20000] }[column] }) }) });
  const first = await provider.poll();
  assert.equal(first.since, Date.UTC(2025, 11, 31, 23, 50), "across midnight and new year");
  assert.match(listed[0], /^GLM-L2-LCFA\/2025\/365\/23\//);
  assert.equal(first.records.length, (now - 40000 - first.since) / 20000 + 1); assert.equal(first.complete, false); assert.equal(first.health.available, true);
  now += 60000; fail = name(now - 60000);
  const second = await provider.poll();
  assert.equal(second.since, null); assert.equal(second.records.length, 1, "what arrived before the failure is kept");
  await assert.rejects(provider.poll()); fail = "";
  assert.equal((await provider.poll()).records.length, 2, "nothing is read twice");
  provider.restart(); assert.notEqual((await provider.poll()).since, null);
  const broken = new C.GoesLightningProvider({ id: "goes19", now: () => now, fetch: async () => ({ ok: true, headers: headers(), text: async () => "<html>" }) });
  await assert.rejects(broken.poll(), { code: "malformed" }); assert.equal(broken.health.lastError.code, "malformed");
});

test("Meteosat pictures become storm cells that hold at least what the colours say", async () => {
  const frame = Date.UTC(2026, 11, 26, 20, 35), view = { west: 0, south: 50, east: 0.4, north: 50.2, degrees: 0.05 };
  const data = new Uint8ClampedArray(8 * 4 * 4), paint = (x, y, colour) => data.set([...colour, 255], (y * 8 + x) * 4);
  paint(0, 0, [255, 255, 201]); paint(1, 0, [253, 148, 63]); paint(7, 3, [139, 0, 38]);
  const cells = C.normalizeMeteosatFrame({ width: 8, height: 4, data }, frame, 5, view);
  assert.deepEqual(cells.map((cell) => cell.flashes), [10, 20]);
  assert.equal(cells[0].time, frame); assert.equal(cells[0].latest, frame + 300000); assert.ok(Math.abs(cells[0].lon - 0.05) < 1e-9);
  assert.throws(() => C.normalizeMeteosatFrame({ width: 8, height: 4, data: data.slice(4) }, frame, 5, view), { code: "malformed" });

  let now = frame + 14 * 60000, type = "image/png", asked = [];
  const provider = new C.MeteosatLightningProvider({ now: () => now, decodeImage: async () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }), fetch: async (url) => {
    if (url.includes("GetCapabilities")) return { ok: true, headers: headers(), text: async () => `<Dimension name="time" default="2026-12-26T20:${now > frame + 15 * 60000 ? "40" : "35"}:00Z" units="ISO8601">` };
    asked.push(new URL(url).searchParams.get("time")); return { ok: true, headers: headers({ "content-type": type }), blob: async () => ({}) };
  } });
  const first = await provider.poll();
  assert.equal(first.complete, true); assert.equal(asked.length, 12); assert.equal(asked.at(-1), "2026-12-26T20:35:00.000Z");
  await provider.poll(); assert.equal(asked.length, 12, "the same picture is not downloaded again");
  now += 5 * 60000; type = "text/xml"; await assert.rejects(provider.poll(), { code: "malformed" });
  type = "image/png"; asked = []; await provider.poll(); assert.deepEqual(asked, ["2026-12-26T20:40:00.000Z"]);
  provider.restart(); asked = []; now += 40 * 60000; await provider.poll();
  assert.ok(asked.every((time) => Date.parse(time) >= now - 70 * 60000), "never a picture the hourly archive already holds");
});

test("the feed downloads only the satellites that are wanted, backs off, and asks again after a pause", async () => {
  const timers = new Map(); let ids = 0, wanted = new Set(["a"]), fail = false, hold = null;
  const received = [], states = [], calls = { a: 0, b: 0 }, restarts = [];
  const provider = (id) => ({ id, interval: 20000, satellite: { name: id.toUpperCase() }, restart: () => restarts.push(id), poll: async () => { calls[id] += 1; if (hold) await hold; if (fail) throw new Error("offline"); return { records: [1], since: null, complete: false, health: {} }; } });
  const feed = Feed.create({ providers: [provider("a"), provider("b")], wanted: () => wanted, onLightning: (batch) => received.push(batch), onStatus: (status) => states.push(status), setTimer: (run, delay) => { timers.set(++ids, { run, delay }); return ids; }, clearTimer: (id) => timers.delete(id) });
  const settle = () => new Promise(setImmediate), fire = async () => { const [id, timer] = [...timers].at(-1); timers.delete(id); timer.run(); await settle(); return timer.delay; };
  feed.start(); await settle();
  assert.deepEqual(calls, { a: 1, b: 0 }); assert.equal(received[0].first, true); assert.deepEqual(states.at(-1), { watching: ["A"], failed: [], waiting: [] });
  assert.equal(await fire(), 20000); assert.equal(received[1].first, false);
  fail = true; await fire(); assert.deepEqual(states.at(-1).failed, ["A"]); assert.equal(await fire(), 40000); assert.equal([...timers.values()].at(-1).delay, 80000);
  fail = false; await fire();
  wanted = new Set(["b"]); feed.refresh(); await settle(); assert.equal(calls.b, 1);
  let release; hold = new Promise((resolve) => { release = resolve; }); const before = received.length;
  await fire(); feed.stop(); release(); await settle();
  assert.equal(received.length, before); assert.deepEqual(restarts, ["b"]); assert.equal(timers.size, 0);
});

const batch = (app, records, extra = {}) => app.receiveLightning({ provider: { id: "goes19", satellite: { id: "goes19", name: "GOES-19" } }, records, since: null, complete: false, first: false, health: {}, ...extra });
const provenance = (time, provider = "goes-glm") => ({ provider, sourceAuthority: "test", observedAt: time, transformations: [] });
const flash = (app, age, lat = -10.05, lon = -50.05) => ({ id: `${age}:${lat}`, satellite: "goes19", time: app.now() - age, lat, lon, flashes: 1, deviation: 10000, provenance: provenance(app.now() - age) });
const flashesHeld = (app) => total([...app.state.strikes.values()]);

test("what the retired volunteer feed had saved is deleted, once, and nothing else", async () => {
  const app = loadApp(), replaced = [], now = app.now();
  const saved = [{ id: "123", time: now - 1000, lat: 1, lon: 1 }, { id: "124", time: now - 900, lat: 1, lon: 1, provenance: provenance(now, "lightningmaps") },
    { id: "provider:9", time: now - 800, lat: 1, lon: 1 }, { ...flash(app, 700), id: "cell:goes19:1:1:1", latest: now - 700 }];
  app.useStrikeStorage({ load: async () => saved, replace: (_db, ids, rows) => replaced.push([Array.from(ids), rows.length]) });
  app.state.db = {}; await app.loadHistory();
  assert.deepEqual(replaced, [[["123", "124"], 0]]); assert.deepEqual([...app.state.strikes.keys()], ["provider:9", "cell:goes19:1:1:1"]);
});

test("new flashes add to a storm cell, and a fresh start replaces what was saved", () => {
  const app = loadApp(), slot = Math.floor(app.now() / 300000) * 300000;
  app.advance(slot + 299000 - app.now());
  batch(app, [flash(app, 5000), flash(app, 4000)]); batch(app, [flash(app, 1000)]);
  assert.equal(app.state.strikes.size, 1); assert.equal(flashesHeld(app), 3);
  assert.equal(app.state.strikeTimeline.length, 1);
  batch(app, [flash(app, 5000), flash(app, 4000), flash(app, 1000)], { since: slot });
  assert.equal(flashesHeld(app), 3, "downloaded again, not counted again");
  assert.equal(app.satelliteRate().recent, 3);
});

test("joining older cells keeps every flash and the order of the archive", () => {
  const app = loadApp();
  for (let minutes = 170; minutes > 0; minutes -= 5) batch(app, [flash(app, minutes * 60000), flash(app, minutes * 60000 - 1000, 5.05)]);
  assert.equal(flashesHeld(app), 68);
  for (let run = 0; run < 3; run += 1) { app.archiveOlderCells(true); app.advance(20 * 60000); }
  assert.equal(flashesHeld(app), 68); assert.ok(app.state.strikes.size < 40);
  const times = Array.from(app.state.strikeTimeline.slice(app.state.strikeTimelineStart), (cell) => cell.time);
  assert.deepEqual(times, [...times].sort((a, b) => a - b)); assert.equal(times.length, app.state.strikes.size);
  app.advance(25 * 3600000); app.trimMemory(); assert.equal(app.state.strikes.size, 0);
});

test("the live view keeps Meteosat's last picture until the next one can arrive", () => {
  const app = loadApp(); Object.assign(app.bounds, { west: -10, east: 10, south: 40, north: 60 });
  const time = app.now() - 18 * 60000, cell = { id: `cell:meteosat:${time}:1:1`, satellite: "meteosat", time, latest: time + 300000, lat: 51, lon: 0, flashes: 7, deviation: 10000, provenance: provenance(time, "meteosat-li") };
  app.receiveLightning({ provider: { id: "meteosat", satellite: { id: "meteosat", name: "Meteosat" } }, records: [cell], since: null, complete: true, first: true, health: {} });
  app.render(); assert.equal(app.els.visibleCount.textContent, "7");
  assert.match(app.strikePopup(app.state.strikes.get(cell.id)), /At least 7/); assert.doesNotMatch(app.strikePopup(app.state.strikes.get(cell.id)), /Polarity/);
  app.receiveLightning({ provider: { id: "meteosat", satellite: { id: "meteosat", name: "Meteosat" } }, records: [cell], since: null, complete: true, first: true, health: {} });
  assert.equal(flashesHeld(app), 7); assert.equal(app.satelliteRate().recent, 7);
  app.advance(13 * 60000); app.render(); assert.equal(app.els.visibleCount.textContent, "0");
});

test("alerts use satellite lightning near the saved location", () => {
  const app = loadApp({ notificationPermission: "granted" });
  Object.assign(app.state, { userLocation: { lat: -10, lon: -50, accuracy: 0 }, notificationsEnabled: true, radiusMiles: 20 });
  batch(app, [flash(app, 10 * 60000), flash(app, 5000, 20)]); assert.equal(app.notifications.length, 0, "old, or far away");
  batch(app, [flash(app, 5000, 20), flash(app, 6000)]); assert.equal(app.notifications.length, 1); assert.match(app.notifications[0].body, /^About /);
  app.document.hidden = true;
  app.state.userLocation = { lat: 40, lon: -106.2, accuracy: 0 };
  assert.deepEqual([...app.wantedSatellites()].sort(), ["goes18", "goes19"], "a circle across two satellites needs both");
});

test("far out, one dot stands for cells on the same pixels, and a place without a satellite is named", () => {
  const app = loadApp(); let zoom = 2; app.state.map.getZoom = () => zoom;
  batch(app, Array.from({ length: 40 }, (_, index) => flash(app, 1000 + index, -10.1 + Math.floor(index / 8) * 0.2, -50.1 + (index % 8) * 0.2)));
  app.render(); assert.ok(app.markers.size < 5); assert.equal(app.els.visibleCount.textContent, "40"); assert.match(app.elements.get("#renderCoverage").textContent, /Zoom in/);
  zoom = 9; app.render(); assert.equal(app.markers.size, 40);
  app.state.userLocation = { lat: -33.9, lon: 151.2, accuracy: 0, source: "manual" }; app.updateLocationUI();
  assert.match(app.els.locationState.innerHTML, /no free lightning satellite/);
  app.state.userLocation = { lat: 51.5, lon: 0, accuracy: 0, source: "manual" }; app.updateLocationUI(); assert.doesNotMatch(app.els.locationState.innerHTML, /satellite/);
});
