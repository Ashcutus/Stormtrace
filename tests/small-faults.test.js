import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import C from "../core/index.js";
import "../client/presentation.js";
import "../client/warnings.js";
import "../client/floods.js";
import "../client/earthquakes.js";
import "../client/public-hazards.js";
import "../client/warning-map.js";
import "../client/hazard-alerts.js";
import { normalizeFloods } from "../providers/ea-floods.js";
import { loadApp } from "./helpers/app-harness.js";

const MINUTE = 60000;

test("coordinates in any usual form are understood here and never sent to the place search", async () => {
  const asked = [], app = loadApp({ fetch: async (url) => { asked.push(url); return { ok: true, json: async () => [] }; } }); let flown = null;
  app.state.map.flyTo = (place) => { flown = Array.from(place, (value) => Math.round(value * 1000) / 1000); };
  const forms = { "50.4, -4.1": [50.4, -4.1], "50.4 -4.1": [50.4, -4.1], "50.4, \u22124.1": [50.4, -4.1], "33.9S 18.4E": [-33.9, 18.4], "33.9 S, 18.4 e": [-33.9, 18.4], "18.4E 33.9S": [-33.9, 18.4], "50.40\u00b0 N / 4.10\u00b0 W": [50.4, -4.1], "51\u00b030'N 0\u00b07'30\"W": [51.5, -0.125] };
  for (const [text, place] of Object.entries(forms)) { flown = null; await app.runSearch(text); assert.deepEqual(flown, place, text); }
  // Enter once more, on what the box itself shows now.
  await app.runSearch("50.4, -4.1"); flown = null; await app.runSearch(app.els.placeSearch.value); assert.deepEqual(flown, [50.4, -4.1]);
  for (const [text, place] of [["N50.4 W4.1", [50.4, -4.1]], ["w4.1,n50.4", [50.4, -4.1]], ["N 50° 30' W 4° 6'", [50.5, -4.1]], ["S33.9E18.4", [-33.9, 18.4]]]) { flown = null; await app.runSearch(text); assert.deepEqual(Array.from(flown ?? []), place, text); }
  flown = null; for (const text of ["95N 10E", "10N 20S", "91, 0", "N95 E10", "50.4° 4.1° 3"]) { await app.runSearch(text); assert.match(app.elements.get("#searchStatus").textContent, /out of range/); }
  assert.equal(flown, null); assert.deepEqual(asked, []);
  for (const text of ["75001", "10115 Berlin", "SE1 9GF", "E1 6EW", "N1 9NN", "SW1 1", "90210-1234", "Route 66"]) await app.runSearch(text);
  assert.equal(asked.length, 8);
});

test("colours that were tried and not applied are forgotten", () => {
  const saved = new Map(), storage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) }, app = loadApp({ storage });
  const input = Object.assign(app.document.createElement(), { dataset: { paletteKey: "bg" }, value: "#ff0000", nextElementSibling: {} });
  app.els.paletteGrid.querySelectorAll = () => [input]; app.bindControls();
  app.state.customPalette = { bg: "#101010", text: "#eeeeee" }; app.state.themeSource = "custom";
  const stored = () => JSON.parse(saved.get("stormtrace:settings")).customPalette.bg, edit = (colour) => { input.value = colour; input.listeners.input(); };
  edit("#ff0000"); assert.equal(input.nextElementSibling.textContent, "#ff0000"); app.saveSettings(); assert.equal(stored(), "#101010");
  app.els.applyCustomTheme.click(); assert.equal(stored(), "#ff0000", "applied");
  edit("#00ff00"); app.selectThemeSource("custom"); app.els.applyCustomTheme.click(); assert.equal(stored(), "#ff0000", "the dialog showed the applied colours again");
});

test("hotspots cover the last hour in every window, and keep the keyboard where it was", () => {
  const app = loadApp(), time = app.now() - 40 * MINUTE;
  app.ingestStrikes([{ id: `cell:goes19:${time}:1:1`, satellite: "goes19", time, latest: time + 1000, lat: 28, lon: -82, flashes: 5, deviation: 10000, provenance: null }], false, false);
  app.state.selectedWindow = "live"; let focused = 0;
  app.document.activeElement = { closest: (selector) => selector === ".hotspot-row" ? { dataset: { index: "0" } } : null };
  app.els.hotspotList.querySelector = (selector) => selector === '[data-index="0"]' ? { focus: () => { focused += 1; } } : null;
  app.scheduleStats(true); app.advance(1);
  assert.match(app.els.hotspotList.innerHTML, /5 flashes/); assert.equal(focused, 1);
});

test("the switch does not say On without permission, and the status can be read in full", () => {
  const app = loadApp({ notificationPermission: "default" }); app.state.notificationsEnabled = true; app.updateNotificationUI();
  assert.equal(app.els.notificationState.textContent, "Permission needed");
  const three = ["GOES-19", "GOES-18", "Meteosat"]; app.showLightningStatus({ watching: three, failed: three, gaps: [], stopped: [], waiting: [] });
  assert.equal(app.els.statusDetail.textContent, "Could not reach GOES-19, GOES-18 and Meteosat"); assert.equal(app.els.statusDetail.title, app.els.statusDetail.textContent);
});

