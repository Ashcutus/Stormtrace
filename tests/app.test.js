import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { historyDatabase, loadApp } from "./helpers/app-harness.js";

const ids = (strikes) => Array.from(strikes, (strike) => strike.id);
const origin = { provider: "lightning-history", sourceAuthority: "test", transformations: [] };
const strike = (id, time, lon = 0) => ({ id: String(id), time, lat: 0, lon, provenance: origin });

test("late packets keep ordering and avoid traversing or copying the archive prefix", () => {
  const app = loadApp();
  app.ingestStrikes(Array.from({ length: 90000 }, (_, i) => strike(i, app.now() - 90000 + i)), false, false);
  let reads = 0;
  const timeline = new Proxy(app.state.strikeTimeline, {
    get(target, key) {
      if (/^\d+$/.test(String(key))) reads++;
      return Reflect.get(target, key);
    },
  });
  app.state.strikeTimeline = timeline;
  app.ingestStrikes([strike("late", app.now() - 2.5)], false, false);
  assert.equal(app.state.strikeTimeline, timeline);
  assert.ok(reads < 200, `one late record read ${reads} archive elements`);
  assert.equal(app.state.strikes.size, 90000);
  const active = Array.from(timeline.slice(app.state.strikeTimelineStart));
  assert.equal(active.at(-3).id, "late");
  assert.equal(active[0].id, "1");
});

test("backfill, equal timestamps, duplicate packets, eviction and compaction retain newest records", () => {
  const app = loadApp();
  const input = Array.from({ length: 95000 }, (_, i) => strike(i, app.now() - 95000 + Math.floor(i / 2)));
  app.ingestStrikes(input.slice(90000), false, false);
  app.ingestStrikes(input.slice(0, 90000), false, false);
  app.ingestStrikes(input.slice(-100), false, false);
  const active = app.state.strikeTimeline.slice(app.state.strikeTimelineStart);
  assert.deepEqual(ids(active), ids(input.slice(-90000)));
  assert.equal(app.state.strikes.size, 90000);
  for (const cutoff of [app.now() - 40000, app.now() - 60000, app.now() - 20000, app.now()]) {
    assert.equal(app.state.strikeTimeline.length - app.timelineIndexAtOrAfter(cutoff),
      active.filter((row) => row.time >= cutoff).length);
  }
  app.advance(24 * 60 * 60 * 1000);
  app.trimMemory();
  assert.equal(app.state.strikes.size, 0);
});

test("oversized history loads the newest 90000 records, including timestamp ties", async () => {
  const app = loadApp();
  const input = Array.from({ length: 91000 }, (_, i) => strike(String(i).padStart(5, "0"), app.now() - 91000 + Math.floor(i / 7)));
  const history = historyDatabase(input);
  app.state.db = history.db;
  await app.loadHistory();
  assert.equal(app.state.loadedHistoryCount, 90000);
  assert.deepEqual([...app.state.strikes.keys()].sort(), input.slice(-90000).map((row) => row.id));
  assert.equal(history.calls.bulk, 1);
  assert.equal(history.calls.cursorCallbacks, 2);
  assert.deepEqual(history.calls.advances, [1000]);
  assert.equal(history.calls.bulkValues, 90006);
  assert.equal(app.state.lastStrike.time, input.at(-1).time);
});

test("history overflow by one record and an archive of tied timestamps keep the correct newest keys", async () => {
  for (const tied of [false, true]) {
    const app = loadApp();
    const input = Array.from({ length: 90001 }, (_, i) => strike(String(i).padStart(5, "0"),
      app.now() - (tied ? 0 : 90001 - i)));
    const history = historyDatabase([strike("expired", app.now() - 25 * 60 * 60 * 1000), ...input]);
    app.state.db = history.db;
    await app.loadHistory();
    assert.deepEqual([...app.state.strikes.keys()], input.slice(1).map((row) => row.id));
    assert.equal(history.calls.bulk, 1);
    assert.equal(history.calls.cursorCallbacks, 2);
    assert.deepEqual(history.calls.advances, [1]);
    assert.equal(history.calls.bulkValues, tied ? 90001 : 90000);
  }
});

test("normal history uses a bulk read and excludes expired records", async () => {
  const app = loadApp();
  const history = historyDatabase([
    strike("expired", app.now() - 25 * 60 * 60 * 1000), strike("recent", app.now()),
  ]);
  app.state.db = history.db;
  await app.loadHistory();
  assert.deepEqual([...app.state.strikes.keys()], ["recent"]);
  assert.equal(history.calls.bulk, 1);
  assert.equal(history.calls.cursors, 0);
});

