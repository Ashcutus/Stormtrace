(() => {
  "use strict";
  // What it takes to watch one place, shared by the open window and the background watcher.
  const C = globalThis.StormtraceCore ||= {};
  const KM_PER_MILE = 1.609344, MINUTE = 60000, HOUR = 60 * MINUTE;
  const POINTS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  const DETAIL_MS = 75 * MINUTE, KEEP_MS = 24 * HOUR, MAX_CELLS = 90000, CLOSEST_LIMIT_MILES = 100;
  const COOLDOWN_MS = 2 * MINUTE, CLOCK_SKEW_MS = 30000;
  const radians = (degrees) => degrees * Math.PI / 180;

  const milesBetween = (a, b) => { const km = C.distanceKm([a.lon, a.lat], [b.lon, b.lat]); return km === null ? Infinity : km / KM_PER_MILE; };
  /** Degrees clockwise from north, looking from one place to another. */
  function bearing(from, to) {
    const width = radians(to.lon - from.lon), a = radians(from.lat), b = radians(to.lat);
    return (Math.atan2(Math.sin(width) * Math.cos(b), Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(width)) * 180 / Math.PI + 360) % 360;
  }
  const compass = (degrees) => POINTS[Math.round(((degrees % 360) + 360) % 360 / 45) % 8];
  const minutesAgo = (time, now) => { const minutes = Math.max(0, Math.round((now - time) / MINUTE)); return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`; };
  const milesText = (miles) => miles < 1 ? "Less than a mile" : Math.round(miles) === 1 ? "1 mile" : `${Math.round(miles).toLocaleString("en-GB")} miles`;

  /** The satellites that see the whole alert circle, which can reach into the area of the next one. */
  function satellitesNear({ lat, lon }, radiusMiles) {
    const height = radiusMiles / 69, width = Math.min(180, height / Math.max(0.01, Math.cos(radians(lat))));
    return C.satellitesInView({ south: lat - height, north: lat + height, west: lon - width, east: lon + width }, 4);
  }

  /** The satellites that watch a saved place: as far as the card speaks of, whatever the alert radius. */
  const homeSatellites = (place) => satellitesNear(place, CLOSEST_LIMIT_MILES);

  /** Meteosat's pictures cover five minutes and arrive some minutes later, so its lightning is older when it is first seen. */
  const alertMaxAge = (satellite) => satellite === "meteosat" ? 20 * MINUTE : satellite ? 3 * MINUTE : 2 * MINUTE;

  /**
   * The nearest new lightning inside the circle, if any. After a restart the last minutes are downloaded again, so the files
   * that were already looked at for this place are remembered in `alerted`.
   */
  function nearestNewLightning({ satellite, records, place, radiusMiles, alerted, now, distance = (record) => milesBetween(place, record) }) {
    const key = [place.lat, place.lon, radiusMiles].join(), oldest = now - alertMaxAge(satellite), newest = now + CLOCK_SKEW_MS;
    const memory = alerted?.place === key && Array.isArray(alerted.files) ? alerted : { place: key, files: [] };
    const before = new Set(memory.files), files = new Set();
    let nearest = null, miles = radiusMiles;
    for (const record of records) {
      const seen = record.latest ?? record.time;
      if (seen < oldest || seen > newest) continue;
      const away = distance(record), file = `${satellite}:${record.provenance?.observedAt}`;
      if (away > radiusMiles || before.has(file)) continue;
      files.add(file);
      if (away <= miles) { nearest = record; miles = away; }
    }
    return { nearest, miles, alerted: files.size ? { place: key, files: [...memory.files, ...files].slice(-150) } : memory };
  }

  /**
   * Lightning near the place that came before this computer's clock was checked. With a wrong clock it looks too old or
   * still to come, so it is kept and looked at again once the clock has been put right.
   */
  class UncheckedLightning {
    constructor() { this.held = []; }
    keep(satellite, records, clock) { this.held = !clock || clock.known ? [] : [...this.held, ...records.map((record) => ({ satellite, record }))].slice(-500); }
    /** What was kept, by satellite, and forgets it. */
    take() {
      const satellites = new Map();
      for (const { satellite, record } of this.held) satellites.set(satellite, [...(satellites.get(satellite) || []), record]);
      this.held = []; return satellites;
    }
  }

  function lightningAlertText(record, miles, { place, now, region = "" }) {
    const where = region || `to the ${compass(bearing(place, record))}`;
    return {
      title: "Lightning inside your alert radius",
      body: `${miles < 1 || !record.satellite ? milesText(miles) : `About ${milesText(miles)}`} away · ${where} · ${record.satellite === "meteosat" ? "seen" : "detected"} ${minutesAgo(record.latest ?? record.time, now)}`,
    };
  }

  /** Whether an alert may go out now: the lightning is fresh, its time is the satellite's own, and the last alert was a while ago. */
  function lightningAlertDue(record, lastAlertAt, now) {
    const age = now - (record.latest ?? record.time);
    return Number.isFinite(record.time) && age >= -CLOCK_SKEW_MS && age <= alertMaxAge(record.satellite) && Number.isFinite(record.provenance?.observedAt)
      && !record.provenance.transformations?.includes("time-inferred-from-fetch") && Math.abs(now - lastAlertAt) >= COOLDOWN_MS;
  }

  const DELAY = Object.fromEntries(C.LIGHTNING_SATELLITES.map(({ id, delay }) => [id, delay]));
  /** The closest lightning of the past hour, and when lightning inside the circle could last be seen from here. */
  function lightningNear(cells, place, radiusMiles, now) {
    let closest = null, seenAt = 0;
    for (const cell of cells) {
      // Meteosat's lightning is older when it arrives.
      const at = cell.latest ?? cell.time, seen = at + (DELAY[cell.satellite] ?? 0);
      if (seen < now - HOUR) continue;
      const miles = milesBetween(place, cell);
      if (miles <= radiusMiles && seen > seenAt) seenAt = seen;
      if (!closest || miles < closest.miles) closest = { miles, at, lat: cell.lat, lon: cell.lon };
    }
    if (closest) closest = { miles: closest.miles, at: closest.at, direction: compass(bearing(place, closest)) };
    return { closest, seenAt };
  }

  const slotOf = (record) => Math.floor(record.time / C.LIGHTNING_SLOT_MS) * C.LIGHTNING_SLOT_MS;
  /** Two parts of one storm cell: all their flashes, at the middle of them. */
  function joinParts(a, b) {
    const flashes = a.flashes + b.flashes;
    return { ...a, flashes, time: Math.min(a.time, b.time), latest: Math.max(a.latest, b.latest), lat: (a.lat * a.flashes + b.lat * b.flashes) / flashes, lon: (a.lon * a.flashes + b.lon * b.flashes) / flashes };
  }
  /**
   * Lightning seen while the window is closed, for the archive in the window. Only five-minute slots from `from` on are kept.
   * The window may hold those up to `shared` itself, so they stay as they are for it to compare; later ones join hourly
   * cells once they are old, exactly as they do in the window.
   */
  class LightningKeeper {
    constructor({ from = 0, shared = from, cells = [] } = {}) { this.from = from; this.shared = shared; this.cells = new Map(cells.map((cell) => [cell.id, cell])); this.counted = new Map(); }
    add({ records, since = null, complete = false }, satellite) {
      // Files are read again from `since` on. That count starts from nothing next to the one already held, and the fuller of
      // the two has seen everything the other has: a file that is missing this time takes nothing away.
      if (since !== null) for (const [id, cell] of this.counted) if (cell.satellite === satellite) this.counted.delete(id);
      for (const { id, satellite: from, time, latest, lat, lon, flashes } of complete ? records : C.groupFlashes(records)) {
        const cell = { id, satellite: from, time, latest, lat, lon, flashes };
        if (slotOf(cell) < this.from) continue;
        const before = this.counted.get(id), counted = before && !complete ? joinParts(before, cell) : cell, known = this.cells.get(id);
        this.counted.set(id, counted);
        if (!known || counted.flashes >= known.flashes) this.cells.set(id, counted);
      }
    }
    tidy(now) {
      const older = [];
      for (const [id, cell] of this.counted) if (cell.latest < now - DETAIL_MS) this.counted.delete(id);
      for (const cell of this.cells.values()) {
        if (cell.latest < now - KEEP_MS) this.cells.delete(cell.id);
        else if (C.isRecentCell(cell) && cell.time < now - DETAIL_MS && slotOf(cell) > this.shared) older.push(cell);
      }
      for (const cell of older) this.cells.delete(cell.id);
      for (const cell of C.mergeOlderCells(older)) { const known = this.cells.get(cell.id); this.cells.set(cell.id, known ? joinParts(known, cell) : cell); }
      if (this.cells.size > MAX_CELLS) for (const cell of [...this.cells.values()].sort((a, b) => a.latest - b.latest).slice(0, this.cells.size - MAX_CELLS)) this.cells.delete(cell.id);
    }
    recent(now, age = DETAIL_MS) { return [...this.cells.values()].filter((cell) => C.isRecentCell(cell) && cell.latest >= now - age); }
  }
  // Rows keep a day of lightning small on its way between the service and the window.
  const packCells = (cells) => [...cells].map(({ id, satellite, time, latest, lat, lon, flashes }) => [id, satellite, time, latest, Math.round(lat * 1000) / 1000, Math.round(lon * 1000) / 1000, flashes]);
  const CELL_ID = /^(?:cell|hour):(goes18|goes19|meteosat):\d{12,14}:-?\d{1,4}:-?\d{1,4}$/;
  function unpackCells(rows) {
    if (!Array.isArray(rows) || rows.length > MAX_CELLS) return [];
    return rows.flatMap((row) => {
      if (!Array.isArray(row)) return [];
      const [id, satellite, time, latest, lat, lon, flashes] = row;
      if (typeof id !== "string" || CELL_ID.exec(id)?.[1] !== satellite || ![time, latest, lat, lon, flashes].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || latest < time || flashes < 1) return [];
      return [{ id, satellite, time, latest, lat, lon, flashes }];
    });
  }

  // Named as narrowly as they are checked: a yellow warning, or a flood in Wales, is not looked for.
  const HAZARD_NAMES = { warning: "severe weather warnings", flood: "England flood warnings", earthquake: "earthquakes" };
  /** Whose warnings were read, for example "Met Office" or "MeteoAlarm Austria, Germany". */
  function warningAuthorities(ids = []) {
    const regions = ids.map((id) => C.WARNING_REGIONS.find((region) => region.id === id)).filter(Boolean), europe = regions.filter((region) => region.group === "europe");
    return [...regions.filter((region) => region.group !== "europe").map((region) => C.getSource(region.id).authority), ...(europe.length ? [`MeteoAlarm ${europe.map((region) => region.name).join(", ")}`] : [])].join(", ");
  }
  function hazardName(kind, status) {
    if (kind !== "warning" || !status.sources) return HAZARD_NAMES[kind];
    return `${status.sources.every((id) => id.startsWith("metoffice")) ? "amber and red" : "severe"} weather warnings (${warningAuthorities(status.sources)})`;
  }
  const HAZARD_KINDS = { warning: "weather warnings", flood: "flood warnings" };
  /**
   * The lines of the card under the bar icon. The window writes them while it is open and the background watcher while it is
   * closed, so both read the same.
   */
  function glanceLines({ place, radiusMiles, lightning, storm = null, rain = null, hazards = [], hazardStatus = {}, now }) {
    if (!place) return [{ id: "place", title: "No location set", detail: "Open Stormtrace and set your location to watch for lightning and warnings.", urgent: false }];
    const lines = [], closest = lightning.closest;
    for (const { kind, title, body } of hazards.slice(0, 3)) lines.push({ id: kind, title, detail: body, urgent: kind !== "earthquake" });
    const more = hazards.slice(3), others = [...new Set(more.map(({ title }) => title))];
    if (more.length) lines.push({ id: more[0].kind, title: `${more.length} more ${more.length === 1 ? "alert" : "alerts"} for you`, detail: `${others.slice(0, 2).join(", ")}${others.length > 2 ? " and others" : ""}. Open Stormtrace to see them all.`, urgent: more.some(({ kind }) => kind !== "earthquake") });
    if (storm) lines.push({ id: "storm", ...storm });
    if (!lightning.covered) lines.push({ id: "lightning", title: "No lightning coverage here", detail: "No free lightning satellite watches this area.", urgent: false });
    else if (lightning.state === "paused") lines.push({ id: "lightning", title: "Lightning is paused", detail: "Resume it in Stormtrace.", urgent: false });
    else if (lightning.state === "offline") lines.push({ id: "lightning", title: "Lightning is unavailable", detail: "The satellites could not be reached. Stormtrace keeps trying.", urgent: false });
    else if (closest && closest.miles <= CLOSEST_LIMIT_MILES && lightning.state !== "starting") lines.push({ id: "lightning", title: `Lightning ${milesText(closest.miles).toLowerCase()} away, ${closest.direction}`, detail: `Closest in the past hour, ${now - closest.at >= HOUR ? "about an hour ago" : minutesAgo(closest.at, now)}${lightning.state === "stopped" ? ". The satellite has sent nothing new since" : ""}`, urgent: closest.miles <= radiusMiles });
    else if (lightning.state === "stopped") lines.push({ id: "lightning", title: "No new lightning data", detail: "The satellite has stopped sending. Stormtrace keeps checking.", urgent: false });
    else if (lightning.state === "starting" || !closest && !Number.isFinite(lightning.since)) lines.push({ id: "lightning", title: "Checking for lightning", detail: "Loading the last few minutes.", urgent: false });
    else {
      // Only the time that was really watched.
      const minutes = Math.max(1, Math.round((now - lightning.since) / 60000));
      lines.push({ id: "lightning", title: "No lightning nearby", detail: `None seen within ${CLOSEST_LIMIT_MILES} miles in the past ${minutes >= 60 ? "hour" : minutes === 1 ? "minute" : `${minutes} minutes`}${lightning.gaps ? ". Some satellite data is missing" : ""}`, urgent: false });
    }
    if (rain) lines.push({ id: "rain", ...rain });
    const kinds = Object.keys(HAZARD_NAMES).filter((kind) => hazardStatus[kind]);
    const quiet = kinds.filter((kind) => !hazards.some((match) => match.kind === kind));
    const list = (names, word = "and") => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;
    const uncovered = quiet.filter((kind) => hazardStatus[kind].uncovered), failed = kinds.filter((kind) => hazardStatus[kind].error);
    const partly = quiet.filter((kind) => !hazardStatus[kind].error && hazardStatus[kind].unchecked);
    const clear = quiet.filter((kind) => !hazardStatus[kind].error && !hazardStatus[kind].unchecked && hazardStatus[kind].checkedAt);
    const unplaced = hazardStatus.warning?.unplaced, unreadable = clear.reduce((sum, kind) => sum + (hazardStatus[kind].unreadable || 0), 0);
    if (clear.length) lines.push({ id: "clear", title: `No ${hazards.length ? "other " : ""}hazard alerts ${unplaced || unreadable ? "found " : ""}for you`, detail: `Checked ${list(clear.map((kind) => hazardName(kind, hazardStatus[kind])))} ${minutesAgo(Math.min(...clear.map((kind) => hazardStatus[kind].checkedAt)), now)}${unplaced ? `. ${unplaced} severe ${unplaced === 1 ? "warning has" : "warnings have"} no usable map area` : ""}${unreadable ? `. ${unreadable} ${unreadable === 1 ? "entry" : "entries"} could not be read` : ""}`, urgent: false });
    if (partly.length) lines.push({ id: "failed", title: `Still checking ${list(partly.map((kind) => hazardName(kind, hazardStatus[kind])))}`, detail: `${partly.reduce((sum, kind) => sum + hazardStatus[kind].unchecked, 0)} areas to go`, urgent: false });
    if (failed.length) lines.push({ id: "failed", title: `Could not check ${list(failed.map((kind) => hazardName(kind, hazardStatus[kind])))}`, detail: "Stormtrace keeps trying. Check the official source.", urgent: false });
    if (uncovered.length) lines.push({ id: "failed", title: `No ${list(uncovered.map((kind) => HAZARD_KINDS[kind]), "or")} from Stormtrace here`, detail: "It has no official source for this place. Check your national weather service.", urgent: false });
    return lines;
  }

  /** How far back a satellite's lightning is read when it starts, or starts again after a break. */
  const LOOK_BACK_MS = { goes19: 15 * MINUTE, goes18: 15 * MINUTE, meteosat: 55 * MINUTE };
  /**
   * From when each satellite's lightning is known without a break. A computer that slept or was offline for longer than the
   * satellite reads back has missed something, and nobody may call that time quiet. The window and the service pass it on.
   */
  class LightningCoverage {
    constructor(value, now) {
      this.spans = new Map(Object.keys(LOOK_BACK_MS).filter((id) => {
        const span = value?.[id]; return Array.isArray(span) && span.length === 2 && span.every(Number.isFinite) && span[0] <= span[1] && span[1] <= now;
      }).map((id) => [id, [...value[id]]]));
    }
    /**
     * `until` is the satellite's newest data: one that still answers but sends nothing new does not watch any more. What
     * was read can have a hole in it as well; `unbroken` then says from when on it has none.
     */
    heard(id, now, until = now, unbroken = null) {
      const span = this.spans.get(id), back = LOOK_BACK_MS[id];
      if (!back || C.satelliteSilent(id, until, now)) return;
      if (span && now >= span[1] && now - span[1] <= back) span[1] = now; else this.spans.set(id, [now - back, now]);
      if (Number.isFinite(unbroken)) { const kept = this.spans.get(id); kept[0] = Math.min(now, Math.max(kept[0], unbroken)); }
    }
    /** Joins what the window and the service know. Spans that do not touch have a break between them, so only the later counts. */
    merge(value, now) {
      for (const [id, span] of new LightningCoverage(value, now).spans) {
        const own = this.spans.get(id), [first, second] = !own || own[0] > span[0] ? [span, own] : [own, span];
        this.spans.set(id, !second || second[0] <= first[1] ? [first[0], Math.max(first[1], second?.[1] ?? 0)] : second);
      }
      return this;
    }
    /** Null while one of them has yet to answer, or has not answered for too long. */
    since(ids, now) {
      const spans = [...ids].map((id) => this.spans.get(id));
      return spans.length && spans.every((span, index) => span && now - span[1] <= LOOK_BACK_MS[[...ids][index]]) ? Math.max(...spans.map((span) => span[0])) : null;
    }
    toJSON() { return Object.fromEntries(this.spans); }
  }
  /** What two watchers announced, together. Forgetting nothing means that nothing is said twice. */
  function mergeAnnounced(a, b) {
    const same = a.alerted && b.alerted && a.alerted.place === b.alerted.place, join = (x, y, limit) => [...new Set([...(x || []), ...(y || [])])].slice(-limit);
    return {
      alerted: same ? { place: b.alerted.place, files: join(a.alerted.files, b.alerted.files, 150) } : b.alerted || a.alerted || null,
      notified: join(a.notified, b.notified, C.HazardAlerts.MAX_NOTIFIED), lastAlertAt: Math.max(a.lastAlertAt || 0, b.lastAlertAt || 0), lastStormAt: Math.max(a.lastStormAt || 0, b.lastStormAt || 0),
    };
  }
  Object.assign(C, { LightningCoverage, mergeAnnounced, COMPASS_POINTS: POINTS, milesBetween, bearing, compass, minutesAgo, milesText, satellitesNear, homeSatellites, alertMaxAge, nearestNewLightning, UncheckedLightning, lightningAlertDue, lightningAlertText, lightningNear, LightningKeeper, joinParts, packCells, unpackCells, warningAuthorities, glanceLines });
})();
