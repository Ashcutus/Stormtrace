import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import C from "../core/index.js";
import "../client/watch.js";
import { decodePng } from "../platform/png.js";
import { createNotifier, plainText } from "../platform/notify.js";
import { sanitizeGlance } from "../platform/bar-status.js";
import { Watcher, createLightningProviders, readWatchSettings } from "../platform/watcher.js";
import { createStormtraceServer } from "../server.js";

const MINUTE = 60000, start = Date.UTC(2026, 11, 28, 12, 2), home = { lat: 40, lon: -74 };
const root = fileURLToPath(new URL("..", import.meta.url));
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

/** A watcher on a clock of its own, with satellites that answer what the test puts in `next`. */
function rig({ hazards = {}, notify = () => true, rain = null, askClock = null, log = () => {} } = {}) {
  let now = start, slept = 0, timerId = 0; const timers = new Map(), shown = [];
  const setTimer = (callback, delay) => { timers.set(timerId += 1, { callback, at: now + delay }); return timerId; }, clearTimer = (id) => timers.delete(id);
  const provider = (id) => ({ id, satellite: C.LIGHTNING_SATELLITES.find((item) => item.id === id), interval: 20000, now: () => now, next: [], polls: 0, restarts: 0, restart() { this.restarts += 1; }, async poll() { this.polls += 1; if (this.fail) throw new Error("offline"); return { since: null, complete: false, sourceDataTimestamp: this.stoppedAt ?? now, ...(this.next.shift() || { records: [] }), health: {} }; } });
  const providers = [provider("goes19"), provider("goes18"), provider("meteosat")]; let sets = 0;
  const sources = { warnings: async (id) => ({ records: hazards[id] || (id === "metoffice-warnings-esri" && hazards.warnings) || [] }), floods: async () => ({ records: [] }), floodArea: async () => [], quakes: async () => { if (hazards.failQuakes) throw new Error("offline"); return { records: hazards.quakes || [] }; } };
  const watcher = new Watcher({ rain, askClock, log, providers: () => { sets += 1; if (hazards.failSatellites) throw new Error("reader"); return providers; }, sources, notify: async (message) => { shown.push(message); return notify(message); }, now: () => now, awake: () => now - slept, setTimer, clearTimer });
  // The time of day moves, by sleep or by hand; timers and the clock that nobody can set do not.
  function setClock(ms) { now += ms; slept += ms; for (const timer of timers.values()) timer.at += ms; }
  return {
    watcher, providers, shown, timers, now: () => now, sets: () => sets, setClock,
    advance: async function advance(ms, { asleep = false } = {}) {
      if (asleep) { setClock(ms); return settle(); }
      const target = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]); now = Math.max(now, due[1].at); due[1].callback(); await settle();
      }
      now = target; await settle();
    },
  };
}
const settings = (extra = {}) => ({ place: home, radiusMiles: 20, notifications: true, keepWatching: true, hazardAlerts: {}, ...extra });
const flash = (time, lat = 40.05, lon = -74.05, file = time) => ({ id: `goes19:${time}:${lat}`, satellite: "goes19", time, lat, lon, flashes: 1, provenance: { observedAt: file, transformations: [] } });

test("the service watches only when the window lets go or stops answering, and only when asked to", async () => {
  const { watcher, providers, advance } = rig();
  assert.equal(watcher.hold(settings()).mode, "window"); await settle(); assert.equal(providers[0].polls, 0);
  assert.equal(watcher.release(settings()).mode, "background"); await settle();
  assert.equal(providers[0].polls, 1); assert.equal(providers[2].polls, 0, "only the satellite that sees the place");
  assert.equal(watcher.hold(settings()).mode, "window"); const polls = providers[0].polls;
  await advance(2 * MINUTE); assert.equal(providers[0].polls, polls, "stopped while the window is there");
  await advance(2 * MINUTE); assert.equal(watcher.mode, "background", "the window stopped answering");
  assert.equal(watcher.release(settings()).mode, "background", "letting go twice changes nothing");
  watcher.stop(); assert.equal(watcher.mode, "off");
  assert.equal(rig().watcher.release(settings({ keepWatching: false })).mode, "off");
  assert.equal(rig().watcher.release(settings({ place: null })).mode, "off");
  const quiet = rig(); quiet.watcher.hold(settings({ keepWatching: false })); await quiet.advance(5 * MINUTE);
  assert.equal(quiet.watcher.mode, "off"); assert.equal(quiet.watcher.settings, null, "place and settings are forgotten"); assert.equal(quiet.timers.size, 0);
});

test("a computer that slept gives its window time to answer", async () => {
  const { watcher, advance } = rig();
  watcher.hold(settings()); await advance(60 * MINUTE, { asleep: true }); assert.equal(watcher.mode, "window");
  await advance(4 * MINUTE); assert.equal(watcher.mode, "background");
});

test("nearby lightning is announced once, across the window and the service, with a pause between alerts", async () => {
  const { watcher, providers, shown, advance, now } = rig(), known = flash(start - MINUTE);
  const alerted = { place: [home.lat, home.lon, 20].join(), files: [`goes19:${known.time}`] };
  providers[0].next.push({ records: [known], since: start - 17 * MINUTE });
  watcher.release(settings({ alerted, lastAlertAt: start - 10 * MINUTE })); await settle();
  assert.equal(shown.length, 0, "the window already said so");
  providers[0].next.push({ records: [flash(start, 40.05, -74.05), flash(start, 42, -74)] }); await advance(20000);
  assert.equal(shown.length, 1); assert.equal(shown[0].kind, "lightning"); assert.match(shown[0].body, /^About \d+ miles? away · to the north-west · detected (just now|\d+ min ago)$/);
  providers[0].next.push({ records: [flash(now())] }); await advance(20000); assert.equal(shown.length, 1, "within two minutes of the last");
  assert.deepEqual(watcher.alert(), { kind: "lightning", title: "Lightning within 20 miles" });
  const reply = watcher.hold(settings()); assert.equal(reply.alerted.files.length, 3); assert.equal(reply.lastAlertAt, start + 20000);
  assert.equal(watcher.alert(), null, "the window speaks for itself again");
});

test("old lightning, quiet settings and paused lightning announce nothing", async () => {
  const old = rig(); old.providers[0].next.push({ records: [flash(start - 6 * MINUTE)] }); old.watcher.release(settings()); await settle(); assert.equal(old.shown.length, 0);
  const off = rig(); off.providers[0].next.push({ records: [flash(start - 1000)] }); off.watcher.release(settings({ notifications: false })); await settle();
  assert.equal(off.shown.length, 0); assert.equal(off.watcher.alert().kind, "lightning", "the bar still shows it");
  const paused = rig(); paused.watcher.release(settings({ lightning: false })); await paused.advance(MINUTE); assert.equal(paused.providers[0].polls, 0); assert.equal(paused.watcher.glance()[0].title, "Lightning is paused");
});