test("live reception starts before cached and provider history finish and preserves early arrivals", async () => {
  const open = {};
  let providerStarted, live = 0;
  const providerRequested = new Promise((resolve) => { providerStarted = resolve; });
  let completeProvider;
  const providerResponse = new Promise((resolve) => { completeProvider = resolve; });
  const app = loadApp({
    indexedDB: { open: () => open },
    fetch(url) {
      if (/amazonaws|eumetsat/.test(url)) { live += 1; return new Promise(() => {}); }
      assert.equal(url, "/api/history?since_minutes=1440");
      providerStarted();
      return providerResponse;
    },
  });
  const history = historyDatabase([
    strike("shared", app.now() - 2000), strike("cached", app.now() - 3000),
  ], { paused: true });
  open.result = history.db;
  const starting = app.startReceiver();
  assert.equal(live, 0, "storage opens before receiving live data");
  open.onsuccess();
  await new Promise(setImmediate);
  assert.ok(live > 0, "cached history has not finished yet");
  assert.equal(app.state.strikes.size, 0);
  app.ingestStrikes([strike("live", app.now()), strike("shared", app.now() - 1)], true);
  assert.equal(app.state.pendingWrites.size, 2, "early live strikes are queued for storage");
  history.resume();
  await providerRequested;
  assert.equal(app.state.strikes.size, 3);
  completeProvider({ ok: true, json: async () => ({ configured: true, flashes: [
    strike("provider", app.now() - 4000), strike("shared", app.now() - 5000),
  ] }) });
  await starting;
  assert.equal(app.state.strikes.size, 4);
  assert.equal(app.state.lastStrike.id, "live");
  assert.equal(app.state.strikes.get("shared").time, app.now() - 1);
  assert.deepEqual(ids(app.state.strikeTimeline), ["provider", "cached", "shared", "live"]);
  assert.deepEqual([...app.state.pendingWrites.keys()].sort(), ["live", "provider", "shared"]);
});

test("storage failure permits live reception and startup respects a pending pause", async () => {
  for (const paused of [false, true]) {
    const open = {};
    let live = 0;
    const app = loadApp({ indexedDB: { open: () => open }, fetch: async (url) => { if (/amazonaws|eumetsat/.test(url)) live += 1; return { ok: false }; } });
    const starting = app.startReceiver();
    app.state.monitoringPaused = paused;
    open.onerror();
    await starting;
    assert.equal(app.state.db, null);
    assert.equal(live > 0, !paused);
  }
});

test("demo startup skips real storage, provider history and the live socket", async () => {
  let databaseOpens = 0;
  let requests = 0;
  const app = loadApp({
    search: "?demo=1",
    indexedDB: { open() { databaseOpens++; throw new Error("Unexpected database open"); } },
    fetch: async () => { requests++; return { ok: false }; },
  });
  await app.startReceiver();
  assert.equal(databaseOpens, 0);
  assert.equal(requests, 0);
  assert.equal(app.state.strikes.size, 760);
  assert.ok([...app.state.strikes.keys()].every((id) => id.startsWith("demo:")));
  assert.equal(app.state.pendingWrites.size, 0);
  assert.notEqual(app.state.demoTimer, null);
});

test("markers stay in the counted world copy while panning and keep selection", () => {
  const app = loadApp();
  Object.assign(app.bounds, { west: 170, east: 190, south: -10, north: 10 });
  app.ingestStrikes([strike("dateline", app.now(), -175), strike("offscreen", app.now(), 0)], false, false);
  app.advance(500);
  const marker = app.state.strikeMarkers.get("dateline");
  assert.equal(app.els.visibleCount.textContent, "1");
  assert.equal(marker.getLatLng().lng, 185);
  assert.equal(app.markers.size, 1);
  marker.openPopup();
  assert.match(marker.popupContent(), /175\.00° W/);
  for (const [west, east, expected] of [[-190, -170, -175], [890, 910, 905]]) {
    Object.assign(app.bounds, { west, east });
    app.render();
    assert.equal(app.state.strikeMarkers.get("dateline"), marker);
    assert.equal(marker.getLatLng().lng, expected);
    assert.equal(app.state.selectedStrikeId, "dateline");
    assert.equal(marker.isPopupOpen(), true);
  }
  assert.equal(marker.moves, 2);
});

