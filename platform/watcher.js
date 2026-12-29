import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import C from "../core/index.js";
import "../providers/satellite-lightning.js";
import { decodePng } from "./png.js";

const MINUTE = 60000, LEASE_MS = 2.5 * MINUTE, TICK_MS = 30000, OVERLAP_MS = 15 * MINUTE, NEARBY_ALERT_MS = 10 * MINUTE;
const deviceTime = (at) => new Intl.DateTimeFormat("en-GB", { timeStyle: "short" }).format(at);
const finite = (value, low, high) => typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;
const strings = (value, count, length) => Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.length <= length).slice(-count) : [];

/** The parts of the window's settings that watching needs. Anything unusable is left out. */
export function readWatchSettings(value) {
  const v = value && typeof value === "object" ? value : {}, place = v.place;
  return {
    place: place && finite(place.lat, -90, 90) && finite(place.lon, -180, 180) ? { lat: place.lat, lon: place.lon } : null,
    radiusMiles: finite(v.radiusMiles, 5, 50) ? v.radiusMiles : 20,
    notifications: v.notifications === true,
    keepWatching: v.keepWatching === true,
    lightning: v.lightning !== false,
    rainOutlook: v.rainOutlook === true,
    hazardAlerts: C.HazardAlerts.readSettings(v.hazardAlerts),
  };
}
/** The closest lightning the window knew of, so the first hour without it is not described as quiet. */
function readClosest(value, now) {
  return value && finite(value.miles, 0, 13000) && finite(value.at, now - 60 * MINUTE, now) && C.COMPASS_POINTS.includes(value.direction) ? { miles: value.miles, at: value.at, direction: value.direction } : null;
}

const readers = new Map();
/** The satellites, read without a browser: jsfive for the GOES files and our own PNG reader for Meteosat's pictures. */
export function createLightningProviders({ root, fetch: fetcher, now, log = () => {} } = {}) {
  if (!readers.has(root)) {
    const context = vm.createContext({ console, TextDecoder });
    vm.runInContext(readFileSync(resolve(root, "vendor/jsfive/hdf5.js"), "utf8"), context);
    readers.set(root, context);
  }
  const reader = readers.get(root);
  const options = { ...(fetcher ? { fetch: fetcher } : {}), ...(now ? { now } : {}), log };
  const readFile = (buffer, name) => new reader.hdf5.File(buffer, name);
  return [
    new C.GoesLightningProvider({ id: "goes19", readFile, ...options }),
    new C.GoesLightningProvider({ id: "goes18", readFile, ...options }),
    new C.MeteosatLightningProvider({ decodeImage: async (blob) => decodePng(new Uint8Array(await blob.arrayBuffer())), ...options }),
  ];
}

/**
 * Watches the saved place while the window is closed. The window holds the watch while it is open and says so every minute;
 * the service takes over when the window lets go, or when it stops answering. Place and settings are kept in memory only.
 * `providers` makes a new set of satellites for each watch, so nothing that is still under way from the last one can count
 * for this one. `awake` is a clock that stands still while the computer sleeps and that nobody can set. `askClock` tells how
 * wrong this computer's clock is, as it does for the window.
 */
