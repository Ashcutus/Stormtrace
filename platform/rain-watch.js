import C from "../core/index.js";
import { decodePng } from "./png.js";

const MINUTE = 60000, FRAMES = 4, GAP_MS = 10 * MINUTE, SPAN_MS = 62 * MINUTE, RANGE_MS = 30 * MINUTE, RANGE_KEEP_MS = 2 * RANGE_MS;
const nothing = (reason, source = null) => ({ result: null, source, reason });

/** The newest picture and up to three older ones, far enough apart to show movement. */
function pickFrames(records) {
  const sorted = records.filter((record) => record?.id && Number.isFinite(record.observedAt) && Array.isArray(record.bounds)).sort((a, b) => b.observedAt - a.observedAt), picked = [];
  for (const record of sorted) if (picked.length < FRAMES && (!picked.length || picked.at(-1).observedAt - record.observedAt >= GAP_MS && sorted[0].observedAt - record.observedAt <= SPAN_MS)) picked.push(record);
  return picked;
}

/**
 * Works out from the radar pictures when rain starts or stops at a place. Pictures are read one after the other and only the
 * surroundings of the place are kept, because a whole picture takes several megabytes. The place never leaves this
 * computer: the providers fetch whole pictures.
 */
export class RainWatch {
  /** providers: radar providers by source id, each with frames() and image(id). */
  constructor({ providers, now = Date.now }) { Object.assign(this, { providers, now }); this.kept = { key: "", grids: new Map() }; this.running = Promise.resolve(); }

  /** { result, source, reason }: reason says why there is no result, and is null when there is one. Never throws. */
  check(place) {
    const key = [place?.lat, place?.lon].join();
    if (this.asked?.key === key) return this.asked.run;
    // Only the newest question still matters: one about a place that was left is not worked out any further.
    const asked = this.asked = { key }, wanted = () => this.asked === asked;
    asked.run = this.running.then(() => wanted() ? this.look(place, wanted) : nothing("superseded")).catch(() => nothing("unavailable")).then((answer) => { if (wanted()) this.asked = null; return answer; });
    return this.running = asked.run;
  }
  async look(place, wanted) {
    const source = C.radarSourceFor(place?.lat, place?.lon), provider = source && this.providers?.[source];
    if (!provider) return nothing("no-source", source);
    let list; try { list = await provider.frames(); } catch (error) { return nothing(error?.code === "configuration" ? "decoder" : "unavailable", source); }
    if (list.missingDependencies?.length) return nothing("decoder", source);
    const frames = pickFrames(list.records ?? []), newest = frames[0], scale = C.rainScale(source, list.legend);
    if (!newest || !scale) return nothing("unavailable", source);
    if (this.now() - newest.observedAt > C.RAIN.stale * MINUTE) return nothing("stale", source);

    const key = [source, place.lat, place.lon].join(); if (this.kept.key !== key) this.kept = { key, grids: new Map(), range: C.radarRange(source), rangeAt: 0 };
    const kept = this.kept; await this.readRange(provider, newest, kept);
    if (newest.coverage && !(this.now() - kept.rangeAt < RANGE_KEEP_MS)) return nothing("unavailable", source);
    if (!C.inRadarRange(kept.range, newest.bounds, place)) return nothing("too-far", source);
    for (const id of kept.grids.keys()) if (!frames.some((frame) => frame.id === id)) kept.grids.delete(id);
    for (const frame of frames) {
      if (kept.grids.has(frame.id)) continue;
      if (!wanted()) return nothing("superseded", source);
      // An older picture may be missing; without the newest there is nothing to say.
      try { kept.grids.set(frame.id, C.rainGrid({ image: decodePng(await provider.image(frame.id)), bounds: frame.bounds, scale, place, range: kept.range, observedAt: frame.observedAt })); }
      catch (error) { if (frame === newest) return nothing(error?.code === "configuration" ? "decoder" : "unavailable", source); }
    }
    if (!kept.grids.get(newest.id).readable) return nothing("unavailable", source);
    const now = this.now(), result = C.rainNowcast({ grids: [...kept.grids.values()], now });
    return result ? { result: { ...result, source, snow: C.mayBeSnow(source, place, now) }, source, reason: null } : nothing("too-far", source);
  }
  /** Canada's source draws where its radars see right now, so an outage does not look like dry weather. */
  async readRange(provider, newest, kept) {
    if (!newest.coverage || this.now() - kept.rangeAt < RANGE_MS) return;
    try {
      const range = C.radarRangeFromHatching(decodePng(await provider.image(`${newest.id}@coverage`)));
      kept.range = range; kept.rangeAt = this.now(); kept.grids.clear();
    } catch { /* The last one stays in use for a while. Without any, a clear picture says nothing. */ }
  }
}