test("only fresh live strikes in view flash, within a bounded and self-clearing set", () => {
  const app = loadApp();
  const flashes = new Set();
  app.state.flashLayer = { addLayer(flash) { flashes.add(flash); }, removeLayer(flash) { flashes.delete(flash); }, clearLayers() { flashes.clear(); } };
  Object.assign(app.bounds, { west: -10, east: 10, south: -10, north: 10 });
  app.ingestStrikes([strike("fresh", app.now()), strike("stale", app.now() - 91000), strike("offscreen", app.now(), 40)], true, false);
  assert.deepEqual([...flashes].map((flash) => flash.latlng), [{ lat: 0, lng: 0 }]);
  assert.equal([...flashes][0].options.pane, "strikeFlash");
  assert.equal([...flashes][0].options.interactive, false);
  app.ingestStrikes([strike("backfill", app.now())], false, false);
  assert.equal(flashes.size, 1);
  app.ingestStrikes(Array.from({ length: 100 }, (_, i) => strike(`storm:${i}`, app.now())), true, false);
  assert.equal(flashes.size, 48);
  assert.equal(app.state.activeFlashes, 48);
  app.advance(2600);
  assert.equal(flashes.size, 0);
  assert.equal(app.state.activeFlashes, 0);
});

test("strike ages follow the palette and fall back to the fixed ramp when colours are too close", () => {
  const app = loadApp();
  const theme = { mode: "dark", bg: "#101418", text: "#e0e0e0", muted: "#909090", yellow: "#f0d050", violet: "#4080ff", magenta: "#c060e0" };
  const age = app.strikeAgePalette(theme);
  assert.equal(age.now, "#f0d050");
  assert.equal(age.recent, "#4080ff");
  assert.notEqual(age.old, age.recent);
  assert.deepEqual({ ...app.strikeAgePalette({ ...theme, violet: "#f0d058" }) }, { now: "#ffe600", recent: "#ff8a00", old: "#d6336c", stroke: "#1a1022" });
});

test("the final burst updates statistics at its deadline without another map render", () => {
  const app = loadApp();
  app.ingestStrikes([strike("initial", app.now())], false, false);
  app.advance(2000);
  const before = app.els.hotspotList.writes;
  app.ingestStrikes(Array.from({ length: 50 }, (_, i) => strike(`burst:${i}`, app.now())), false, false);
  app.advance(500);
  assert.equal(app.els.hotspotList.writes, before);
  const mapWrites = app.els.visibleCount.writes;
  app.advance(2500);
  assert.ok(app.els.hotspotList.writes > before);
  assert.match(app.els.hotspotList.innerHTML, /51 flashes/);
  assert.equal(app.els.globalRate.textContent, "10");
  assert.equal(app.els.visibleCount.writes, mapWrites);
  assert.equal(app.state.statsTimer, null);
});

test("latest strike DOM updates are batched and historical arrivals cannot replace it", () => {
  const app = loadApp();
  for (let i = 0; i < 100; i++) app.ingestStrikes([strike(i, app.now() + i)], false, false);
  assert.equal(app.els.latestLocation.writes, 0);
  app.advance(500);
  assert.equal(app.els.latestLocation.writes, 1);
  app.ingestStrikes([strike("old", app.now() - 10000)], false, false);
  app.advance(500);
  assert.equal(app.els.latestLocation.writes, 1);
  assert.equal(app.state.lastStrike.id, "99");
});

test("hidden pages cancel visual timers and refresh data once shown", () => {
  const app = loadApp();
  app.ingestStrikes([strike("one", app.now())], false, false);
  app.document.hidden = true;
  app.handleVisibilityChange();
  app.ingestStrikes([strike("two", app.now())], false, false);
  app.advance(6000);
  assert.equal(app.els.hotspotList.writes, 0);
  assert.equal(app.els.latestLocation.writes, 0);
  assert.equal(app.state.statsTimer, null);
  app.document.hidden = false;
  app.handleVisibilityChange();
  app.advance(500);
  assert.match(app.els.hotspotList.innerHTML, /2 flashes/);
  assert.equal(app.els.latestLocation.writes, 1);
});

test("window changes refresh statistics immediately and binary rate counts honor boundaries", () => {
  const app = loadApp();
  const ages = [0, 0, 0, 4, 5, 5, 6, 10, 10.01, 30, 59, 61];
  app.ingestStrikes(ages.map((age, i) => strike(i, app.now() - age * 60000)), false, false);
  app.advance(0);
  assert.equal(app.els.globalRate.textContent, "1");
  assert.equal(app.els.rateTrend.textContent, "↑ 200% in 5 min");
  assert.match(app.els.hotspotList.innerHTML, /11 flashes/, "the last hour, as its title says");
  app.selectWindow("60");
  app.advance(0);
  assert.match(app.els.hotspotList.innerHTML, /11 flashes/);
  assert.equal(app.els.globalRate.textContent, "1");
});