test("official warnings are announced once and stay new for the window when notifications are off", async () => {
  const warning = { id: "w", observedAt: start, validFrom: start, validTo: start + 5 * 3600000, geometry: { type: "Polygon", coordinates: [[[-5, 50], [-3, 50], [-3, 51], [-5, 51], [-5, 50]]] }, domainPayload: { badge: "RED", title: "WIND" } };
  const plymouth = { lat: 50.4, lon: -4.1 };
  const on = rig({ hazards: { warnings: [warning] } }); on.watcher.release(settings({ place: plymouth, hazardAlerts: { warnings: true } })); await settle();
  assert.equal(on.shown.length, 1); assert.match(on.shown[0].title, /^Red weather warning/);
  const reply = on.watcher.hold(settings({ place: plymouth, hazardAlerts: { warnings: true } })); assert.equal(reply.notified.length, 1);
  on.watcher.release(settings({ place: plymouth, hazardAlerts: { warnings: true }, notified: reply.notified })); await settle(); assert.equal(on.shown.length, 1);
  const off = rig({ hazards: { warnings: [warning] } }); off.watcher.release(settings({ place: plymouth, notifications: false, hazardAlerts: { warnings: true } })); await settle();
  assert.equal(off.shown.length, 0); assert.deepEqual(off.watcher.hold(settings()).notified, []);
  // Where no source covers the place, nothing is asked and nothing is called clear.
  const abroad = rig({ hazards: { warnings: [warning] } }); abroad.watcher.release(settings({ place: { lat: -10, lon: -50 }, hazardAlerts: { warnings: true, floods: true } })); await settle();
  assert.deepEqual(abroad.watcher.hazards.state.status, { warning: { uncovered: true }, flood: { uncovered: true } }); assert.equal(abroad.shown.length, 0);
  assert.ok(!abroad.watcher.glance().some((line) => line.id === "clear"));
});

test("the window gets what was seen while it was closed until it says it has it", async () => {
  const { watcher, providers, advance, now } = rig();
  providers[0].next.push({ records: [flash(start - 20 * MINUTE), flash(start - 3 * MINUTE), flash(start - 3 * MINUTE + 1000)], since: start - 17 * MINUTE });
  watcher.release(settings()); await settle();
  await advance(10 * MINUTE); providers[0].next.push({ records: [flash(now())] }); await advance(20000);
  const { lightning } = watcher.hold(settings()), cells = C.unpackCells(lightning.cells);
  assert.deepEqual(cells.map((cell) => cell.flashes).sort(), [1, 2], "the part before the last quarter of an hour is the window's own");
  assert.equal(watcher.hold(settings()).lightning.id, lightning.id, "offered again");
  // Closed again before the archive had it: it is carried along instead of lost.
  watcher.release(settings()); await settle(); const again = watcher.hold(settings()).lightning;
  assert.notEqual(again.id, lightning.id); assert.equal(again.cells.length, 2);
  assert.equal(watcher.hold({ ...settings(), received: again.id }).lightning, undefined); assert.equal(watcher.batch, null);
});

test("a long absence is kept as hours, without mixing in the minutes the window may hold itself", () => {
  const from = Date.UTC(2026, 11, 28, 12), keeper = new C.LightningKeeper({ from, shared: from + 5 * MINUTE });
  keeper.add({ records: [0, 5, 10, 15, 70].map((minutes) => flash(from + minutes * MINUTE + 1000)) }, "goes19");
  keeper.tidy(from + 180 * MINUTE);
  const cells = [...keeper.cells.values()], recent = cells.filter(C.isRecentCell), hours = cells.filter((cell) => !C.isRecentCell(cell));
  assert.equal(recent.length, 2); assert.deepEqual(hours.map((cell) => cell.flashes).sort(), [1, 2]);
  // More of the same hour later on adds to it.
  keeper.add({ records: [flash(from + 20 * MINUTE)] }, "goes19"); keeper.tidy(from + 180 * MINUTE);
  assert.equal([...keeper.cells.values()].reduce((sum, cell) => sum + cell.flashes, 0), 6);
  keeper.tidy(from + 40 * 3600000); assert.equal(keeper.cells.size, 0, "a day at most");
  // Whole files read again replace the count, and Meteosat's pictures are never added up.
  const again = new C.LightningKeeper({ from }); again.add({ records: [flash(from + 1000)] }, "goes19"); again.add({ records: [flash(from + 1000), flash(from + 2000)], since: from }, "goes19");
  assert.equal([...again.cells.values()][0].flashes, 2);
  const picture = { ...flash(from), id: `cell:meteosat:${from}:200:-371`, satellite: "meteosat", latest: from + 5 * MINUTE, flashes: 7 };
  again.add({ records: [picture], complete: true }, "meteosat"); again.add({ records: [picture], complete: true }, "meteosat"); assert.equal(again.cells.get(picture.id).flashes, 7);
});

test("handed-over lightning joins the archive without counting anything twice", () => {
  const from = Date.UTC(2026, 11, 28, 12), cell = (id, flashes, extra = {}) => ({ id, satellite: "goes19", time: from, latest: from + 1000, lat: 40, lon: -74, flashes, ...extra });
  const saved = [cell("cell:goes19:1:1:1", 5, { region: "kept" }), cell("cell:goes19:1:1:2", 9), cell("hour:goes19:1:1:1", 4)];
  const { records, changed } = globalThis.StormtraceWatch.joinWatched(saved, [cell("cell:goes19:1:1:1", 8), cell("cell:goes19:1:1:2", 3), cell("hour:goes19:1:1:1", 2), cell("cell:goes19:1:1:3", 1)], () => ({ provider: "goes-glm" }));
  const count = Object.fromEntries(records.map((record) => [record.id, record.flashes]));
  assert.deepEqual(count, { "cell:goes19:1:1:1": 8, "cell:goes19:1:1:2": 9, "hour:goes19:1:1:1": 6, "cell:goes19:1:1:3": 1 });
  assert.equal(changed.length, 3); assert.equal(records.find((record) => record.id === "cell:goes19:1:1:1").region, "kept"); assert.equal(records.find((record) => record.id === "cell:goes19:1:1:3").provenance.provider, "goes-glm");
  assert.deepEqual(C.unpackCells([["cell:goes19:177000000000:1:1", "goes18", 1, 1, 1, 1, 1], ["x", "goes19", 1, 1, 1, 1, 1], null, ["cell:goes19:177000000000:1:1", "goes19", 1, 1, 95, 1, 1]]), []);
});

test("the window and the service speak in turn, and a failed service is asked again", async () => {
  const sent = [], replies = [], timers = []; let fail = false; const stored = {};
  const turns = globalThis.StormtraceWatch.create({
    describe: () => ({ place: home }), onReply: (reply) => replies.push(reply), storage: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } },
    setTimer: (callback) => timers.push(callback), clearTimer() {},
    fetch: async (url, options) => { if (fail) throw new Error("offline"); assert.equal(url, "/api/watch"); sent.push(JSON.parse(options.body)); return { ok: true, json: async () => ({ supported: true, mode: "window", lightning: { id: "a", cells: [["cell:goes19:177000000000:1:1", "goes19", 1, 1, 1, 1, 1]] } }) }; },
  });
  await turns.start(); assert.equal(turns.supported, true); assert.equal(replies[0].lightning.cells.length, 1); assert.equal(sent[0].received, null);
  turns.received("a"); assert.equal(stored["stormtrace:watch-batch"], "a"); await timers.pop()(); assert.equal(replies[1].lightning, null, "not taken twice"); assert.equal(sent[1].received, "a");
  fail = true; await timers.pop()(); assert.equal(timers.length, 1, "asked again later"); fail = false;
  const last = timers.pop()(); await turns.release(); await last; assert.deepEqual(sent.map((body) => body.action), ["hold", "hold", "hold", "release"]); assert.equal(timers.length, 0, "no more after letting go");
});

