import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import core from "../core/index.js";
import { clockOffset } from "../providers/clock.js";
import { createStormtraceServer } from "../server.js";
import { loadApp } from "./helpers/app-harness.js";

const real = Date.UTC(2026, 11, 29, 10, 51, 40), MINUTE = 60000;

test("both servers find out how wrong this computer's clock is from the time in an answer", async () => {
  const ask = (error, { date = new Date(real).toUTCString(), age, taken = 200, fail = false } = {}) => {
    let now = real + 500 + error - taken / 2;
    return clockOffset({ now: () => now, fetch: async (url, options) => {
      assert.equal(new URL(url).protocol, "https:"); assert.equal(options.method, "HEAD"); assert.equal(options.redirect, "error");
      now += taken; if (fail) throw new TypeError("offline");
      return { headers: new Headers({ ...(date ? { date } : {}), ...(age ? { age } : {}) }) };
    } });
  };
  const cases = [[0], [3000], [-3000], [3 * MINUTE], [-2 * MINUTE], [5 * 3600000], [MINUTE, { age: "58" }], [MINUTE, { date: "" }], [MINUTE, { date: "soon" }], [MINUTE, { fail: true }], [MINUTE, { taken: 20000 }], [7000, { taken: 6000 }]];
  const expected = [0, 0, 0, -3 * MINUTE, 2 * MINUTE, -5 * 3600000, null, null, null, null, null, 0], found = [];
  for (const [error, options] of cases) found.push(await ask(error, options));
  assert.deepEqual(found, expected);
  const python = execFileSync("python3", ["-c", `
import json, sys
from providers.clock import clock_offset
real, out = ${real}, []
class Answer:
    def __init__(self, headers): self.headers = headers
    def __enter__(self): return self
    def __exit__(self, *a): pass
for case in json.load(sys.stdin):
    error, options = case[0], case[1] if len(case) > 1 else {}
    taken = options.get("taken", 200); now = [real + 500 + error - taken / 2]
    def opener(request, timeout):
        assert request.full_url.startswith("https:") and request.get_method() == "HEAD"
        now[0] += taken
        if options.get("fail"): raise OSError("offline")
        return Answer({k: v for k, v in (("Date", options.get("date", ${JSON.stringify(new Date(real).toUTCString())})), ("Age", options.get("age"))) if v})
    out.append(clock_offset(opener=opener, clock=lambda: now[0]))
print(json.dumps(out))`], { input: JSON.stringify(cases), encoding: "utf8" });
  assert.deepEqual(JSON.parse(python), expected);
});

test("the window can ask for it", async (context) => {
  const server = createStormtraceServer({ clock: async () => -180000 });
  await new Promise((done) => server.listen(0, "127.0.0.1", done)); context.after(() => new Promise((done) => server.close(done)));
  assert.deepEqual(await (await fetch(`http://127.0.0.1:${server.address().port}/api/clock`)).json(), { offset: -180000 });
  assert.match(execFileSync("python3", ["-c", `
import json, threading, urllib.request, server
server.clock_offset = lambda: -180000
http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler); threading.Thread(target=http.serve_forever, daemon=True).start()
print(urllib.request.urlopen("http://127.0.0.1:%d/api/clock" % http.server_port).read().decode())`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }), /^\{"offset": -180000\}/);
});