test("distances are reused and invalidated only when the location coordinates change", () => {
  const app = loadApp();
  const row = strike("one", app.now());
  app.state.userLocation = { lat: 0, lon: 0 };
  assert.equal(app.strikeDistance(row), 0);
  const cache = app.state.distanceCache;
  // This cached sentinel proves subsequent calls do not redo the calculation.
  cache.set(row, 123);
  assert.equal(app.strikeDistance(row), 123);
  app.state.userLocation = { lat: 0, lon: 0, accuracy: 10 };
  assert.equal(app.strikeDistance(row), 123);
  app.state.radiusMiles = 50;
  assert.equal(app.strikeDistance(row), 123);
  app.state.userLocation.lon = 1;
  assert.ok(Math.abs(app.strikeDistance(row) - 69.09) < 0.1);
  assert.notEqual(app.state.distanceCache, cache);
  const movedCache = app.state.distanceCache;
  movedCache.set(row, 456);
  app.state.userLocation.lat = 1;
  assert.notEqual(app.strikeDistance(row), 456);
  assert.notEqual(app.state.distanceCache, movedCache);
  app.state.userLocation = null;
  assert.equal(app.strikeDistance(row), Infinity);
});

test("location failures explain the actionable Omarchy cause", () => {
  const app = loadApp();
  assert.equal(app.locationErrorMessage({ code: 1 }),
    "Location permission was declined. Check your system privacy settings.");
  assert.equal(app.locationErrorMessage({ code: 2 }),
    "The system location service is unavailable. On Omarchy, install or check GeoClue.");
  assert.equal(app.locationErrorMessage({ code: 3 }),
    "Location lookup timed out. Check your connection and try again.");
  assert.equal(app.locationErrorMessage({}),
    "Your position could not be determined. Try again in a moment.");
});

test("settings failures do not interrupt location or interface updates", () => {
  const app = loadApp({ storage: {
    getItem() { throw new Error("Storage disabled"); },
    setItem() { throw new Error("Quota exceeded"); },
  } });
  app.state.userLocation = { lat: 51.5, lon: -0.12, accuracy: 1000 };
  assert.equal(app.saveSettings(), false);
  assert.deepEqual(app.state.userLocation, { lat: 51.5, lon: -0.12, accuracy: 1000 });
});

test("bar health validation rejects unrelated servers, bad JSON and paths, and knows an old version that still watches", () => {
  const qml = readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8");
  const code = qml.match(/  function healthMatches\(output\) \{[\s\S]*?\n  \}/)[0];
  const canonicalSourceDir = "/tmp/Stormtrace with spaces";
  const appVersion = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8")).version;
  const context = vm.createContext({ canonicalSourceDir, appVersion });
  vm.runInContext(code, context);
  const valid = { ok: true, app: "stormtrace", root: canonicalSourceDir, version: appVersion };
  assert.equal(context.healthMatches(JSON.stringify(valid)), true);
  assert.equal(context.healthMatches(JSON.stringify({ ...valid, root: `${canonicalSourceDir}/` })), true);
  assert.equal(context.healthMatches(JSON.stringify({ ...valid, version: "0.0.1" })), true, "updated while it was watching");
  vm.runInContext(qml.match(/  function watchFrom\(output\) \{[\s\S]*?\n  \}/)[0], context);
  const mode = (watch) => context.watchFrom(JSON.stringify({ watch }));
  assert.deepEqual([mode({ supported: true, mode: "window" }), mode({ supported: true, mode: "background" }), mode({ supported: false, mode: "window" }), mode({ supported: true, mode: "x" }), mode(null)], ["window", "background", "running", "off", "off"]);
  for (const change of [{ ok: false }, { ok: "true" }, { app: "other" }, { version: undefined }, { version: "" }, { root: "/tmp/other" }]) {
    assert.equal(context.healthMatches(JSON.stringify({ ...valid, ...change })), false);
  }
  for (const text of ["invalid", "null", "{}", "[]"]) assert.equal(context.healthMatches(text), false);
  context.canonicalSourceDir = "";
  assert.equal(context.healthMatches(JSON.stringify(valid)), false);
});

