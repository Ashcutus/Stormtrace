(() => {
  "use strict";
  const C = globalThis.StormtraceCore;
  const goesSource = C.getSource("goes-glm"), meteosatSource = C.getSource("meteosat-li");
  const TIMEOUT_MS = 20000, MAX_FILE_BYTES = 6_000_000, BACKFILL_MS = 15 * 60000, OVERLAP_MS = 3 * 60000, HOLE_MS = 2 * 60000, MAX_TRIES = 4;
  /** Files that failed more than once: lightning may be missing from the map. */
  const gaps = (trouble) => [...trouble.values()].filter(({ tries }) => tries > 1).length;
  const satellite = (id) => C.LIGHTNING_SATELLITES.find((item) => item.id === id);

  async function download(fetcher, url, provider, operation, read, cancelled) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS), signal = cancelled && AbortSignal.any ? AbortSignal.any([timeout, cancelled]) : timeout;
    const response = await fetcher(url, { signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
    if (!response.ok) throw C.httpError(response.status, provider, operation, response.headers?.get?.("retry-after"));
    if (Number(response.headers?.get?.("content-length")) > MAX_FILE_BYTES) throw new C.ProviderError("malformed", provider, operation);
    return read(response);
  }

  // ---- NOAA GOES Geostationary Lightning Mapper: one file of flashes every 20 seconds ----
  const GOES_HOSTS = { goes18: "https://noaa-goes18.s3.amazonaws.com", goes19: "https://noaa-goes19.s3.amazonaws.com" };
  const GOES_KEY = /^GLM-L2-LCFA\/\d{4}\/\d{3}\/\d{2}\/OR_GLM-L2-LCFA_G\d{2}_s(\d{4})(\d{3})(\d{2})(\d{2})(\d{2})(\d)_e\d{14}_c\d{14}\.nc$/;
  // Packed times, from the GOES-R product definition: seconds after the start of the file.
  const TIME_SCALE = 0.00038147560553625226, TIME_OFFSET = -5;
  const pad = (value, length) => String(value).padStart(length, "0");
  function goesStart(key) {
    const match = GOES_KEY.exec(key);
    if (!match) return null;
    const [year, day, hour, minute, second, tenth] = match.slice(1).map(Number);
    return Date.UTC(year, 0, day, hour, minute, second, tenth * 100);
  }
  function goesKeyBefore(id, time) {
    const at = new Date(time), day = Math.floor((time - Date.UTC(at.getUTCFullYear(), 0, 1)) / 86400000) + 1;
    const [year, dayOfYear, hour] = [at.getUTCFullYear(), pad(day, 3), pad(at.getUTCHours(), 2)];
    return `GLM-L2-LCFA/${year}/${dayOfYear}/${hour}/OR_GLM-L2-LCFA_G${id.slice(4)}_s${year}${dayOfYear}${hour}${pad(at.getUTCMinutes(), 2)}${pad(at.getUTCSeconds(), 2)}`;
  }
  /** Good flashes in one file that this satellite is the one to report. */
  function normalizeGoesFile(file, key, id, fetchedAt) {
    const start = goesStart(key), column = (name) => file.get(name)?.value;
    const lats = column("flash_lat"), lons = column("flash_lon"), quality = column("flash_quality_flag"), offsets = column("flash_time_offset_of_first_event");
    if (start === null || ![lats, lons, quality, offsets].every((values) => values && values.length === lats.length)) throw new C.ProviderError("malformed", goesSource.id, "flashes");
    const provenance = C.provenance(goesSource, { fetchedAt, upstreamId: key.split("/").pop(), observedAt: start, transformations: ["glm-flash-normalization-v1", "storm-cell-grouping-v1"] });
    const flashes = [];
    for (let index = 0; index < lats.length; index += 1) {
      const lat = lats[index], lon = lons[index];
      if (quality[index] !== 0 || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      if (C.lightningSatellite(lat, lon)?.id !== id) continue;
      const seconds = (offsets[index] & 0xffff) * TIME_SCALE + TIME_OFFSET;
      flashes.push({ id: `${id}:${start}:${index}`, satellite: id, time: Math.round(start + seconds * 1000), lat, lon, flashes: 1, deviation: 10000, provenance });
    }
    return flashes;
  }
  class GoesLightningProvider {
    constructor({ id, fetch: fetcher = (...args) => globalThis.fetch(...args), readFile = (buffer, name) => new globalThis.hdf5.File(buffer, name), now = Date.now, log } = {}) {
      this.id = id; this.satellite = satellite(id); this.source = goesSource; this.interval = 20000;
      this.fetch = fetcher; this.readFile = readFile; this.now = now; this.runner = new C.ProviderRunner(goesSource, { now, log });
      this.newest = ""; this.since = null; this.done = new Set(); this.trouble = new Map(); this.cancelled = new AbortController();
      this.until = null; // The newest file ever read: an archive that still answers can have nothing new for hours.
    }
    /** For good: nothing is asked for any more. */
    cancel() { this.cancelled.abort(); }
    get health() { return this.runner.health; }
    restart() { this.newest = ""; this.since = null; this.done.clear(); this.trouble.clear(); }
    /**
     * Everything not read before. After a gap it starts again from about a quarter of an hour ago; `since` then says from
     * when that is, because some of it may have been counted and saved already. Files can appear out of order and one can
     * fail while the next arrives, so each poll looks back a little and asks again for what is missing.
     */
    async poll() {
      return this.runner.run("flashes", async () => {
        const start = Math.floor((this.now() - BACKFILL_MS) / C.LIGHTNING_SLOT_MS) * C.LIGHTNING_SLOT_MS;
        const again = this.newest <= goesKeyBefore(this.id, start);
        if (again) { this.restart(); this.since = start; }
        for (const key of [...this.done, ...this.trouble.keys()]) if (goesStart(key) < start) { this.done.delete(key); this.trouble.delete(key); }
        const missing = [...this.trouble].filter(([, { over }]) => !over).map(([key]) => goesStart(key));
        const from = again ? start : Math.max(start, Math.min(goesStart(this.newest) - OVERLAP_MS, ...missing));
        const host = GOES_HOSTS[this.id];
        const listing = await download(this.fetch, `${host}/?list-type=2&max-keys=100&prefix=GLM-L2-LCFA/&start-after=${encodeURIComponent(goesKeyBefore(this.id, from))}`, goesSource.id, "list", (response) => response.text(), this.cancelled.signal);
        if (!listing.includes("<ListBucketResult")) throw new C.ProviderError("malformed", goesSource.id, "list");
        const listed = [...listing.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1]).filter((key) => GOES_KEY.test(key)).sort();
        const keys = listed.filter((key) => !this.done.has(key) && !this.trouble.get(key)?.over), records = [];
        let rejectedRecords = 0, problem = null;
        for (let index = 0; index < keys.length; index += 6) {
          const batch = keys.slice(index, index + 6);
          const files = await Promise.allSettled(batch.map((key) => download(this.fetch, `${host}/${key}`, goesSource.id, "flashes", (response) => response.arrayBuffer(), this.cancelled.signal)));
          for (const [position, result] of files.entries()) {
            const key = batch[position], tries = (this.trouble.get(key)?.tries ?? 0) + 1;
            if (result.status === "rejected") { problem ||= result.reason; this.trouble.set(key, { tries, over: false }); continue; }
            try { records.push(...normalizeGoesFile(this.readFile(result.value, key), key, this.id, this.now())); }
            catch { problem ||= new C.ProviderError("malformed", goesSource.id, "flashes"); rejectedRecords += 1; this.trouble.set(key, { tries, over: tries >= MAX_TRIES }); continue; }
            this.done.add(key); this.trouble.delete(key);
            if (key > this.newest) this.newest = key;
            this.until = Math.max(this.until ?? 0, goesStart(key));
          }
          if (files.every((result) => result.status === "rejected")) break; // Nothing gets through just now.
        }
        // Without the latest file and with nothing else new, there is no lightning to speak of.
        if (problem && !records.length && !this.done.has(listed.at(-1))) throw problem;
        // The archive itself can have a hole, for example after the satellite was off for a while.
        const files = [...new Set([...this.done, ...this.trouble.keys(), ...listed])].map(goesStart).sort((a, b) => b - a), end = files.findIndex((time, index) => time - (files[index + 1] ?? start) > HOLE_MS);
        const since = this.since; this.since = null; // Said once, with the first records that get through.
        return { records: records.sort((a, b) => a.time - b.time), rejectedRecords, since, sourceDataTimestamp: this.until, unbroken: end < 0 ? null : files[end], gaps: gaps(this.trouble), complete: false };
      });
    }
  }

  // ---- EUMETSAT Meteosat Lightning Imager: a map of flash areas every five minutes ----
  const METEOSAT_URL = "https://view.eumetsat.int/geoserver/mtg_fd/li_afa/ows?service=WMS&version=1.3.0";
  const FRAME_MS = 5 * 60000, MAX_FRAMES = 12, OLDEST_FRAME_MS = 70 * 60000;
  const VIEW = Object.freeze({ west: -40, south: -66, east: 68, north: 68, degrees: 0.05 });
  // The colours in the pictures, read from the service itself: flashes seen over a spot in five minutes, from 1 to 20 or more.
  const SCALE = [[254, 249, 189], [254, 243, 173], [255, 236, 158], [254, 229, 143], [254, 222, 128], [254, 213, 113], [254, 200, 98], [254, 186, 83], [254, 173, 73], [254, 160, 66], [253, 147, 62], [253, 130, 54], [253, 110, 47], [252, 86, 42], [246, 68, 38], [237, 51, 33], [228, 30, 29], [212, 16, 33], [195, 6, 36], [177, 0, 38]];
  function flashCount(red, green, blue) {
    let best = 1, nearest = Infinity;
    for (const [index, colour] of SCALE.entries()) {
      const distance = (red - colour[0]) ** 2 + (green - colour[1]) ** 2 + (blue - colour[2]) ** 2;
      if (distance < nearest) { nearest = distance; best = index + 1; }
    }
    return best;
  }
  /** Storm cells in one picture. A cell's count is the busiest spot in it, so it is the least that was seen. */
  function normalizeMeteosatFrame({ width, height, data }, frame, fetchedAt, view = VIEW) {
    if (!(width > 0 && height > 0) || data?.length !== width * height * 4) throw new C.ProviderError("malformed", meteosatSource.id, "frame");
    const provenance = C.provenance(meteosatSource, { fetchedAt, upstreamId: new Date(frame).toISOString(), observedAt: frame, transformations: ["li-afa-colour-scale-v1", "storm-cell-grouping-v1"] });
    const size = C.LIGHTNING_CELL_DEGREES, cells = new Map();
    for (let index = 0; index < width * height; index += 1) {
      const at = index * 4;
      if (data[at + 3] < 40) continue;
      const lat = view.north - (Math.floor(index / width) + 0.5) * (view.north - view.south) / height;
      const lon = view.west + (index % width + 0.5) * (view.east - view.west) / width;
      const id = `cell:meteosat:${frame}:${Math.floor(lat / size)}:${Math.floor(lon / size)}`;
      const cell = cells.get(id) || { id, latTotal: 0, lonTotal: 0, spots: 0, flashes: 0 };
      cell.latTotal += lat; cell.lonTotal += lon; cell.spots += 1;
      cell.flashes = Math.max(cell.flashes, flashCount(data[at], data[at + 1], data[at + 2]));
      cells.set(id, cell);
    }
    return [...cells.values()].map(({ latTotal, lonTotal, spots, ...cell }) => ({ ...cell, satellite: "meteosat", lat: latTotal / spots, lon: lonTotal / spots, time: frame, latest: frame + FRAME_MS, deviation: 10000, provenance }))
      .filter((cell) => C.lightningSatellite(cell.lat, cell.lon)?.id === "meteosat");
  }
  class MeteosatLightningProvider {
    constructor({ fetch: fetcher = (...args) => globalThis.fetch(...args), decodeImage, now = Date.now, log } = {}) {
      this.id = "meteosat"; this.satellite = satellite("meteosat"); this.source = meteosatSource; this.interval = 60000;
      this.fetch = fetcher; this.decodeImage = decodeImage; this.now = now; this.done = new Set(); this.trouble = new Map(); this.until = null; this.runner = new C.ProviderRunner(meteosatSource, { now, log }); this.cancelled = new AbortController();
    }
    /** For good: nothing is asked for any more. */
    cancel() { this.cancelled.abort(); }
    get health() { return this.runner.health; }
    restart() { this.done.clear(); this.trouble.clear(); }
    picture(frame) {
      const { west, south, east, north, degrees } = VIEW;
      return download(this.fetch, `${METEOSAT_URL}&request=GetMap&layers=li_afa&styles=&crs=CRS:84&bbox=${west},${south},${east},${north}&width=${Math.round((east - west) / degrees)}&height=${Math.round((north - south) / degrees)}&format=image/png&transparent=true&time=${new Date(frame).toISOString()}`, meteosatSource.id, "frame", async (response) => {
        // Errors arrive as XML with a normal status.
        if (!/^image\/png/i.test(response.headers?.get?.("content-type") || "")) throw new C.ProviderError("malformed", meteosatSource.id, "frame");
        return this.decodeImage(await response.blob());
      }, this.cancelled.signal);
    }
    async poll() {
      return this.runner.run("flashes", async () => {
        const listing = await download(this.fetch, `${METEOSAT_URL}&request=GetCapabilities`, meteosatSource.id, "list", (response) => response.text(), this.cancelled.signal);
        const newest = Date.parse(/<Dimension name="time" default="([^"]+)"/.exec(listing)?.[1] ?? "");
        if (!Number.isFinite(newest) || newest % FRAME_MS || newest > this.now() + FRAME_MS) throw new C.ProviderError("malformed", meteosatSource.id, "list");
        // Older pictures have already been joined into the hourly archive.
        const oldest = Math.max(newest - (MAX_FRAMES - 1) * FRAME_MS, Math.ceil((this.now() - OLDEST_FRAME_MS) / FRAME_MS) * FRAME_MS), records = [], frames = [];
        for (const frame of [...this.done, ...this.trouble.keys()]) if (frame < oldest) { this.done.delete(frame); this.trouble.delete(frame); }
        for (let frame = oldest; frame <= newest; frame += FRAME_MS) if (!this.done.has(frame) && !this.trouble.get(frame)?.over) frames.push(frame);
        let problem = null, arrived = 0;
        for (let index = 0; index < frames.length; index += 4) {
          const batch = frames.slice(index, index + 4);
          // A picture that is missing is asked for again later and does not hold up the ones after it.
          const pictures = await Promise.allSettled(batch.map(async (frame) => normalizeMeteosatFrame(await this.picture(frame), frame, this.now())));
          for (const [position, result] of pictures.entries()) {
            const frame = batch[position], tries = (this.trouble.get(frame)?.tries ?? 0) + 1;
            if (result.status === "rejected") { problem ||= result.reason; this.trouble.set(frame, { tries, over: tries > MAX_TRIES }); continue; }
            records.push(...result.value); this.done.add(frame); this.trouble.delete(frame); arrived += 1; this.until = Math.max(this.until ?? 0, frame + FRAME_MS);
          }
        }
        if (problem && !arrived && !this.done.has(newest)) throw problem;
        // A cell here is the whole of its five minutes, not a part to add to.
        return { records, since: null, sourceDataTimestamp: this.until, gaps: gaps(this.trouble), complete: true };
      });
    }
  }
  Object.assign(C, { GoesLightningProvider, MeteosatLightningProvider, normalizeGoesFile, normalizeMeteosatFrame, goesStart, goesKeyBefore });
})();
