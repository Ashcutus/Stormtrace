(() => {
  "use strict";
  const C = globalThis.StormtraceCore ||= {};
  // The boxes are what the warning map shows. Country outlines say which sources to ask about a place.
  // BEGIN WARNING REGIONS JSON
  const regions = [
    {"id": "metoffice-warnings-esri", "group": "uk", "name": "United Kingdom", "bounds": [[-6.15, 49.5, 2.5, 55], [-6.6, 49.8, -6.1, 50.1], [-9, 55, 0, 61.5], [-8.5, 53.95, -5.3, 55.6]]},
    {"id": "nws-warnings", "group": "us", "name": "United States", "bounds": [[-126, 24, -81, 42.2], [-125, 41.5, -94, 49.5], [-95, 41, -82, 49], [-82, 41, -65.5, 43.4], [-77, 43, -65.5, 48], [-82, 23, -65.5, 42], [-180, 50, -129, 72], [169, 50, 180, 56], [-163, 17, -153, 24], [-68.5, 16, -63, 20], [142, 11, 148, 22], [-173, -16, -167, -10]]},
    {"id": "eccc-warnings", "group": "canada", "name": "Canada", "bounds": [[-142, 48.8, -52, 84], [-133, 47.5, -122, 49.5], [-84, 41.6, -75, 48.8], [-76, 44, -50, 48.8], [-62, 45, -48, 61], [-65, 42.5, -58, 48]]},
    {"id": "meteoalarm-austria", "group": "europe", "name": "Austria", "bounds": [[9, 46, 17.5, 49.4]]},
    {"id": "meteoalarm-belgium", "group": "europe", "name": "Belgium", "bounds": [[2.3, 49.45, 6.5, 51.65]]},
    {"id": "meteoalarm-bosnia-herzegovina", "group": "europe", "name": "Bosnia and Herzegovina", "bounds": [[15.6, 42.4, 20, 45.4]]},
    {"id": "meteoalarm-bulgaria", "group": "europe", "name": "Bulgaria", "bounds": [[22, 41, 29, 44.5]]},
    {"id": "meteoalarm-croatia", "group": "europe", "name": "Croatia", "bounds": [[13, 42, 19.7, 47]]},
    {"id": "meteoalarm-cyprus", "group": "europe", "name": "Cyprus", "bounds": [[31.7, 34, 35.4, 36]]},
    {"id": "meteoalarm-czechia", "group": "europe", "name": "Czechia", "bounds": [[11.8, 48.4, 19.1, 51.2]]},
    {"id": "meteoalarm-denmark", "group": "europe", "name": "Denmark", "bounds": [[7.5, 54.4, 15.5, 58]]},
    {"id": "meteoalarm-estonia", "group": "europe", "name": "Estonia", "bounds": [[21, 57.3, 28.5, 60]]},
    {"id": "meteoalarm-finland", "group": "europe", "name": "Finland", "bounds": [[19, 59, 32, 70.6]]},
    {"id": "meteoalarm-france", "group": "europe", "name": "France", "bounds": [[-6, 41, 9.6, 51.3]]},
    {"id": "meteoalarm-germany", "group": "europe", "name": "Germany", "bounds": [[5.7, 47.1, 15.3, 55.4]]},
    {"id": "meteoalarm-greece", "group": "europe", "name": "Greece", "bounds": [[19, 34.4, 30, 42]]},
    {"id": "meteoalarm-hungary", "group": "europe", "name": "Hungary", "bounds": [[15.8, 45.5, 23.1, 48.8]]},
    {"id": "meteoalarm-iceland", "group": "europe", "name": "Iceland", "bounds": [[-26, 62.8, -12.5, 67.5]]},
    {"id": "meteoalarm-ireland", "group": "europe", "name": "Ireland", "bounds": [[-12, 50.5, -5.97, 55.65]]},
    {"id": "meteoalarm-israel", "group": "europe", "name": "Israel", "bounds": [[33.8, 29.3, 36, 33.5]]},
    {"id": "meteoalarm-italy", "group": "europe", "name": "Italy", "bounds": [[6.3, 35.3, 19.1, 47.3]]},
    {"id": "meteoalarm-latvia", "group": "europe", "name": "Latvia", "bounds": [[20.5, 55.6, 28.5, 58.2]]},
    {"id": "meteoalarm-lithuania", "group": "europe", "name": "Lithuania", "bounds": [[20.5, 53.8, 27, 56.5]]},
    {"id": "meteoalarm-luxembourg", "group": "europe", "name": "Luxembourg", "bounds": [[5.65, 49.4, 6.6, 50.3]]},
    {"id": "meteoalarm-malta", "group": "europe", "name": "Malta", "bounds": [[13.7, 35.5, 14.9, 36.3]]},
    {"id": "meteoalarm-moldova", "group": "europe", "name": "Moldova", "bounds": [[26.5, 45.3, 30.4, 48.6]]},
    {"id": "meteoalarm-montenegro", "group": "europe", "name": "Montenegro", "bounds": [[18.2, 41.7, 20.5, 43.8]]},
    {"id": "meteoalarm-netherlands", "group": "europe", "name": "Netherlands", "bounds": [[2.8, 50.6, 7.4, 54]]},
    {"id": "meteoalarm-norway", "group": "europe", "name": "Norway", "bounds": [[3, 57, 32, 72], [8, 74, 36, 81.5], [-10, 70, -7, 72]]},
    {"id": "meteoalarm-poland", "group": "europe", "name": "Poland", "bounds": [[13.8, 48.8, 24.4, 55.2]]},
    {"id": "meteoalarm-portugal", "group": "europe", "name": "Portugal", "bounds": [[-10, 36.5, -6, 42.3], [-32, 36, -24, 40.5], [-18, 29.5, -15, 34]]},
    {"id": "meteoalarm-republic-of-north-macedonia", "group": "europe", "name": "North Macedonia", "bounds": [[20.3, 40.8, 23.2, 42.5]]},
    {"id": "meteoalarm-romania", "group": "europe", "name": "Romania", "bounds": [[20, 43.5, 30.5, 48.4]]},
    {"id": "meteoalarm-serbia", "group": "europe", "name": "Serbia", "bounds": [[18.7, 42, 23.2, 46.3]]},
    {"id": "meteoalarm-slovakia", "group": "europe", "name": "Slovakia", "bounds": [[16.7, 47.5, 22.8, 49.8]]},
    {"id": "meteoalarm-slovenia", "group": "europe", "name": "Slovenia", "bounds": [[13.3, 45.3, 16.8, 47]]},
    {"id": "meteoalarm-spain", "group": "europe", "name": "Spain", "bounds": [[-10, 35.5, 5, 44.3], [-19, 27, -12.5, 30]]},
    {"id": "meteoalarm-sweden", "group": "europe", "name": "Sweden", "bounds": [[10.4, 55, 24.6, 69.5]]},
    {"id": "meteoalarm-switzerland", "group": "europe", "name": "Switzerland", "bounds": [[5.8, 45.7, 10.6, 48]]},
    {"id": "meteoalarm-ukraine", "group": "europe", "name": "Ukraine", "bounds": [[22, 44, 41, 52.5]]}
  ];
  // END WARNING REGIONS JSON
  const WARNING_REGIONS = Object.freeze(regions.map(({ bounds, ...region }) =>
    Object.freeze({ ...region, bounds: Object.freeze(bounds.map(Object.freeze)) })));
  // The outlines are simplified, and weather does not stop at a border or a beach.
  const REACH_KM = 20, KM_PER_DEGREE = 111.2;
  let decoded = null, nearest = {};
  function outlines() {
    return decoded ||= Object.entries(C.WARNING_OUTLINES).map(([id, texts]) => ({ id, rings: texts.map((text) => {
      const points = []; let at = 0, x = 0, y = 0;
      const step = () => { let value = 0, shift = 0, part; do { part = text.charCodeAt(at++) - 63; value |= (part & 31) << shift; shift += 5; } while (part >= 32); return value & 1 ? ~(value >> 1) : value >> 1; };
      while (at < text.length) { x += step(); y += step(); points.push([x / 100, y / 100]); }
      return points;
    }) }));
  }
  /** Kilometres to a country, 0 inside it. Flat-earth arithmetic is exact enough at this distance. */
  function distanceTo(rings, lat, lon) {
    const scale = Math.cos(lat * Math.PI / 180), reach = REACH_KM / KM_PER_DEGREE;
    let inside = false, best = Infinity;
    for (const ring of rings) for (let i = 1; i < ring.length; i++) {
      let ax = ring[i - 1][0] - lon, bx = ring[i][0] - lon;
      const ay = ring[i - 1][1] - lat, by = ring[i][1] - lat;
      if (ay > 0 !== by > 0 && 0 < ax + (bx - ax) * ay / (ay - by)) inside = !inside;
      if (Math.min(ay, by) > reach || Math.max(ay, by) < -reach) continue;
      // Both sides of the date line are next to each other. No outline crosses it.
      const wrap = bx > 180 ? -360 : bx < -180 ? 360 : 0;
      ax += wrap; bx += wrap;
      const dx = (bx - ax) * scale, dy = by - ay, t = Math.max(0, Math.min(1, -(ax * scale * dx + ay * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(ax * scale + t * dx, ay + t * dy) * KM_PER_DEGREE);
    }
    return inside ? 0 : best;
  }
  const FLOOD_REACH_KM = 5;
  /** The countries near a place with their distance in kilometres, its own first. */
  function near(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return [];
    const key = `${lat},${lon}`;
    if (nearest.key !== key) nearest = { key, found: outlines().map(({ id, rings }) => ({ id, km: distanceTo(rings, lat, lon) })).filter(({ km }) => km <= REACH_KM).sort((a, b) => a.km - b.km) };
    return nearest.found;
  }
  /** The official sources for a place: its own country first, then any within reach. */
  const warningSourcesFor = (lat, lon) => near(lat, lon).filter(({ id }) => id !== "england").map(({ id }) => id);
  /** The flood warnings are England's alone. */
  const floodsCover = (lat, lon) => near(lat, lon).some(({ id, km }) => id === "england" && km <= FLOOD_REACH_KM);
  Object.assign(C, { WARNING_REGIONS, warningSourcesFor, floodsCover });
})();