test("location waits for Warrington after a coarse London fix and releases the watch", async () => {
  const app = loadApp();
  let success;
  const cleared = [];
  const pending = app.locate({
    watchPosition(callback, error, options) {
      success = callback;
      assert.equal(options.enableHighAccuracy, false);
      assert.equal(options.maximumAge, 0);
      return 7;
    },
    clearWatch(id) { cleared.push(id); },
  });
  success({ coords: { latitude: 51.5074, longitude: -0.1278, accuracy: 100000 } });
  assert.deepEqual(cleared, []);
  const warrington = { coords: { latitude: 53.3900, longitude: -2.5970, accuracy: 100 } };
  success(warrington);
  assert.equal(await pending, warrington);
  assert.deepEqual(cleared, [7]);
  assert.equal(app.timers.size, 0);
});

test("coarse location times out without replacing the saved position", async () => {
  const app = loadApp();
  const previous = { lat: 53.39, lon: -2.597, accuracy: 100 };
  app.state.userLocation = previous;
  const cleared = [];
  app.navigator.geolocation = {
    watchPosition(success) {
      queueMicrotask(() => success({ coords: { latitude: 51.5, longitude: -0.12, accuracy: 100000 } }));
      return 8;
    },
    clearWatch(id) { cleared.push(id); },
  };
  const pending = app.requestLocation();
  await Promise.resolve();
  app.advance(30000);
  assert.equal(await pending, false);
  assert.equal(app.state.userLocation, previous);
  assert.match(app.elements.get("#locationFeedback").textContent, /approximate location/);
  assert.equal(app.elements.get("#enableLocationButton").disabled, false);
  assert.deepEqual(cleared, [8]);
});

test("coarse saved locations survive reload and malformed coordinates are rejected", () => {
  const app = loadApp({ storage: {
    getItem: () => JSON.stringify({ userLocation: { lat: 51.5, lon: -0.12, accuracy: 100000 } }),
    setItem() {},
  } });
  assert.equal(app.state.userLocation.accuracy, 100000);
  for (const coords of [null, {}, { latitude: 91, longitude: 0, accuracy: 1 },
    { latitude: 53, longitude: -2, accuracy: -1 }, { latitude: 53, longitude: NaN, accuracy: 1 }]) {
    assert.ok(!app.validLocation(coords));
  }
});

test("location permission errors clean up the watch and timer", async () => {
  const app = loadApp();
  const cleared = [];
  let fail;
  const pending = app.locate({
    watchPosition(success, error) { fail = error; return 9; },
    clearWatch(id) { cleared.push(id); },
  });
  fail({ code: 1 });
  await assert.rejects(pending, (error) => error.code === 1);
  assert.deepEqual(cleared, [9]);
  assert.equal(app.timers.size, 0);
});


test("Ethernet estimate requires review and persists its real uncertainty", async () => {
  let saved;
  const app = loadApp({ storage: { getItem: () => null, setItem(key, value) { saved = JSON.parse(value); } } });
  app.navigator.geolocation = {
    watchPosition(success) {
      queueMicrotask(() => success({ coords: { latitude: 53.39, longitude: -2.597, accuracy: 30000 } }));
      return 10;
    }, clearWatch() {},
  };
  const pending = app.requestLocation();
  assert.equal(app.requestLocation(), pending);
  await Promise.resolve();
  app.advance(30000);
  assert.equal(await pending, false);
  assert.equal(app.state.userLocation, null);
  assert.equal(app.elements.get("#approximateLocationButton").hidden, false);
  app.useApproximateLocation();
  assert.equal(app.state.userLocation.accuracy, 30000);
  assert.equal(saved.userLocation.accuracy, 30000);
  assert.equal(app.elements.get("#approximateLocationButton").hidden, true);
  assert.match(app.elements.get("#locationFeedback").textContent, /uncertainty/);
});

test("manual coordinates work without geolocation and cannot be overwritten by a pending fix", async () => {
  const app = loadApp();
  let success;
  app.navigator.geolocation = { watchPosition(callback) { success = callback; return 11; }, clearWatch() {} };
  const pending = app.requestLocation();
  app.els.manualLatitude.value = "53.39";
  app.els.manualLongitude.value = "-2.597";
  assert.equal(app.setManualLocation({ preventDefault() {} }), true);
  success({ coords: { latitude: 51.5, longitude: -0.12, accuracy: 100 } });
  assert.equal(await pending, false);
  assert.equal(app.state.userLocation.lat, 53.39);
  assert.equal(app.state.userLocation.source, "manual");
  for (const value of ["", "91", "NaN"]) {
    app.els.manualLatitude.value = value;
    assert.equal(app.setManualLocation({ preventDefault() {} }), false);
    assert.equal(app.state.userLocation.lat, 53.39);
  }
  delete app.navigator.geolocation;
  app.els.manualLatitude.value = "0";
  app.els.manualLongitude.value = "0";
  assert.equal(app.setManualLocation({ preventDefault() {} }), true);
  assert.equal(app.state.userLocation.lat, 0);
});