test("a place that is only roughly known is said to be, next to the hazard alerts", () => {
  const app = loadApp(); app.state.hazardAlerts = { warnings: true }; app.state.notificationsEnabled = true;
  const status = (location) => { app.state.userLocation = location; app.renderHazardAlerts({ status: { warning: { checkedAt: app.now(), count: 0 } }, matches: [] }); return app.elements.get("#hazardAlertStatus").textContent; };
  assert.match(status({ lat: 50.4, lon: -4.1, accuracy: 5000, source: "automatic" }), /none affecting you.* Your location is only known to within 3\.1 mi, so check the maps for warnings close by\.$/);
  assert.doesNotMatch(status({ lat: 50.4, lon: -4.1, accuracy: 60, source: "automatic" }), /only known/);
  assert.doesNotMatch(status({ lat: 50.4, lon: -4.1, accuracy: 0, source: "manual" }), /only known/);
});

test("a severe flood warning whose outline comes back empty is still to be checked, not clear", async () => {
  const now = Date.UTC(2026, 11, 28, 12), records = normalizeFloods(JSON.parse(readFileSync(new URL("fixtures/floods/current.json", import.meta.url))), now);
  records[0].domainPayload.level = 1; records[0].domainPayload.status = "ACTIVE";
  const alerts = globalThis.StormtraceHazardAlerts.create({ now: () => now, getLocation: () => ({ lat: 50.4, lon: -4.1 }), getSettings: () => ({ floods: true }), notify: () => true, storage: { getItem: () => null, setItem() {} },
    fetch: async (url) => ({ ok: true, json: async () => url.includes("/area") ? { features: [] } : { configured: true, records, observations: [], health: { ...C.health(900000), available: true, lastSuccessfulFetch: now } } }) });
  await alerts.check(); assert.equal(alerts.state.status.flood.unchecked, 1);
});

test("records that cannot be read are not called a failed connection", () => {
  const batch = (records) => ({ configured: true, records, observations: [], health: C.health(60000) });
  for (const valid of [globalThis.StormtraceFloods.validBatch, globalThis.StormtraceEarthquakes.validBatch, (value) => globalThis.StormtracePublicHazards.validBatch("nhc", value)]) assert.throws(() => valid(batch([{ id: "x" }])), { code: "malformed" });
});

test("a window is placed inside a screen that stands on its side", () => {
  const python = (monitor) => JSON.parse(execFileSync("python3", ["-c", `
import json, re, sys
from stormtrace_platform import hyprland_window_commands as layout
out = layout({"address": "0x1"}, json.load(sys.stdin), (1280, 860), (420, 520))
print(json.dumps([[int(n) for n in re.findall(r"[xy] = (-?\\d+)", c)] for c in out[1:]]))`], { input: JSON.stringify(monitor), encoding: "utf8" }));
  for (const transform of [1, 3, 5, 7]) {
    const [[width, height], [x, y]] = python({ width: 2560, height: 1440, scale: 1, x: 100, y: 0, transform });
    assert.ok(x >= 100 && x + width <= 100 + 1440 && y >= 0 && y + height <= 2560, `${width}x${height} at ${x},${y}`);
  }
  assert.deepEqual(python({ width: 2560, height: 1440, scale: 1, x: 0, y: 0, transform: 0 }), python({ width: 2560, height: 1440, scale: 1, x: 0, y: 0 }));
});

test("the stop routine ends this copy's own old server and nothing that only looks like it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "stormtrace-stop-")), routine = execFileSync("sed", ["-n", "/^stop_managed_server() {/,/^}/p", new URL("../start-app.sh", import.meta.url).pathname], { encoding: "utf8" });
  const app = join(folder, "stormtrace.lightning"), other = join(folder, "other-project");
  for (const place of [app, other]) { mkdirSync(place); writeFileSync(join(place, "server.js"), "setTimeout(() => {}, 20000);\n"); writeFileSync(join(place, "server.py"), "import time; time.sleep(20)\n"); }
  const run = async (...command) => {
    // Not a child of this test, which could not clear it away while it waits for the routine.
    const pid = Number(execFileSync("bash", ["-c", '"$@" >/dev/null 2>&1 & echo $!', "bash", ...command], { encoding: "utf8" })), alive = () => { try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(command.at(-1)); } catch { return false; } };
    try {
      for (let tries = 0; tries < 100 && !alive(); tries += 1) await new Promise((done) => setTimeout(done, 10));
      assert.equal(alive(), true); writeFileSync(join(folder, "server.pid"), `${pid}\n`);
      const code = execFileSync("bash", ["-c", `systemctl() { return 1; }\nserver_responding() { return 1; }\nAPP_DIR=${app} RUNTIME_DIR=${folder}\n${routine}\nstop_managed_server; echo $?`], { encoding: "utf8" }).trim();
      return [code, !alive(), existsSync(join(folder, "server.pid"))];
    } finally { if (alive()) process.kill(pid, "SIGKILL"); }
  };
  try {
    assert.deepEqual(await run(process.execPath, join(other, "server.js")), ["0", false, false]);
    assert.deepEqual(await run("tail", "-f", join(app, "server.js")), ["0", false, false], "a program that has the file open");
    assert.deepEqual(await run(process.execPath, join(app, "server.js")), ["0", true, false]);
    assert.deepEqual(await run("python3", join(app, "server.py")), ["0", true, false]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
