import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInContext } from "node:vm";
import "../client/base-map.js";
import { loadApp } from "./helpers/app-harness.js";

function setup() {
  const said = [], timers = new Map(); let ids = 0, tries = 0;
  const keeper = globalThis.StormtraceBaseMap.keepLoaded({ again: () => { tries += 1; }, onProblem: () => said.push("problem"), onLoaded: () => said.push("loaded"), setTimer: (run, delay) => { timers.set(++ids, { run, delay }); return ids; }, clearTimer: (id) => timers.delete(id) });
  return { keeper, said, timers, tries: () => tries, fire() { const [id, timer] = [...timers][0]; timers.delete(id); timer.run(); return timer.delay; } };
}

test("a map that could not be loaded is asked for again until it is there", () => {
  const { keeper, said, timers, tries, fire } = setup();
  keeper.failed(); keeper.failed(); assert.deepEqual(said, ["problem"]); assert.equal(timers.size, 1, "one try, however many parts failed"); assert.equal(keeper.missing, true);
  const waits = []; for (let time = 0; time < 6; time += 1) { waits.push(fire()); keeper.failed(); }
  assert.equal(tries(), 6); assert.equal(waits[0], 15000); assert.ok(waits.every((wait, index) => wait <= 60000 && wait >= (waits[index - 1] ?? 0)));
  fire(); keeper.loaded(); assert.equal(said.at(-1), "loaded"); assert.equal(timers.size, 0); keeper.loaded(); assert.equal(said.filter((word) => word === "loaded").length, 1);
});

test("parts that fail while the map is there do not take it away; they are asked for when the connection returns", () => {
  const { keeper, said, timers, tries } = setup();
  keeper.loaded(); keeper.refresh(); assert.equal(tries(), 0, "nothing was missing");
  keeper.failed(); assert.equal(timers.size, 0); assert.deepEqual(said, ["loaded"]);
  keeper.refresh(); assert.equal(tries(), 1); keeper.failed(); assert.equal(timers.size, 1, "it was no real connection yet");
  keeper.refresh(); assert.equal(tries(), 2); assert.equal(timers.size, 0, "at once, not twice");
  keeper.failed(); keeper.stop(); assert.equal(timers.size, 0); keeper.failed(); assert.equal(timers.size, 0, "another map took its place");
});

test("a map of which only the description arrives is asked for again, until a piece of it is there", () => {
  const app = loadApp(), { context } = app, { L } = context, map = app.state.map, events = new Map(); let styles = 0;
  Object.assign(map, { createPane() {}, getPane: () => ({ style: {} }), setMinZoom() {}, setMaxBounds() {}, on() {}, getSize: () => ({ y: 500 }), getCenter: () => ({ lat: 0, lng: 0 }), removeLayer() {} });
  const gl = { on: (name, run) => events.set(name, run), once: (name, run) => events.set(name, run), setStyle: () => { styles += 1; } }, layer = { getContainer: () => ({ style: {} }), getMaplibreMap: () => gl, addTo() { return this; }, on() { return this; } };
  Object.assign(L, { map: () => map, latLngBounds() {}, layerGroup: () => ({ clearLayers() {}, addTo() { return this; } }), maplibreGL: () => layer, tileLayer: () => layer });
  Object.assign(context.StormtraceUI, { vectorMapAvailable: () => true, sizePopups() {}, fitPanels() {} });
  runInContext(readFileSync(new URL("../client/base-map.js", import.meta.url), "utf8"), context); app.initMap();
  const described = () => events.get("sourcedata")({ sourceId: "openmaptiles", sourceDataType: "metadata" }), failed = () => events.get("error")({ error: { message: "tile", status: 503 } });
  described(); failed(); events.get("load")(); assert.equal(app.els.mapMessage.hidden, false); app.advance(16000); assert.equal(styles, 1);
  described(); events.get("sourcedata")({ sourceId: "openmaptiles", tile: {} }); assert.equal(app.els.mapMessage.hidden, true); failed(); app.advance(120000); assert.equal(styles, 1, "a map that is there stays");
});
