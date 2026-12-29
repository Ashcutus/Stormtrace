(() => {
  "use strict";
  const C = globalThis.StormtraceCore ||= {};
  // Satellites see far more lightning than a day's archive can hold as single points, so flashes are kept as storm cells:
  // small and short while they are recent, larger once they are only history.
  const RECENT = { degrees: 0.2, slot: 5 * 60000 };
  const OLDER = { degrees: 0.5, slot: 60 * 60000 };
  // `silentAfter`: new files come every 20 seconds, new pictures every five minutes and some minutes late. Without any for
  // this long the satellite has stopped, and that is no quiet sky.
  // `reach` is the distance from the point below the satellite, in degrees of arc, that it still sees well.
  const SATELLITES = Object.freeze([
    Object.freeze({ id: "goes18", provider: "goes-glm", name: "GOES-18", longitude: -137, reach: 54, delay: 60000, silentAfter: 5 * 60000 }),
    Object.freeze({ id: "goes19", provider: "goes-glm", name: "GOES-19", longitude: -75.2, reach: 54, delay: 60000, silentAfter: 5 * 60000 }),
    Object.freeze({ id: "meteosat", provider: "meteosat-li", name: "Meteosat", longitude: 0, reach: 66, delay: 10 * 60000, silentAfter: 25 * 60000 }),
  ]);
  const radians = (degrees) => degrees * Math.PI / 180;
  /** The satellite that watches a place, or null where none does. Each place has one, so nothing is counted twice. */
  function lightningSatellite(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) return null;
    let best = null, nearest = Infinity;
    for (const satellite of SATELLITES) {
      const arc = Math.acos(Math.max(-1, Math.min(1, Math.cos(radians(lat)) * Math.cos(radians(lon - satellite.longitude))))) * 180 / Math.PI;
      if (arc <= satellite.reach && arc < nearest) { best = satellite; nearest = arc; }
    }
    return best;
  }
  /** Whether the newest data, of `until`, is so old that the satellite must have stopped sending. */
  function satelliteSilent(id, until, now) {
    const satellite = SATELLITES.find((item) => item.id === id);
    return Boolean(satellite) && !(Number.isFinite(until) && now - until <= satellite.silentAfter);
  }
  /** Which satellites a map view needs. */
  function satellitesInView({ south, north, west, east }, steps = 12) {
    const found = new Set(), width = Math.min(360, east - west);
    for (let y = 0; y <= steps; y += 1) for (let x = 0; x <= steps; x += 1) {
      const satellite = lightningSatellite(Math.max(-90, south) + (Math.min(90, north) - Math.max(-90, south)) * y / steps, west + width * x / steps);
      if (satellite) found.add(satellite.id);
    }
    return found;
  }
  function gather(records, prefix, { degrees, slot }) {
    const cells = new Map();
    for (const record of records) {
      const count = record.flashes || 1, start = Math.floor(record.time / slot) * slot;
      const id = `${prefix}:${record.satellite}:${start}:${Math.floor(record.lat / degrees)}:${Math.floor(record.lon / degrees)}`;
      const cell = cells.get(id);
      if (!cell) { cells.set(id, { ...record, id, flashes: count, latest: record.latest ?? record.time, latTotal: record.lat * count, lonTotal: record.lon * count }); continue; }
      cell.flashes += count; cell.latTotal += record.lat * count; cell.lonTotal += record.lon * count;
      cell.time = Math.min(cell.time, record.time); cell.latest = Math.max(cell.latest, record.latest ?? record.time);
    }
    return [...cells.values()].map(({ latTotal, lonTotal, ...cell }) => ({ ...cell, lat: latTotal / cell.flashes, lon: lonTotal / cell.flashes }));
  }
  /** Single flashes to recent storm cells. */
  const groupFlashes = (flashes) => gather(flashes, "cell", RECENT);
  /** Recent storm cells to the larger, hourly ones the archive keeps. */
  const mergeOlderCells = (cells) => gather(cells, "hour", OLDER);
  const isRecentCell = (record) => typeof record?.id === "string" && record.id.startsWith("cell:");
  const cellSettled = (record, now) => now >= (Math.floor(record.time / RECENT.slot) + 1) * RECENT.slot + 60000;
  Object.assign(C, { LIGHTNING_SATELLITES: SATELLITES, LIGHTNING_SLOT_MS: RECENT.slot, LIGHTNING_CELL_DEGREES: RECENT.degrees, lightningSatellite, satelliteSilent, satellitesInView, groupFlashes, mergeOlderCells, isRecentCell, cellSettled });
})();