test("transient provider errors allow improvement and the best broad estimate is retained", async () => {
  const app = loadApp();
  let success, fail;
  const cleared = [];
  const pending = app.locate({
    watchPosition(callback, error) { success = callback; fail = error; return 12; },
    clearWatch(id) { cleared.push(id); },
  });
  fail({ code: 2 });
  success({ coords: { latitude: 53, longitude: -2, accuracy: 30000 } });
  success({ coords: { latitude: 51, longitude: 0, accuracy: 100000 } });
  success({ coords: { latitude: NaN, longitude: 0, accuracy: 1 } });
  app.advance(30000);
  await assert.rejects(pending, error => error.code === "coarse" && error.position.coords.accuracy === 30000);
  assert.deepEqual(cleared, [12]);
  assert.equal(app.timers.size, 0);
});


test("map selection saves a wrapped manual point and supersedes pending automatic location", async () => {
  const app = loadApp();
  let success;
  app.navigator.geolocation = { watchPosition(callback) { success = callback; return 12; }, clearWatch() {} };
  const pending = app.requestLocation();
  app.toggleMapLocation();
  app.setMapLocation({ latlng: { lat: 53.39, lng: 357.403 } });
  assert.equal(app.state.userLocation.lat, 53.39);
  assert.ok(Math.abs(app.state.userLocation.lon + 2.597) < 1e-9);
  assert.equal(app.state.userLocation.source, "manual");
  assert.equal(app.elements.get("#setHere").textContent, "Pick on map");
  success({ coords: { latitude: 51.5, longitude: 0, accuracy: 100 } });
  assert.equal(await pending, false);
  assert.equal(app.state.userLocation.lat, 53.39);
  app.toggleMapLocation();
  app.toggleMapLocation();
  app.setMapLocation({ latlng: { lat: 0, lng: 0 } });
  assert.equal(app.state.userLocation.lat, 53.39);
});

test('lightning visibility only changes its map layer and legends while retaining feed and archive state', () => {
  const app=loadApp();const layers=new Set([app.state.strikeLayer]);
  app.state.map.addLayer=layer=>layers.add(layer);app.state.map.removeLayer=layer=>layers.delete(layer);
  app.ingestStrikes([strike('visible',app.now())],false,false);
  app.setLightningVisible(false);
  assert.equal(layers.has(app.state.strikeLayer),false);
  assert.equal(app.document.querySelector('.map-overlay.legend').hidden,true);
  assert.equal(app.document.querySelector('.latest-strip').hidden,true);
  assert.equal(app.state.monitoringPaused,false);assert.equal(app.state.strikes.size,1);
  app.setLightningVisible(true);assert.equal(layers.has(app.state.strikeLayer),true);
  assert.equal(app.document.querySelector('.map-overlay.legend').hidden,false);
});

test("quick zoom presses during a zoom animation are queued instead of dropped, on whole levels within limits", () => {
  const app = loadApp();
  const handlers = {}, requests = [];
  // Leaflet ignores setZoom while animating; this fake starts an animation on each request.
  const map = { zoom: 2.3, on(name, fn) { handlers[name] = fn; }, getZoom() { return this.zoom; }, getMinZoom: () => 2.3, getMaxZoom: () => 18,
    setZoom(target) { requests.push(target); this.zoom = target; handlers.zoomstart(); } };
  app.state.map = map;
  app.trackZoomAnimation(map);
  app.stepZoom(1); app.stepZoom(1); app.stepZoom(1);
  assert.deepEqual(requests, [3], "first press starts at the next whole level");
  handlers.zoomend();
  assert.deepEqual(requests, [3, 5], "presses made while animating are applied together");
  handlers.zoomend();
  app.stepZoom(-1); app.stepZoom(-1); handlers.zoomend(); handlers.zoomend();
  assert.deepEqual(requests, [3, 5, 4, 3]);
  app.stepZoom(-1); app.stepZoom(-1); handlers.zoomend(); handlers.zoomend();
  assert.equal(map.zoom, 2.3, "zooming out stops at the fitted minimum");
});
