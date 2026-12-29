import test from "node:test";
import assert from "node:assert/strict";
import "../client/base-map.js";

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