export class Watcher {
  constructor({ providers, sources, notify, rain = null, askClock = null, log = (text) => console.error(text), now = Date.now, awake = () => performance.now(), setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) }) {
    Object.assign(this, { providers, sources, notify, rain, log, awake, setTimer, clearTimer });
    this.clock = askClock && new C.CorrectedClock({ ask: askClock, wall: now, steady: awake, onChange: () => this.clockCorrected() });
    this.now = this.clock?.now ?? now;
    this.mode = "off"; this.settings = null; this.leaseUntil = 0; this.timer = null;
    this.announced = { alerted: null, notified: [], lastAlertAt: 0, lastStormAt: 0 }; this.closest = null; this.coverage = new C.LightningCoverage();
    this.unchecked = new C.UncheckedLightning(); this.keeper = null; this.batch = null; this.batches = 0; this.status = null; this.feed = null; this.satellites = []; this.hazards = null; this.storm = null; this.rainAnswer = null; this.rainAskedAt = -Infinity;
    this.track = new Map(); this.pending = new Set(); this.faults = new Set();
  }
  /** Runs one part of the watch. A fault in it is written down once, and the other parts and the next round go on. */
  guard(part, task) {
    const failed = (error) => { const text = `Background watch, ${part}: ${error?.message || error}`; if (!this.faults.has(text) && this.faults.size < 50) { this.faults.add(text); this.log(text); } };
    try { const result = task(); if (typeof result?.then === "function") result.then(null, failed); } catch (error) { failed(error); }
  }
  snapshot() { return { supported: true, mode: this.mode }; }

  /** The window is open and does the watching itself. It gets what was seen while it was closed until it says it has it. */
  hold(value, id = String(this.now())) {
    this.clock?.refresh();
    if (this.mode === "background") this.end(id);
    this.settings = readWatchSettings(value); this.remember(value);
    this.mode = "window"; this.leaseUntil = this.awake() + LEASE_MS;
    this.schedule();
    return {
      ...this.snapshot(), ...this.announced, coverage: this.coverage.toJSON(),
      // A window that has it but could not save it says so: it is not sent again, and not forgotten either.
      ...(this.batch && value?.taken !== this.batch.id ? { lightning: { id: this.batch.id, cells: C.packCells(this.batch.cells) } } : {}),
    };
  }
  /**
   * After an update: what the service of the version before saw and announced, for the window that is about to open. Place
   * and settings come from that window. A service that is already in use keeps what it has.
   */
  inherit(value) {
    if (this.mode !== "off" || this.batch) return this.snapshot();
    this.remember(value);
    const cells = C.unpackCells(value?.lightning?.cells);
    if (cells.length) this.batch = { id: `${this.now()}-${this.batches += 1}`, cells };
    return this.snapshot();
  }
  /** The window closes. The service goes on alone when that was asked for. */
  release(value) {
    // A window that was silent for too long and then closes may have moved to another place since.
    if (this.mode === "background") this.end(String(this.now()));
    this.settings = readWatchSettings(value); this.remember(value);
    this.track = new Map(C.unpackCells(value?.track).map((cell) => [cell.id, cell]));
    this.takeOver();
    return this.snapshot();
  }
  stop() {
    this.stopAsking(); this.clearTimer(this.timer); this.track.clear();
    this.keeper = this.batch = this.settings = this.timer = this.closest = this.announced.alerted = null; this.coverage = new C.LightningCoverage(); this.mode = "off";
  }

  remember(value) {
    if (this.batch && value?.received === this.batch.id) this.batch = null;
    const { alerted, notified, lastAlertAt, lastStormAt } = value ?? {}, now = this.now();
    this.announced = C.mergeAnnounced(this.announced, {
      alerted: typeof alerted?.place === "string" ? { place: alerted.place.slice(0, 100), files: strings(alerted.files, 150, 60) } : null,
      notified: strings(notified, C.HazardAlerts.MAX_NOTIFIED, 400), lastAlertAt: finite(lastAlertAt, 0, now) ? lastAlertAt : 0, lastStormAt: finite(lastStormAt, 0, now) ? lastStormAt : 0,
    });
    this.closest = readClosest(value?.closest, now);
    this.coverage.merge(value?.coverage, now);
  }
  schedule() { this.clearTimer(this.timer); this.timer = this.setTimer(() => { try { this.tick(); } catch (error) { this.guard("round", () => { throw error; }); this.schedule(); } }, TICK_MS); this.timer?.unref?.(); }
  tick() {
    this.clock?.refresh();
    if (this.mode === "window" && this.awake() > this.leaseUntil) this.takeOver();
    // A warning can end between two checks.
    if (this.mode === "background") {
      if (!this.feed) this.guard("lightning", () => this.startLightning());
      this.guard("archive", () => this.keeper.tidy(this.now())); this.guard("warnings", () => this.hazards.refresh()); this.guard("outlook", () => this.look());
    }
    if (this.mode === "off") this.timer = null; else this.schedule();
  }

  takeOver() {
    const { place, radiusMiles, keepWatching } = this.settings, now = this.now();
    if (!place || !keepWatching) { const batch = this.batch; this.stop(); this.batch = batch; return; }
    // "Offline" until the satellites can be asked.
    this.mode = "background"; this.status = { state: this.settings.lightning ? "offline" : "paused", gaps: false };
    // The window may have missed the end of its last minutes, so those are read again and it keeps the fuller count.
    const slot = (time) => Math.floor(time / C.LIGHTNING_SLOT_MS) * C.LIGHTNING_SLOT_MS;
    this.keeper = new C.LightningKeeper({ from: slot(now - OVERLAP_MS), shared: slot(now), cells: this.batch?.cells });
    this.batch = null; this.unchecked.take();
    this.hazards = C.HazardAlerts.create({
      sources: this.sources, now: this.now, setTimer: (task, ms) => this.setTimer(() => this.guard("warnings", task), ms), clearTimer: this.clearTimer, getLocation: () => place, getSettings: () => this.settings.hazardAlerts,
      storage: { getItem: () => JSON.stringify(this.announced.notified), setItem: (_key, value) => { this.announced.notified = JSON.parse(value); } },
      // One that is not shown is not remembered either, so the window can still show it.
      notify: (match) => this.settings.notifications && this.show(match),
    });
    this.schedule();
    this.guard("lightning", () => this.startLightning());
    this.guard("warnings", () => this.hazards.start()); this.guard("outlook", () => this.look());
  }
  /** Apart from the other parts, and tried again each round: they go on when this one cannot start. */
  startLightning() {
    const { place, lightning } = this.settings;
    this.satellites = this.providers({ now: this.now });
    this.feed = C.createLightningFeed({
      providers: this.satellites, setTimer: this.setTimer, clearTimer: this.clearTimer,
      wanted: () => C.homeSatellites(place),
      // The feed counts a fault here as a failed answer, asks again later and says so on the card.
      onLightning: (news) => { try { this.receive(news); } catch (error) { this.guard("lightning", () => { throw error; }); throw error; } },
      onStatus: ({ watching, failed, stopped, waiting, gaps }) => { this.status = { state: watching.length && failed.length === watching.length ? "offline" : stopped.length ? "stopped" : waiting.length === watching.length ? "starting" : "watching", gaps: gaps.length + failed.length > 0 }; },
    });
    // Lightning that was paused in the window stays paused.
    if (lightning) { this.status = { state: "starting", gaps: false }; this.feed.start(); }
  }
  /** What was asked for, or looked at, with the wrong time gets another turn. */
  clockCorrected() {
    const held = this.unchecked.take();
    if (this.mode !== "background" || !this.settings.lightning) return;
    for (const [satellite, records] of held) this.guard("lightning", () => this.announce(satellite, records));
    this.feed?.start();
  }
  /** Is anything on its way? Storms from the lightning that is here already, rain from the radar every ten minutes. */
  look() {
    const { place, radiusMiles, notifications, hazardAlerts, rainOutlook } = this.settings, now = this.now(), keeper = this.keeper;
    this.storm = this.settings.lightning ? C.stormOutlook({ cells: this.recentCells(now), place, radiusMiles, now }) : null;
    const before = this.announced.lastStormAt;
    if (notifications && hazardAlerts.storms && C.stormAlertDue(this.storm, before, now)) {
      this.announced.lastStormAt = now;
      this.tell({ kind: "storm", ...C.stormAlertText(this.storm) }, () => { if (this.announced.lastStormAt === now) this.announced.lastStormAt = before; });
    }
    if (!rainOutlook || !this.rain || this.awake() - this.rainAskedAt < C.RAIN_CHECK_MS) return;
    this.rainAskedAt = this.awake();
    // An answer that arrives after this watch has ended can be for another place.
    Promise.resolve(this.rain.check(place)).catch(() => ({ result: null, reason: "unavailable" })).then((answer) => { if (this.keeper === keeper) this.rainAnswer = C.nextRain(this.rainAnswer, answer); });
  }
  /** What this watch has counted, with the lightning from before it began: that says how the storms move, and is kept apart from the counts. */
  recentCells(now) {
    const cells = new Map(C.stormHistory([...this.track.values()], this.settings.place, now).map((cell) => [cell.id, cell]));
    this.track = new Map(cells);
    for (const cell of this.keeper.recent(now)) { const before = cells.get(cell.id); if (!before || cell.flashes >= before.flashes) cells.set(cell.id, cell); }
    return [...cells.values()];
  }
  show(message) {
    const sent = new Promise((done) => done(this.notify(message))).catch(() => false);
    this.pending.add(sent); sent.then(() => this.pending.delete(sent));
    return sent;
  }
  /** One that could not be shown is taken back, so it is tried again. */
  tell(message, takeBack) { this.show(message).then((shown) => { if (shown === false) takeBack(); }); }
  /** Waits for alerts that are on their way to the screen, so the window that opens hears whether they were shown. */
  async settle() { if (this.pending.size) await Promise.race([Promise.all(this.pending), new Promise((done) => this.setTimer(done, 2000))]); }
  stopAsking() {
    this.feed?.stop(); this.hazards?.stop();
    for (const satellite of this.satellites) satellite.cancel?.();
    this.feed = this.hazards = this.storm = this.rainAnswer = null; this.satellites = []; this.rainAskedAt = -Infinity;
  }
  end(id) {
    this.stopAsking(); this.keeper.tidy(this.now());
    this.batch = this.keeper.cells.size ? { id: `${id}-${this.batches += 1}`, cells: [...this.keeper.cells.values()] } : null;
    this.keeper = null;
  }

  receive({ provider, records, since, until, unbroken, complete }) {
    const { place, radiusMiles } = this.settings, now = this.now(), satellite = provider.satellite.id;
    this.keeper.add({ records, since, complete }, satellite); this.coverage.heard(satellite, now, until, unbroken);
    // Meteosat's first answer goes back an hour, further than the counts of this watch.
    if (complete) for (const cell of C.stormHistory(records, place, now)) if (!this.keeper.cells.has(cell.id)) this.track.set(cell.id, cell);
    this.keeper.tidy(now);
    this.unchecked.keep(satellite, records.filter((record) => C.milesBetween(place, record) <= radiusMiles), this.clock);
    this.announce(satellite, records);
  }
  /** One alert for the nearest new lightning. */
  announce(satellite, records) {
    const { place, radiusMiles, notifications } = this.settings, now = this.now();
    if (!notifications) return;
    const before = this.announced.lastAlertAt, looked = this.announced.alerted;
    const { nearest, miles, alerted } = C.nearestNewLightning({ satellite, records, place, radiusMiles, alerted: this.announced.alerted, now });
    this.announced.alerted = alerted;
    if (!nearest || !C.lightningAlertDue(nearest, before, now)) return;
    this.announced.lastAlertAt = now;
    // One that could not be shown starts no pause: the next lightning is announced at once.
    this.tell({ kind: "lightning", ...C.lightningAlertText(nearest, miles, { place, now }) }, () => { if (this.announced.lastAlertAt === now) Object.assign(this.announced, { lastAlertAt: before, alerted: looked }); });
  }

  /** All lightning this watch knows of. Meteosat's first answer goes further back than its counts. */
  seen(now) { return [...this.track.values(), ...this.keeper.recent(now)]; }
  /** What the bar icon warns of, as the window would say it. Null also means "nothing yet" while the first files arrive. */
  alert() {
    if (this.mode !== "background") return null;
    const { place, radiusMiles } = this.settings, now = this.now();
    if (now - C.lightningNear(this.seen(now), place, radiusMiles, now).seenAt < NEARBY_ALERT_MS) return { kind: "lightning", title: `Lightning within ${radiusMiles} miles` };
    const match = this.hazards.state.matches[0];
    return match ? { kind: match.kind, title: match.title } : null;
  }
  get starting() { return this.mode === "background" && this.status.state === "starting"; }
  glance() {
    if (this.mode !== "background") return null;
    const { place, radiusMiles } = this.settings, now = this.now(), seen = C.lightningNear(this.seen(now), place, radiusMiles, now).closest, known = readClosest(this.closest, now);
    return C.glanceLines({
      place, radiusMiles, now, storm: this.storm?.line, rain: C.rainStatus(this.rainAnswer, now, { time: deviceTime }), hazards: this.hazards.state.matches, hazardStatus: this.hazards.state.status,
      lightning: { covered: C.homeSatellites(place).size > 0, ...this.status, since: this.coverage.since(C.homeSatellites(place), now), closest: known && !(seen?.miles <= known.miles) ? known : seen },
    });
  }
}