test("a correction holds until somebody sets the clock, and is then asked for again", async () => {
  let wall = real, steady = 0, answer = -180000, asked = 0, changes = 0;
  const pass = (time) => { wall += time; steady += time; };
  const clock = new core.CorrectedClock({ wall: () => wall, steady: () => steady, ask: async () => { asked += 1; if (answer instanceof Error) throw answer; return answer; }, onChange: () => { changes += 1; } });
  assert.equal(clock.now(), real); await clock.refresh(); assert.equal(clock.now(), real - 180000); assert.equal(changes, 1);
  pass(10 * MINUTE); await clock.refresh(); assert.equal(asked, 1, "not at every turn"); assert.equal(clock.now(), wall - 180000);
  pass(25 * MINUTE); await clock.refresh(); assert.equal(asked, 2); assert.equal(changes, 1, "the same as before is no news");
  // The computer puts its own clock right: the old correction would now be the mistake.
  wall -= 180000; answer = 0; assert.equal(clock.now(), wall); await clock.refresh(); assert.equal(asked, 3); assert.equal(clock.now(), wall); assert.equal(clock.offset, 0);
  // An answer from before the clock was set does not count.
  pass(40 * MINUTE); answer = -180000; const late = clock.refresh(); wall += 60000; clock.now(); await late; assert.equal(clock.offset, 0);
  answer = new Error("offline"); pass(2 * MINUTE); await clock.refresh(); assert.equal(clock.offset, 0); const before = asked; await clock.refresh(); assert.equal(asked, before, "a minute between tries");
  for (const odd of [undefined, null, "5", NaN]) { answer = odd; pass(2 * MINUTE); await clock.refresh(); assert.equal(clock.offset, 0); }
});

const tampa = { lat: 28, lon: -82.5 }, provider = { id: "goes19", satellite: { id: "goes19", name: "GOES-19" } };
function near(app, age) { const time = app.now() - age; return { id: `goes19:${time}:0`, satellite: "goes19", time, lat: 28.05, lon: -82.5, flashes: 1, provenance: { observedAt: time, transformations: [] } }; }

for (const [name, clockError] of [["three minutes fast", 3 * MINUTE], ["two minutes slow", -2 * MINUTE], ["right", 0]]) test(`lightning alerts work with a clock that is ${name}`, async () => {
  const app = loadApp({ clockError, notificationPermission: "granted", fetch: async (url) => ({ ok: true, json: async () => url === "/api/clock" ? { offset: -clockError } : { available: false } }) });
  Object.assign(app.state, { userLocation: tampa, notificationsEnabled: true, radiusMiles: 20 });
  await app.clock.refresh();
  app.receiveLightning({ provider, records: [near(app, 40000)], until: app.now() - 40000, complete: false, first: false, health: {} });
  assert.equal(app.notifications.length, 1); assert.match(app.notifications[0].body, /40s ago$/);
  app.showLightningStatus({ watching: ["GOES-19"], failed: [], gaps: [], stopped: [], waiting: [] });
  assert.equal(app.els.statusLabel.textContent, "Live");
  assert.equal(app.els.statusDetail.textContent, `GOES-19${clockError ? ` · this clock is ${Math.abs(clockError) / MINUTE} min ${clockError > 0 ? "fast" : "slow"}` : ""}`);
});

test("a satellite that has stopped is never shown as live, nor its silence as no lightning", () => {
  const app = loadApp(), status = (value) => { app.showLightningStatus({ watching: ["GOES-19", "Meteosat"], failed: [], gaps: [], stopped: [], waiting: [], ...value }); return [app.els.statusLabel.textContent, app.els.statusDetail.textContent]; };
  assert.deepEqual(status({}), ["Live", "GOES-19 · Meteosat"]);
  assert.deepEqual(status({ stopped: ["GOES-19"] }), ["Degraded", "No new data from GOES-19"]);
  assert.deepEqual(status({ stopped: ["GOES-19"], failed: ["Meteosat"] }), ["No live data", "No new data from GOES-19 · Could not reach Meteosat"]);
  assert.deepEqual(status({ watching: ["GOES-19"], stopped: ["GOES-19"] }), ["No live data", "No new data from GOES-19"]);
  assert.deepEqual(status({ stopped: ["GOES-19", "Meteosat"] }), ["No live data", "No new data from GOES-19 and Meteosat"]);
  Object.assign(app.state, { userLocation: tampa, radiusMiles: 20 });
  const nearby = () => { app.updateProximityStats(); return app.els.nearbyCount.textContent; };
  assert.equal(nearby(), "—", "nothing has been heard yet");
  app.receiveLightning({ provider, records: [], until: app.now() - 40000, complete: false, first: true, health: {} }); assert.equal(nearby(), "0");
  app.advance(4 * MINUTE); assert.equal(nearby(), "0"); app.advance(2 * MINUTE); assert.equal(nearby(), "No data");
  app.receiveLightning({ provider, records: [near(app, 40000)], until: app.now() - 40000, complete: false, first: false, health: {} }); assert.equal(nearby(), "1");
  app.advance(20 * MINUTE); assert.equal(nearby(), "1", "what was seen stays true");
  const late = loadApp(); Object.assign(late.state, { userLocation: tampa, radiusMiles: 20 });
  late.receiveLightning({ provider, records: [], until: null, complete: false, first: true, health: {} }); late.updateProximityStats(); assert.equal(late.els.nearbyCount.textContent, "No data", "stopped before the window was opened");
});

