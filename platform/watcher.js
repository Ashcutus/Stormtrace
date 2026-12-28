import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import C from "../core/index.js";
import "../providers/satellite-lightning.js";
import { decodePng } from "./png.js";

const MINUTE = 60000, LEASE_MS = 2.5 * MINUTE, TICK_MS = 30000, OVERLAP_MS = 15 * MINUTE, NEARBY_ALERT_MS = 10 * MINUTE;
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
    hazardAlerts: C.HazardAlerts.readSettings(v.hazardAlerts),
  };
}

/** The satellites, read without a browser: jsfive for the GOES files and our own PNG reader for Meteosat's pictures. */
export function createLightningProviders({ root, fetch: fetcher, now, log = () => {} } = {}) {
  const reader = vm.createContext({ console, TextDecoder });
  vm.runInContext(readFileSync(resolve(root, "vendor/jsfive/hdf5.js"), "utf8"), reader);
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
 */
export class Watcher {
  constructor({ providers, sources, notify, now = Date.now, setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) }) {
    Object.assign(this, { providers, sources, notify, now, setTimer, clearTimer });
    this.mode = "off"; this.settings = null; this.leaseUntil = 0; this.lastTick = 0; this.timer = null;
    this.alerted = null; this.notified = []; this.lastAlertAt = 0;
    this.keeper = null; this.batch = null; this.batches = 0; this.status = null; this.feed = null; this.hazards = null;
  }
  snapshot() { return { supported: true, mode: this.mode }; }

  /** The window is open and does the watching itself. It gets what was seen while it was closed until it says it has it. */
  hold(value, id = String(this.now())) {
    this.settings = readWatchSettings(value);
    const ended = this.mode === "background";
    if (ended) this.end(id); else this.remember(value);
    this.mode = "window"; this.leaseUntil = this.now() + LEASE_MS;
    this.schedule();
    if (this.batch && value?.received === this.batch.id) this.batch = null;
    return {
      ...this.snapshot(),
      ...(ended || this.batch ? { alerted: this.alerted, notified: this.notified, lastAlertAt: this.lastAlertAt } : {}),
      ...(this.batch ? { lightning: { id: this.batch.id, cells: C.packCells(this.batch.cells) } } : {}),
    };
  }
  /** The window closes. The service goes on alone when that was asked for. */
  release(value) {
    this.settings = readWatchSettings(value);
    if (this.batch && value?.received === this.batch.id) this.batch = null;
    if (this.mode !== "background") { this.remember(value); this.takeOver(); }
    return this.snapshot();
  }
  stop() {
    this.feed?.stop(); this.hazards?.stop(); this.clearTimer(this.timer);
    this.feed = this.hazards = this.keeper = this.batch = this.settings = this.timer = null; this.mode = "off";
  }

  remember(value) {
    if (value?.alerted && typeof value.alerted.place === "string") this.alerted = { place: value.alerted.place.slice(0, 100), files: strings(value.alerted.files, 150, 60) };
    if (Array.isArray(value?.notified)) this.notified = strings(value.notified, C.HazardAlerts.MAX_NOTIFIED, 400);
    if (finite(value?.lastAlertAt, 0, this.now())) this.lastAlertAt = value.lastAlertAt;
  }
  schedule() { this.clearTimer(this.timer); this.lastTick = this.now(); this.timer = this.setTimer(() => this.tick(), TICK_MS); this.timer?.unref?.(); }
  tick() {
    // After the computer slept the window needs a moment to answer again.
    if (this.now() - this.lastTick > 3 * TICK_MS) this.leaseUntil = this.now() + LEASE_MS;
    if (this.mode === "window" && this.now() > this.leaseUntil) this.takeOver();
    if (this.mode === "background") this.keeper.tidy(this.now());
    if (this.mode === "off") this.timer = null; else this.schedule();
  }

  takeOver() {
    const { place, keepWatching } = this.settings;
    if (!place || !keepWatching) { const batch = this.batch; this.stop(); this.batch = batch; return; }
    this.mode = "background"; this.status = { state: this.settings.lightning ? "starting" : "paused" };
    // The window may have missed the end of its last minutes, so those are read again and it keeps the fuller count.
    const slot = (time) => Math.floor(time / C.LIGHTNING_SLOT_MS) * C.LIGHTNING_SLOT_MS;
    this.keeper = new C.LightningKeeper({ from: slot(this.now() - OVERLAP_MS), shared: slot(this.now()), cells: this.batch?.cells });
    this.batch = null;
    for (const provider of this.providers) provider.restart();
    this.feed = C.createLightningFeed({
      providers: this.providers, setTimer: this.setTimer, clearTimer: this.clearTimer,
      wanted: () => C.satellitesNear(place, this.settings.radiusMiles),
      onLightning: (news) => this.receive(news),
      onStatus: ({ watching, failed, waiting }) => { this.status = { state: watching.length && failed.length === watching.length ? "offline" : waiting.length === watching.length ? "starting" : "watching" }; },
    });
    this.hazards = C.HazardAlerts.create({
      sources: this.sources, now: this.now, setTimer: this.setTimer, clearTimer: this.clearTimer, getLocation: () => place, getSettings: () => this.settings.hazardAlerts,
      storage: { getItem: () => JSON.stringify(this.notified), setItem: (_key, value) => { this.notified = JSON.parse(value); } },
      // One that is not shown is not remembered either, so the window can still show it.
      notify: (match) => { if (!this.settings.notifications) return false; this.notify(match); return true; },
    });
    // Lightning that was paused in the window stays paused.
    if (this.settings.lightning) this.feed.start();
    this.hazards.start(); this.schedule();
  }
  end(id) {
    this.feed.stop(); this.hazards.stop(); this.keeper.tidy(this.now());
    this.batch = this.keeper.cells.size ? { id: `${id}-${this.batches += 1}`, cells: [...this.keeper.cells.values()] } : null;
    this.feed = this.hazards = this.keeper = null;
  }

  receive({ provider, records, since, complete }) {
    if (this.mode !== "background") return;
    const { place, radiusMiles, notifications } = this.settings, now = this.now(), satellite = provider.satellite.id;
    this.keeper.add({ records, since, complete }, satellite);
    this.keeper.tidy(now);
    if (!notifications) return;
    const { nearest, miles, alerted } = C.nearestNewLightning({ satellite, records, place, radiusMiles, alerted: this.alerted, now });
    this.alerted = alerted;
    if (!nearest || !C.lightningAlertDue(nearest, this.lastAlertAt, now)) return;
    this.lastAlertAt = now;
    this.notify({ kind: "lightning", ...C.lightningAlertText(nearest, miles, { place, now }) });
  }

  /** What the bar icon warns of, as the window would say it. Null also means "nothing yet" while the first files arrive. */
  alert() {
    if (this.mode !== "background") return null;
    const { place, radiusMiles } = this.settings, now = this.now();
    if (now - C.lightningNear(this.keeper.recent(now), place, radiusMiles, now).seenAt < NEARBY_ALERT_MS) return { kind: "lightning", title: `Lightning within ${radiusMiles} miles` };
    const match = this.hazards.state.matches[0];
    return match ? { kind: match.kind, title: match.title } : null;
  }
  get starting() { return this.mode === "background" && this.status.state === "starting"; }
  glance() {
    if (this.mode !== "background") return null;
    const { place, radiusMiles } = this.settings, now = this.now();
    return C.glanceLines({
      place, radiusMiles, now, hazards: this.hazards.state.matches, hazardStatus: this.hazards.state.status,
      lightning: { covered: C.satellitesNear(place, radiusMiles).size > 0, state: this.status.state, closest: C.lightningNear(this.keeper.recent(now), place, radiusMiles, now).closest },
    });
  }
}