test("settings from the window are bounded", () => {
  assert.deepEqual(readWatchSettings({ place: { lat: 100, lon: 0 }, radiusMiles: 5000, notifications: "yes", hazardAlerts: { warnings: true, quakeMagnitude: 9 } }),
    { place: null, radiusMiles: 20, notifications: false, keepWatching: false, lightning: true, hazardAlerts: { warnings: true, floods: false, quakes: false, storms: false, quakeMagnitude: 5, quakeRadiusMiles: 300 }, rainOutlook: false });
  assert.deepEqual(readWatchSettings({ place: { lat: 1, lon: 2, accuracy: 5 } }).place, { lat: 1, lon: 2 }); assert.equal(readWatchSettings(null).place, null);
});

test("the card says what is nearby, what is not, and what could not be checked", () => {
  const now = start, line = (extra) => C.glanceLines({ place: home, radiusMiles: 20, now, lightning: { covered: true, state: "watching", since: now - 60 * MINUTE, closest: null }, ...extra });
  assert.equal(line({ place: null })[0].id, "place"); assert.equal(line({})[0].title, "No lightning nearby");
  const near = line({ lightning: { covered: true, state: "watching", closest: { miles: 12.4, at: now - 4 * MINUTE, direction: "south-west" } } })[0];
  assert.deepEqual(near, { id: "lightning", title: "Lightning 12 miles away, south-west", detail: "Closest in the past hour, 4 min ago", urgent: true });
  assert.equal(line({ lightning: { covered: true, state: "watching", closest: { miles: 60, at: now, direction: "east" } } })[0].urgent, false);
  assert.match(line({ lightning: { covered: false } })[0].title, /No lightning coverage/); assert.match(line({ lightning: { covered: true, state: "offline" } })[0].title, /unavailable/);
  const hazards = line({ hazards: [{ kind: "warning", title: "Red weather warning at your location", body: "Met Office" }], hazardStatus: { warning: { checkedAt: now }, flood: { checkedAt: now - 3 * MINUTE }, earthquake: { error: true } } });
  assert.deepEqual(hazards.map((item) => item.title), ["Red weather warning at your location", "No lightning nearby", "No other hazard alerts for you", "Could not check earthquakes"]);
  const status = (hazardStatus) => line({ hazardStatus }).slice(1).map((item) => [item.id, item.title, item.detail]);
  assert.deepEqual(status({ earthquake: { checkedAt: now }, warning: { checkedAt: now, sources: ["metoffice-warnings-esri"] }, flood: { checkedAt: now, unchecked: 12 } }), [["clear", "No hazard alerts for you", "Checked amber and red weather warnings (Met Office) and earthquakes just now"], ["failed", "Still checking England flood warnings", "12 areas to go"]]);
  assert.deepEqual(status({ warning: { uncovered: true }, flood: { uncovered: true } }).map((item) => item.slice(0, 2)), [["failed", "No weather warnings or flood warnings from Stormtrace here"]]);
  assert.equal(C.lightningAlertText({ lat: home.lat, lon: home.lon, satellite: "goes19", time: now }, 0.4, { place: home, now }).body.split(" · ")[0], "Less than a mile away");
  assert.equal(C.lightningAlertText({ lat: home.lat + 0.2, lon: home.lon, satellite: "goes19", time: now }, 13.8, { place: home, now }).body.split(" · ")[0], "About 14 miles away");
  assert.equal(hazards[2].detail, "Checked England flood warnings 3 min ago"); sanitizeGlance({ lines: hazards, until: Date.now() + 1000 });
});

test("notifications open Stormtrace, replace the last of their kind, and carry no markup", async () => {
  const ran = []; let missing = false;
  const run = (command, args, _options, done) => { ran.push([command, ...args]); if (missing && command === "omarchy-notification-send") done(Object.assign(new Error("missing"), { code: "ENOENT" })); else done(null, "41\n"); };
  const notify = createNotifier({ root, run, log() {} });
  assert.equal(await notify({ kind: "flood", title: "Flood Warning at your location", body: "Environment Agency: <img src=x> Tamar & Tavy\u0007. Check GOV.UK." }), true);
  assert.equal(ran[0].at(-2), "--exec"); assert.match(ran[0].at(-1), /start-app\.sh$/); assert.ok(ran[0].includes("Environment Agency: img src=x Tamar and Tavy . Check GOV.UK.")); assert.ok(!ran[0].includes("-r"));
  await notify({ kind: "flood", title: "Second", body: "" }); assert.equal(ran[1][ran[1].indexOf("-r") + 1], "41");
  missing = true; await notify({ kind: "warning", title: "--exec", body: "text" }); assert.deepEqual(ran.at(-1).slice(-3), ["--", "--exec", "text"]); assert.equal(ran.at(-1)[0], "notify-send");
  assert.equal(await createNotifier({ root, run: (_c, _a, _o, done) => done(new Error("no bus")), log() {} })({ kind: "x", title: "t", body: "" }), false); assert.equal(plainText("a".repeat(500), 10).length, 10);
});

/** A small PNG with the given filter on every row. */
function png(width, height, pixel, { filter = 0, colour = 6 } = {}) {
  const channels = { 2: 3, 6: 4 }[colour], stride = width * channels, plain = Buffer.alloc(stride * height), rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) plain.set(pixel(x, y).slice(0, channels), y * stride + x * channels);
  for (let y = 0; y < height; y += 1) { rows[y * (stride + 1)] = filter; for (let x = 0; x < stride; x += 1) {
    const at = y * stride + x, a = x >= channels ? plain[at - channels] : 0, b = y ? plain[at - stride] : 0, c = x >= channels && y ? plain[at - stride - channels] : 0, p = a + b - c;
    const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
    rows[y * (stride + 1) + 1 + x] = plain[at] - [0, a, b, (a + b) >> 1, paeth][filter];
  } }
  const chunk = (kind, body) => { const head = Buffer.alloc(8); head.writeUInt32BE(body.length); head.write(kind, 4, "latin1"); const check = Buffer.alloc(4); let crc = -1; for (const byte of Buffer.concat([head.subarray(4), body])) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1; } check.writeUInt32BE((crc ^ -1) >>> 0); return Buffer.concat([head, body, check]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = colour;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
test("pictures are read without a browser, whatever their filters, and broken ones are refused", () => {
  const pixel = (x, y) => [(x * 37) & 255, (y * 91) & 255, (x * y) & 255, x % 3 ? 255 : 90];
  for (const filter of [0, 1, 2, 3, 4]) for (const colour of [2, 6]) {
    const { width, height, data } = decodePng(png(13, 9, pixel, { filter, colour })); assert.deepEqual([width, height], [13, 9]);
    for (const [x, y] of [[0, 0], [12, 0], [5, 4], [12, 8]]) assert.deepEqual([...data.slice((y * 13 + x) * 4, (y * 13 + x) * 4 + 4)], colour === 6 ? pixel(x, y) : [...pixel(x, y).slice(0, 3), 255], `filter ${filter}`);
  }
  const good = png(4, 4, pixel); assert.throws(() => decodePng(good.subarray(0, 60))); assert.throws(() => decodePng(Buffer.from("<ServiceException/>".repeat(9)))); assert.throws(() => decodePng(png(4, 4, pixel), { maxPixels: 10 }), /unsupported/);
  const lied = Buffer.from(good); lied.writeUInt32BE(400, 20); assert.throws(() => decodePng(lied));
  // Damage anywhere, a missing end and a missing checksum: all three would otherwise pass for a whole picture.
  const bent = Buffer.from(good); bent[bent.length - 14] ^= 1; for (const file of [bent, good.subarray(0, -12), good.subarray(0, -16)]) assert.throws(() => decodePng(file), /PNG/);
});

test("the service reads the satellites' own files", async () => {
  const providers = createLightningProviders({ root }), file = readFileSync(new URL("./fixtures/glm/goes18-quiet.nc", import.meta.url));
  assert.deepEqual(providers.map((provider) => provider.id), ["goes19", "goes18", "meteosat"]);
  const read = providers[1].readFile(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), "x");
  assert.equal(C.normalizeGoesFile(read, "GLM-L2-LCFA/2026/360/20/OR_GLM-L2-LCFA_G18_s20263602000000_e20263602000200_c20263602000219.nc", "goes18", 5).length, 2);
  const picture = await providers[2].decodeImage(new Blob([png(2, 2, () => [255, 0, 0, 255])])); assert.equal(picture.width, 2);
});