for (const [name, clockError] of [["two minutes slow", -2 * MINUTE], ["five minutes fast", 5 * MINUTE], ["right", 0]]) test(`lightning that arrives before a clock that is ${name} was checked is still told, once`, async () => {
  let answer; const waiting = new Promise((done) => { answer = done; });
  const app = loadApp({ clockError, notificationPermission: "granted", fetch: async (url) => url === "/api/clock" ? waiting : { ok: true, json: async () => ({ available: false }) } });
  Object.assign(app.state, { userLocation: tampa, notificationsEnabled: true, radiusMiles: 20, monitoringPaused: true });
  const checked = app.clock.refresh();
  app.receiveLightning({ provider, records: [near(app, 40000)], until: app.now() - 40000, complete: false, first: false, health: {} });
  assert.equal(app.notifications.length, clockError ? 0 : 1);
  answer({ ok: true, json: async () => ({ offset: -clockError }) }); await checked;
  assert.equal(app.notifications.length, 1); assert.match(app.notifications[0].body, /40s ago$/);
  app.receiveLightning({ provider, records: [near(app, 40000)], until: app.now() - 40000, complete: false, first: false, health: {} });
  assert.equal(app.notifications.length, 1);
});

test("saved lightning is kept and read by the corrected clock, and not thrown away by one that was never checked", async () => {
  const DAY = 24 * 60 * MINUTE, app = loadApp({ clockError: 25 * 60 * MINUTE, fetch: async (url) => ({ ok: true, json: async () => url === "/api/clock" ? { offset: -25 * 60 * MINUTE } : { available: false } }) }), did = [];
  app.useStrikeStorage({ prune: (_db, cutoff) => did.push(["prune", cutoff]), cap: () => did.push(["cap"]), load: async (_db, cutoff) => { did.push(["load", cutoff]); return []; } });
  Object.assign(app.state, { db: {}, monitoringPaused: true });
  app.pruneDatabase(); assert.deepEqual(did, [["cap"]]);
  await app.clock.refresh(); await new Promise(setImmediate); app.pruneDatabase();
  assert.deepEqual(did.slice(1), [["load", app.now() - DAY], ["prune", app.now() - DAY]]);
  let first; const order = []; app.useStrikeStorage({ load: () => new Promise((done) => { order.push("begins"); first ??= done; if (order.length > 1) done([]); }) });
  const both = [app.loadHistory(), app.loadHistory()]; await new Promise(setImmediate); assert.equal(order.length, 1, "the second waits for the first"); first([]); await Promise.all(both); assert.equal(order.length, 2);
});

test("a question about the time that gets no answer is given up and asked again", async () => {
  const timeout = AbortSignal.timeout, limits = []; let asked = 0;
  AbortSignal.timeout = (ms) => { const stop = new AbortController(); limits.push({ ms, stop }); return stop.signal; };
  try {
    const app = loadApp({ fetch: (url, options) => url === "/api/clock" ? new Promise((_, fail) => { asked += 1; options.signal?.addEventListener("abort", () => fail(options.signal.reason)); }) : Promise.resolve({ ok: true, json: async () => ({}) }) });
    const first = app.clock.refresh(); assert.equal(limits.length, 1); assert.ok(limits[0].ms <= 30000);
    limits[0].stop.abort(); await first; app.advance(2 * MINUTE); app.clock.refresh(); assert.equal(asked, 2);
  } finally { AbortSignal.timeout = timeout; }
});