const request = (port, path, { method = "GET", body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => { let data = ""; res.on("data", (chunk) => { data += chunk; }); res.on("end", () => resolve({ status: res.statusCode, data: data && JSON.parse(data) })); });
  req.on("error", reject); if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body)); req.end();
});
test("both servers answer the watch from their own window only, and the bar gets one summary from whoever watches", async (context) => {
  const { watcher } = rig(), server = createStormtraceServer({ watcher }); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); context.after(() => { watcher.stop(); return new Promise((resolve) => server.close(resolve)); });
  const port = server.address().port, headers = { "Content-Type": "application/json" }, post = (path, body, extra = {}) => request(port, path, { method: "POST", body, headers: { ...headers, ...extra } });
  assert.equal((await post("/api/watch", { action: "hold", ...settings() }, { Origin: "https://evil.example" })).status, 403); assert.equal((await request(port, "/api/watch", { method: "POST", body: "{}", headers: { "Content-Type": "text/plain" } })).status, 415);
  assert.equal((await post("/api/watch", { action: "other" })).status, 400); assert.equal((await post("/api/watch", "null")).status, 400); assert.equal((await post("/api/watch", "x".repeat(12_000_001))).status, 413);
  assert.deepEqual((await request(port, "/api/watch")).data, { supported: true, mode: "off" });
  const lines = [{ id: "lightning", title: "No lightning nearby", detail: "None", urgent: false }];
  assert.equal((await post("/api/bar-status", { alert: null, glance: { lines, until: Date.now() + MINUTE } })).status, 200); assert.equal((await post("/api/watch", { action: "hold", ...settings() })).data.mode, "window");
  let health = (await request(port, "/api/health")).data; assert.deepEqual(health.glance, lines); assert.deepEqual(health.watch, { supported: true, mode: "window" }); assert.ok(!JSON.stringify(health).includes("-74"), "the place is never shown");
  await post("/api/watch", { action: "release", ...settings() }); await settle(); health = (await request(port, "/api/health")).data; assert.equal(health.watch.mode, "background"); assert.equal(health.glance[0].id, "lightning");
  for (const glance of [{ lines: [{ id: "other", title: "x" }], until: Date.now() + 1000 }, { lines, until: 1 }, { lines: "x", until: Date.now() + 1000 }]) assert.equal((await post("/api/bar-status", { alert: null, glance })).status, 400);
  assert.equal(execFileSync("python3", ["-c", `
import json,threading,time,urllib.request,urllib.error,server
http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=http.serve_forever,daemon=True).start()
base='http://127.0.0.1:'+str(http.server_port);J={'Content-Type':'application/json'}
def post(path,body,headers=J):
 try:
  with urllib.request.urlopen(urllib.request.Request(base+path,data=json.dumps(body).encode(),headers=headers,method='POST')) as r:return r.status,json.loads(r.read())
 except urllib.error.HTTPError as e:return e.code,None
assert post('/api/watch',{'action':'hold'},{**J,'Origin':'https://evil.example'})[0]==403
assert post('/api/watch',{'action':'hold'})==(200,{'supported':False,'mode':'window'})
assert post('/api/watch',{'action':'inherit','state':{}})==(200,{'supported':False,'mode':'window'})
assert post('/api/watch',{'action':'other'})[0]==400 and post('/api/watch',{'action':'hold'},{'Content-Type':'application/json-example'})[0]==415
lines=[{'id':'lightning','title':'No lightning nearby','detail':'None','urgent':False}];until=int(time.time()*1000)+60000
assert post('/api/bar-status',{'alert':None,'glance':{'lines':lines,'until':until}})[0]==200
health=json.loads(urllib.request.urlopen(base+'/api/health').read());assert health['glance']==lines and health['watch']=={'supported':False,'mode':'window'}
assert post('/api/bar-status',{'alert':None,'glance':{'lines':[{'id':'other','title':'x'}],'until':until}})[0]==400
assert post('/api/bar-status',{'alert':None})[0]==200 and json.loads(urllib.request.urlopen(base+'/api/health').read())['glance'] is None
print('ok')`], { cwd: root, encoding: "utf8" }).trim(), "ok");
});

test("both servers take a place for rain timing from their own page only, and refuse the same bodies", async (context) => {
  const asked = [], server = createStormtraceServer({ watcher: rig().watcher, rain: { check: async (place) => { asked.push(place); return { result: null, source: null, reason: "stale" }; } } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); context.after(() => new Promise((resolve) => server.close(resolve)));
  const place = { lat: 50.4, lon: -4.1 }, json = { "Content-Type": "application/json" }, cases = [
    [{ place }, json, 200], [{ place }, { ...json, Origin: "https://evil.example" }, 403], [{ place }, { "Content-Type": "text/plain" }, 415], [null, json, 400], [{}, json, 400], [{ place: null }, json, 400],
    [{ place: { lat: true, lon: false } }, json, 400], [{ place: { lat: "50", lon: "-4" } }, json, 400], [{ place: { lat: 91, lon: 0 } }, json, 400], [{ place, note: "x".repeat(1000) }, json, 413], [{ place, note: "é".repeat(530) }, json, 413]];
  for (const [body, headers, status] of cases) assert.equal((await request(server.address().port, "/api/rain", { method: "POST", body: JSON.stringify(body), headers })).status, status, JSON.stringify(body).slice(0, 60));
  assert.deepEqual(asked, [place]); assert.equal((await request(server.address().port, "/api/rain")).status, 405);
  assert.equal(execFileSync("python3", ["-c", `
import json,sys,threading,urllib.request,urllib.error,server
http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler);threading.Thread(target=http.serve_forever,daemon=True).start()
for body,headers,status in json.loads(sys.argv[1]):
 try:
  with urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:%d/api/rain'%http.server_port,data=json.dumps(body,ensure_ascii=False).encode(),headers=headers,method='POST')) as r:got=r.status;assert json.loads(r.read())['reason']=='unsupported'
 except urllib.error.HTTPError as e:got=e.code
 assert got==status,(body,got,status)
print('ok')`, JSON.stringify(cases)], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(), "ok");
});

const sum = (cells) => cells.reduce((total, cell) => total + (cell.flashes ?? cell[6]), 0);
test("closing and opening in quick succession neither doubles nor loses lightning", async () => {
  const { watcher, providers, advance, sets } = rig(), slow = []; const poll = providers[0].poll;
  providers[0].next.push({ records: [flash(start - MINUTE)], since: start - 17 * MINUTE });
  watcher.release(settings()); await settle();
  // The next answer is still on its way when the window opens and closes again.
  providers[0].poll = () => new Promise((resolve) => slow.push(resolve)); await advance(20000); watcher.hold(settings());
  providers[0].poll = poll; providers[0].next.push({ records: [flash(start - MINUTE)], since: start - 17 * MINUTE }); watcher.release(settings()); await settle(); assert.equal(sets(), 2, "each watch has readers of its own");
  slow[0]({ records: [flash(start + 1000)], since: null, complete: false, health: {} }); await settle();
  const once = watcher.hold(settings()).lightning; assert.equal(sum(once.cells), 1);
  // Reading again with a file missing takes nothing away, and what comes after is added to the right count.
  const keeper = new C.LightningKeeper({ from: 0 }), at = Date.UTC(2026, 11, 28, 12);
  keeper.add({ records: [1, 2, 3, 4].map((n) => flash(at + n)), since: at }, "goes19"); keeper.add({ records: [flash(at + 4)], since: at }, "goes19"); assert.equal(sum([...keeper.cells.values()]), 4);
  keeper.add({ records: [1, 2, 3].map((n) => flash(at + n)) }, "goes19"); assert.equal(sum([...keeper.cells.values()]), 4); keeper.add({ records: [flash(at + 5)] }, "goes19"); assert.equal(sum([...keeper.cells.values()]), 5);
});

test("a stopped reader asks for nothing more", async () => {
  const [goes] = createLightningProviders({ root, now: () => start, fetch: async (url, { signal }) => {
    asked += 1; signal.throwIfAborted();
    if (url.includes("list-type")) return { ok: true, headers: new Headers(), text: async () => `<ListBucketResult>${Array.from({ length: 30 }, (_, i) => `<Key>GLM-L2-LCFA/2026/362/12/OR_GLM-L2-LCFA_G19_s2026362120${Math.floor(i / 6)}${String(i % 6)}00_e20263621200200_c20263621200219.nc</Key>`).join("")}</ListBucketResult>` };
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  } }); let asked = 0;
  const poll = goes.poll().catch(() => "stopped"); await settle(); const before = asked; assert.ok(before > 1); goes.cancel(); assert.equal(await poll, "stopped"); assert.equal(asked, before);
});

test("what was announced is never forgotten by a lost answer, and what could not be shown is tried again", async () => {
  const warning = { id: "w", observedAt: start, validFrom: start, validTo: start + 12 * MINUTE, geometry: { type: "Polygon", coordinates: [[[-5, 50], [-3, 50], [-3, 51], [-5, 51], [-5, 50]]] }, domainPayload: { badge: "RED", title: "WIND" } };
  const place = { lat: 50.4, lon: -4.1 }, on = settings({ place, hazardAlerts: { warnings: true } });
  const { watcher, shown } = rig({ hazards: { warnings: [warning] } }); watcher.release(on); await settle(); assert.equal(shown.length, 1);
  watcher.hold(on); assert.equal(watcher.hold({ ...on, notified: [] }).notified.length, 1, "the first answer may never have arrived");
  let broken = true; const failing = rig({ hazards: { warnings: [warning] }, notify: () => !broken }); failing.watcher.release(on); await settle();
  assert.equal(failing.shown.length, 1); assert.deepEqual(failing.watcher.announced.notified, []); broken = false; await failing.advance(5 * MINUTE); assert.equal(failing.shown.length, 2); assert.equal(failing.watcher.announced.notified.length, 1);
  assert.equal(failing.watcher.alert().kind, "warning"); await failing.advance(8 * MINUTE); assert.equal(failing.watcher.alert(), null, "over, though the next check is still to come");
  const flashing = rig({ notify: () => false }); flashing.providers[0].next.push({ records: [flash(start)] }); flashing.watcher.release(settings()); await settle(); assert.equal(flashing.shown.length, 1); assert.equal(flashing.watcher.announced.lastAlertAt, 0);
});

test("a window that comes back late, a changed clock and a changed place do not leave the service with old facts", async () => {
  const { watcher, advance, setClock } = rig(); watcher.hold(settings()); setClock(-60 * MINUTE); await advance(4 * MINUTE); assert.equal(watcher.mode, "background", "the time of day was set back");
  const plymouth = { lat: 50.4, lon: -4.1 }; watcher.release(settings({ place: plymouth, hazardAlerts: { floods: true } })); await settle(); assert.deepEqual(watcher.settings.place, plymouth); assert.equal(watcher.hazards.state.status.flood.checkedAt > 0, true);
  watcher.release(settings({ keepWatching: false })); assert.equal(watcher.mode, "off"); assert.equal(watcher.settings, null);
});

test("quiet is only claimed for the time that was watched", async () => {
  const { watcher, advance, now } = rig(); watcher.release(settings()); await settle(); const line = () => watcher.glance().find((item) => item.id === "lightning").detail;
  assert.equal(line(), "None seen within 100 miles in the past 15 minutes"); await advance(50 * MINUTE); assert.equal(line(), "None seen within 100 miles in the past hour");
  const reply = watcher.hold(settings()); assert.deepEqual(reply.coverage.goes19[0], start - 15 * MINUTE);
  watcher.release(settings({ coverage: { goes19: [now() - 20 * MINUTE, now()], goes18: [now(), 5], junk: 1 }, closest: { miles: 30.2, at: now() - 5 * MINUTE, direction: "west" } })); await settle();
  assert.equal(watcher.glance()[0].title, "Lightning 30 miles away, west"); await advance(56 * MINUTE); assert.equal(line(), "None seen within 100 miles in the past hour");
  watcher.release(settings({ closest: { miles: 3, at: now(), direction: "<b>" } })); await settle(); assert.match(line(), /^None seen/);
});

test("the time that is called quiet starts again after a break, for each satellite", async () => {
  const at = start, coverage = new C.LightningCoverage({ goes19: [at - 60 * MINUTE, at], goes18: [at, at - 1], meteosat: "x", other: [1, 2] }, at);
  assert.deepEqual(coverage.toJSON(), { goes19: [at - 60 * MINUTE, at] }); assert.equal(coverage.since(["goes19"], at), at - 60 * MINUTE); assert.equal(coverage.since(["goes19", "goes18"], at), null);
  coverage.heard("goes19", at + 14 * MINUTE); assert.equal(coverage.since(["goes19"], at + 14 * MINUTE), at - 60 * MINUTE); assert.equal(coverage.since(["goes19"], at + 40 * MINUTE), null, "nothing heard for too long");
  coverage.heard("goes19", at + 40 * MINUTE); assert.equal(coverage.since(["goes19"], at + 40 * MINUTE), at + 25 * MINUTE); assert.equal(coverage.since([], at), null);
  const { watcher, advance } = rig(), line = () => watcher.glance().find((item) => item.id === "lightning"); watcher.release(settings()); await settle(); await advance(50 * MINUTE); assert.match(line().detail, /past hour$/);
  await advance(3 * 60 * MINUTE, { asleep: true }); assert.equal(line().title, "Checking for lightning"); await advance(MINUTE); assert.match(line().detail, /in the past 1[56] minutes$/);
});

test("a satellite that answers but sends nothing new is not called quiet", async () => {
  const { watcher, advance, providers } = rig(), line = () => watcher.glance().find((item) => item.id === "lightning"); watcher.release(settings()); await settle(); await advance(30 * MINUTE);
  assert.equal(line().title, "No lightning nearby"); const last = watcher.coverage.toJSON().goes19[1];
  providers[0].stoppedAt = last; await advance(4 * MINUTE); assert.equal(line().title, "No lightning nearby", "a short delay is normal");
  await advance(2 * MINUTE); assert.equal(line().title, "No new lightning data"); assert.equal(watcher.starting, false); const held = watcher.coverage.toJSON().goes19[1];
  await advance(60 * MINUTE); assert.equal(line().title, "No new lightning data"); assert.equal(watcher.coverage.toJSON().goes19[1], held, "answers alone are not watching");
  assert.equal(watcher.hold(settings()).coverage.goes19[1], held); watcher.release(settings({ closest: { miles: 12, at: start + 80 * MINUTE, direction: "west" } })); await settle();
  assert.equal(line().title, "Lightning 12 miles away, west"); assert.match(line().detail, /The satellite has sent nothing new since$/);
  providers[0].stoppedAt = null; await advance(70 * MINUTE); assert.equal(line().title, "No lightning nearby"); assert.match(line().detail, /in the past hour$/);
});

test("a fault in one part of the background watch does not end the rest or the next round", async () => {
  const log = []; const { watcher, advance, providers, shown } = rig({ log: (text) => log.push(text), rain: { check: async () => { throw new Error("rain"); } } }); watcher.release(settings({ hazardAlerts: { quakes: true, warnings: true }, rainOutlook: true })); await settle();
  const polls = () => providers[0].polls, before = polls(); watcher.look = () => { throw new Error("look"); }; watcher.keeper.tidy = () => { throw new Error("tidy"); }; watcher.hazards.refresh = () => { throw new Error("refresh"); };
  await advance(5 * MINUTE); assert.ok(polls() > before + 5); assert.equal(watcher.mode, "background"); assert.ok(watcher.timer, "the next round is planned");
  for (const text of ["archive: tidy", "warnings: refresh", "outlook: look"]) assert.ok(log.includes(`Background watch, ${text}`), text); assert.equal(new Set(log).size, log.length, "each is written down once");
  delete watcher.keeper.tidy; providers[0].next.push({ records: [flash(watcher.now() - 5000)] }); await advance(MINUTE); assert.equal(shown.filter((message) => message.kind === "lightning").length, 1);
  watcher.tick = () => { throw new Error("round"); }; await advance(2 * MINUTE); delete watcher.tick; const again = polls(); await advance(2 * MINUTE); assert.ok(polls() > again); assert.equal(watcher.mode, "background"); assert.ok(log.includes("Background watch, round: round"));
  // News that cannot be handled counts as not received, so the card does not call the sky quiet.
  watcher.receive = () => { throw new Error("news"); }; await advance(2 * MINUTE); assert.equal(watcher.glance().find((line) => line.id === "lightning").title, "Lightning is unavailable"); assert.ok(log.includes("Background watch, lightning: news"));
});

test("the card says that there are more alerts than it shows", () => {
  const hazard = (kind, title) => ({ kind, title, body: "Somewhere" }), card = (hazards) => C.glanceLines({ place: home, radiusMiles: 20, now: start, lightning: { covered: false }, hazards });
  assert.deepEqual(card([1, 2, 3].map((n) => hazard("warning", `W${n}`))).slice(0, 4).map((line) => line.title), ["W1", "W2", "W3", "No lightning coverage here"]);
  const five = card([1, 2, 3, 4, 5].map((n) => hazard("warning", `W${n}`))), one = card([1, 2, 3, 4].map((n) => hazard(n < 4 ? "warning" : "earthquake", `W${n}`)));
  assert.deepEqual([five[3].title, five[3].detail, five[3].urgent], ["2 more alerts for you", "W4, W5. Open Stormtrace to see them all.", true]); assert.deepEqual([one[3].title, one[3].urgent], ["1 more alert for you", false]);
  assert.match(card(Array.from({ length: 9 }, (_, n) => hazard("flood", `F${n}`)))[3].detail, /^F3, F4 and others\./); assert.doesNotThrow(() => sanitizeGlance({ until: start + 60000, lines: five }, start));
  const late = C.glanceLines({ place: home, radiusMiles: 20, now: start, lightning: { covered: true, state: "watching", since: start - 60 * MINUTE, closest: { miles: 12, at: start - 68 * MINUTE, direction: "west" } } });
  assert.equal(late[0].detail, "Closest in the past hour, about an hour ago");
});

test("the service goes by the real time when this computer's clock is wrong", async () => {
  // Five minutes slow: without the correction the lightning of this moment would lie in the future and be left out.
  let offset = null, asked = 0; const error = 5 * MINUTE, { watcher, shown, providers, advance } = rig({ askClock: async () => { asked += 1; return offset; } });
  offset = error; watcher.hold(settings()); await settle(); assert.equal(asked, 1); assert.equal(watcher.now(), start + error);
  providers[0].stoppedAt = start + error; providers[0].next.push({ records: [flash(start + error - 10000)] }); watcher.release(settings()); await settle();
  assert.equal(shown.length, 1); assert.equal(watcher.announced.lastAlertAt, start + error); assert.equal(watcher.alert().kind, "lightning");
  assert.ok(watcher.coverage.toJSON().goes19[1] >= start + error); const polls = providers[0].polls; await advance(2 * MINUTE); assert.equal(asked, 1, "asked again only after a while"); assert.ok(providers[0].polls > polls);
});

test("the window's heartbeat stays single, asks again soon after a lost answer and stops when it closes", async () => {
  const timers = new Map(), sent = []; let id = 0, fail = false;
  const turns = globalThis.StormtraceWatch.create({ describe: () => ({}), onReply() {}, storage: null, setTimer: (fn, ms) => { timers.set(id += 1, { fn, ms }); return id; }, clearTimer: (key) => timers.delete(key),
    fetch: async (_url, options) => { sent.push(JSON.parse(options.body).action); if (fail) throw new Error("lost"); return { ok: true, json: async () => ({ supported: true }) }; } });
  assert.equal(turns.settled, false); await Promise.all([turns.start(), turns.start()]); assert.equal(turns.settled, true); assert.equal(timers.size, 1); assert.deepEqual([...timers.values()].map(({ ms }) => ms), [60000]);
  fail = true; for (const expected of [2000, 2000, 2000, 60000]) { const [[key, { fn }]] = timers; timers.delete(key); await fn(); assert.deepEqual([...timers.values()].map(({ ms }) => ms), [expected]); }
  const [[, { fn: late }]] = timers; fail = false; await turns.release(); await late(); assert.equal(timers.size, 0); assert.equal(sent.at(-1), "release");
});

test("an alert that did not get through is not handed over as shown", async () => {
  const { watcher, providers, shown } = rig({ notify: () => false }); providers[0].next.push({ records: [flash(start)] }); watcher.release(settings()); await settle();
  assert.equal(shown.length, 1); const reply = watcher.hold(settings()); assert.equal(reply.lastAlertAt, 0); assert.equal(reply.alerted?.files?.length ?? 0, 0);
  // The window opens while the notification is still on its way.
  const warning = { id: "w", observedAt: start, validFrom: start, validTo: start + 60 * MINUTE, geometry: { type: "Polygon", coordinates: [[[-5, 50], [-3, 50], [-3, 51], [-5, 51], [-5, 50]]] }, domainPayload: { badge: "RED", title: "WIND" } };
  for (const works of [false, true]) {
    let answer; const slow = rig({ hazards: { warnings: [warning] }, notify: () => new Promise((resolve) => { answer = resolve; }) }), on = settings({ place: { lat: 50.4, lon: -4.1 }, hazardAlerts: { warnings: true } });
    slow.watcher.release(on); await settle(); assert.deepEqual(slow.watcher.hold(on).notified, []); answer(works); await settle(); assert.equal(slow.watcher.hold(on).notified.length, works ? 1 : 0);
  }
});

test("a storm on its way and the radar's rain reach the card and, when asked for, one alert", async (context) => {
  const approaching = C.approachingStorm, stormLine = C.stormLine, rainLine = C.rainLine; context.after(() => Object.assign(C, { approachingStorm: approaching, stormLine, rainLine }));
  let confidence = "fair", state = "approaching"; const seen = [], asked = [];
  C.approachingStorm = ({ cells }) => { seen.push(cells.length); return { state, confidence, arrival: { from: start, to: start + 1 } }; }; C.stormLine = () => ({ title: "Storm heading your way", detail: "Estimate.", urgent: true });
  C.rainLine = (result) => ({ title: result.state, detail: "Estimate.", urgent: false });
  const rain = { check: async (place) => { asked.push(place); return { result: asked.length === 2 ? null : { state: "dry" }, source: "x", reason: asked.length === 2 ? "stale" : null }; } };
  const { watcher, providers, shown, advance } = rig({ rain }), on = settings({ rainOutlook: true, hazardAlerts: { storms: true } }), ids = () => watcher.glance().map(({ id }) => id);
  providers[0].next.push({ records: [flash(start - 5 * MINUTE, 41), flash(start - 5 * MINUTE, 48)] }); watcher.release(on); await settle(); await advance(MINUTE);
  assert.equal(seen.at(-1), 2, "also lightning far away, which tells how far the satellite has reported"); assert.ok(ids().includes("storm") && ids().includes("rain")); assert.deepEqual(asked, [on.place]);
  const storms = () => shown.filter(({ kind }) => kind === "storm"); assert.equal(storms().length, 1); assert.match(storms()[0].body, /Not an official warning\.$/); await advance(20 * MINUTE); assert.equal(storms().length, 1); assert.equal(asked.length, 3);
  assert.ok(watcher.hold(on).lastStormAt > 0); watcher.release({ ...on, rainOutlook: false }); await settle(); assert.ok(!ids().includes("rain")); assert.equal(asked.length, 3);
  for (const [other, sure] of [["leaving", "good"], ["approaching", "low"]]) { state = other; confidence = sure; assert.equal(C.stormAlertDue({ result: C.approachingStorm({ cells: [] }) }, 0, start), false); }
  assert.equal(C.stormAlertDue({ result: { state: "approaching", confidence: "good", arrival: {} }, inside: true }, 0, start), false);
  const now = start, dry = { state: "dry" }; assert.equal(C.rainStatus({ result: null, reason: "decoder" }, now), null);
  assert.match(C.rainStatus({ result: null, reason: "decoder" }, now, { reasons: true }).title, /radar setup/); assert.ok(C.rainStatus({ reason: "<b>" }, now, { reasons: true }).title);
  // A failed check leaves the last result, which knows its own age; any other answer replaces it.
  assert.equal(C.nextRain({ result: dry }, { result: null, reason: "unavailable" }).result, dry); assert.equal(C.nextRain({ result: dry }, { result: null, reason: "stale" }).result, null); assert.equal(C.nextRain(null, { result: null, reason: "unavailable" }).result, null);
});

test("a lost first answer is asked for again before the page goes on, and a stopped watch forgets its place", async () => {
  let tries = 0; const replies = [], turns = globalThis.StormtraceWatch.create({ describe: () => ({}), onReply: (reply) => replies.push(reply), storage: null, setTimer: () => 1, clearTimer() {},
    fetch: async () => { tries += 1; if (tries === 1) throw new Error("lost"); return { ok: true, json: async () => ({ supported: true, notified: ["a"] }) }; } });
  // A service that never answers holds alerts back for a few tries only.
  const mute = globalThis.StormtraceWatch.create({ describe: () => ({}), onReply() {}, storage: null, setTimer: (fn) => { mute.next = fn; return 1; }, clearTimer() {}, fetch: async () => { throw new Error("lost"); } }), states = [];
  await mute.start(); states.push(mute.settled); for (let i = 0; i < 2; i += 1) { await mute.next(); states.push(mute.settled); } assert.deepEqual(states, [false, false, true]);
  await turns.start(); assert.equal(tries, 2); assert.deepEqual(replies.map(({ notified }) => notified), [["a"]]);
  const { watcher, providers } = rig(); providers[0].next.push({ records: [flash(start)] }); watcher.release(settings()); await settle(); assert.ok(watcher.announced.alerted.place);
  watcher.release(settings({ keepWatching: false })); assert.equal(watcher.hold({}).alerted, null);
  // A 20 mile circle here is GOES-18's alone, but the card speaks of 100 miles.
  assert.deepEqual([[...C.satellitesNear({ lat: 0, lon: -107.5 }, 20)], [...C.homeSatellites({ lat: 0, lon: -107.5 })].sort()], [["goes18"], ["goes18", "goes19"]]);
});

test("a storm keeps its way when the window closes", async () => {
  const { place, start: from, now: at, cells } = JSON.parse(readFileSync(new URL("./fixtures/storm-track/summer-storms-munich.json", import.meta.url))), begin = Date.parse(from), end = Date.parse(at);
  const lightning = cells.map(([time, latest, lat, lon, flashes], index) => ({ id: `cell:meteosat:${begin + time * 1000}:${index}:0`, satellite: "meteosat", time: begin + time * 1000, latest: begin + latest * 1000, lat: lat / 1000, lon: lon / 1000, flashes }));
  assert.equal(C.stormOutlook({ cells: lightning, place, radiusMiles: 20, now: end }).result.state, "approaching");
  const track = C.packCells(C.stormHistory(lightning, place, end)); assert.ok(track.length > 200);
  assert.deepEqual(C.stormHistory([{ ...lightning[0], lat: 20 }, { ...lightning[0], latest: end - 90 * MINUTE }], place, end), []);
  const sent = async (value, records) => {
    const { watcher, providers, setClock } = rig(); setClock(end - start); providers[2].next.push({ records, since: null, complete: true });
    watcher.release(settings({ place, ...value })); await settle(); return { title: watcher.glance().find(({ id }) => id === "storm")?.title, counted: watcher.keeper.cells.size, watcher };
  };
  const recent = lightning.filter(({ time }) => time >= end - 15 * MINUTE);
  const handed = await sent({ track }, recent); handed.watcher.look(); assert.equal(handed.watcher.storm.line.title, "Storm heading your way"); assert.ok(handed.counted <= recent.length, "what is only there for the way is not counted");
  const alone = await sent({}, lightning); alone.watcher.look(); assert.equal(alone.watcher.storm.line.title, "Storm heading your way", "Meteosat's first answer goes back far enough by itself"); assert.ok(alone.counted <= recent.length);
  assert.equal(alone.watcher.hold(settings({ place })).lightning.cells.length, alone.counted);
});

test("the window that opens waits for alerts on their way to the screen, and hears what is known without a break", async () => {
  let answer; const { watcher, providers } = rig({ notify: () => new Promise((resolve) => { answer = resolve; }) }); providers[0].next.push({ records: [flash(start)] }); watcher.release(settings()); await settle();
  let waited = false; const waiting = watcher.settle().then(() => { waited = true; }); await settle(); assert.equal(waited, false); answer(false); await waiting; assert.equal(watcher.pending.size, 0); assert.equal(watcher.hold(settings()).lastAlertAt, 0);
  const now = start, coverage = new C.LightningCoverage({ goes19: [now - 60 * MINUTE, now - MINUTE], goes18: [now - 50 * MINUTE, now - 40 * MINUTE] }, now).merge({ goes19: [now - 15 * MINUTE, now], goes18: [now - 15 * MINUTE, now], meteosat: [now - 55 * MINUTE, now] }, now);
  assert.deepEqual(coverage.toJSON(), { goes19: [now - 60 * MINUTE, now], goes18: [now - 15 * MINUTE, now], meteosat: [now - 55 * MINUTE, now] }); assert.deepEqual(coverage.merge(null, now).toJSON().goes19, [now - 60 * MINUTE, now]);
  // A lost answer does not lose the hour that was watched.
  const { watcher: other, advance } = rig(); other.release(settings()); await settle(); await advance(50 * MINUTE); other.hold(settings()); assert.equal(other.hold(settings()).coverage.goes19[0], start - 15 * MINUTE);
});

for (const [name, error] of [["two minutes slow", -2 * MINUTE], ["five minutes fast", 5 * MINUTE]]) test(`the service tells of lightning that arrived before a clock that is ${name} was checked, once`, async () => {
  let answer; const { watcher, shown, providers, advance } = rig({ askClock: () => new Promise((done) => { answer = done; }) }), real = start - error, item = () => ({ records: [flash(real - 40000)] });
  watcher.hold(settings()); providers[0].next.push(item()); watcher.release(settings()); await settle(); assert.equal(shown.length, 0);
  answer(-error); await settle(); assert.equal(watcher.now(), real); assert.equal(shown.length, 1); assert.match(shown[0].body, /40s ago|minute ago|just now|ago$/);
  providers[0].next.push(item()); await advance(3 * MINUTE); assert.equal(shown.length, 1);
});

test("warnings go on when the satellites cannot be started, and those are tried again", async () => {
  const hazards = { failSatellites: true, quakes: [] }, log = [], { watcher, advance, providers, sets } = rig({ hazards, log: (text) => log.push(text) }); let checks = 0;
  const quakes = watcher.sources.quakes; watcher.sources.quakes = () => { checks += 1; return quakes(); };
  watcher.release(settings({ hazardAlerts: { quakes: true } })); await settle(); assert.equal(checks, 1); assert.equal(watcher.mode, "background"); assert.equal(watcher.alert(), null);
  assert.equal(watcher.glance().find((line) => line.id === "lightning").title, "Lightning is unavailable"); assert.deepEqual(log, ["Background watch, lightning: reader"]);
  await advance(2 * MINUTE); assert.ok(sets() > 2); hazards.failSatellites = false; await advance(MINUTE); assert.ok(providers[0].polls > 0); assert.equal(watcher.glance().find((line) => line.id === "lightning").title, "No lightning nearby");
  const made = sets(); await advance(5 * MINUTE); assert.equal(sets(), made, "started once");
});

test("a hole in the satellite's data shortens the time that is called quiet", async () => {
  const coverage = new C.LightningCoverage(); coverage.heard("goes19", start, start, start - MINUTE); assert.equal(coverage.since(["goes19"], start), start - MINUTE);
  coverage.heard("goes19", start + 5 * MINUTE, start + 5 * MINUTE, null); assert.equal(coverage.since(["goes19"], start + 5 * MINUTE), start - MINUTE);
  coverage.heard("goes19", start + 9 * MINUTE, start + 9 * MINUTE, start + 8 * MINUTE); assert.equal(coverage.since(["goes19"], start + 9 * MINUTE), start + 8 * MINUTE);
  const { watcher, providers } = rig(); providers[0].next.push({ records: [], unbroken: start - 2 * MINUTE }); watcher.release(settings()); await settle();
  assert.equal(watcher.glance().find((line) => line.id === "lightning").detail, "None seen within 100 miles in the past 2 minutes");
});

test("lightning from before the watch began is on the card as well", async () => {
  const london = { lat: 51.5, lon: -0.1 }, { watcher, providers } = rig(), frame = Math.floor((start - 25 * MINUTE) / (5 * MINUTE)) * 5 * MINUTE;
  providers[2].next.push({ complete: true, records: [{ id: `cell:meteosat:${frame}:259:1`, satellite: "meteosat", time: frame, latest: frame + 5 * MINUTE, lat: 51.9, lon: 0.3, flashes: 4, provenance: { observedAt: frame, transformations: [] } }] });
  watcher.release(settings({ place: london })); await settle(); assert.match(watcher.glance().find((line) => line.id === "lightning").title, /^Lightning about \d+ miles away|^Lightning \d+ miles away/i);
});

test("an update that replaces the service loses neither what it saw nor what it announced", async (context) => {
  const old = rig({ hazards: { quakes: [] } }), next = rig(), ports = [];
  for (const { watcher } of [old, next]) { const server = createStormtraceServer({ watcher }); await new Promise((done) => server.listen(0, "127.0.0.1", done)); ports.push(server.address().port); context.after(() => { watcher.stop(); return new Promise((done) => server.close(done)); }); }
  old.providers[0].next.push({ records: [flash(start - 40000), flash(start - 30000, 41)] }); old.watcher.release(settings({ notified: ["earthquake:us1"], hazardAlerts: { quakes: true } })); await settle();
  assert.equal(old.shown.length, 1); const seen = old.watcher.coverage.toJSON(), flashes = [...old.watcher.keeper.cells.values()].length; assert.ok(flashes > 0);
  // The launcher's own steps: it takes the state from the old service and gives it to the new one.
  const script = fileURLToPath(new URL("../start-app.sh", import.meta.url)), routine = execFileSync("sed", ["-n", "/^watch_request() {/,/^}/p", script], { encoding: "utf8" }), text = readFileSync(script, "utf8");
  const take = /WATCHED=\$\(watch_request '(.*?)'\)/.exec(text)[0], give = /if \[\[ \$WATCHED == "\{"\* \]\]; then\n.*\n\s*fi/.exec(text)[0];
  await promisify(execFile)("bash", ["-euc", `${routine}\nAPP_URL=http://127.0.0.1:${ports[0]}\n${take} || WATCHED=""\nAPP_URL=http://127.0.0.1:${ports[1]}\n${give}`]);
  assert.equal(old.watcher.mode, "window"); assert.equal(next.watcher.mode, "off", "it waits for its window");
  const reply = next.watcher.hold(settings()); assert.equal(C.unpackCells(reply.lightning.cells).length, flashes); assert.deepEqual(reply.notified, ["earthquake:us1"]); assert.equal(reply.lastAlertAt, start); assert.deepEqual(reply.coverage, seen); assert.equal(reply.alerted.files.length, 1);
  // One in use keeps its own, and a version without this service has nothing to give.
  next.watcher.inherit({ notified: ["earthquake:other"] }); assert.ok(!next.watcher.announced.notified.includes("earthquake:other")); const fresh = rig().watcher; for (const odd of [undefined, null, "x", { lightning: { cells: "x" } }]) assert.equal(fresh.inherit(odd).mode, "off"); assert.equal(fresh.batch, null);
  await promisify(execFile)("bash", ["-euc", `${routine}\nAPP_URL=http://127.0.0.1:1\n${take} || WATCHED=""\n[[ -z $WATCHED ]]\n${give}`]);
});
