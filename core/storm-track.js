(() => {
  "use strict";
  // Where storms are going, estimated from satellite lightning alone: no wind, no radar. Storms also grow, die and form anew,
  // which no motion foretells, so the odds used here were fitted to what real lightning did in the 90 minutes after.
  const C = globalThis.StormtraceCore ||= {};
  const MINUTE = 60000, HOUR = 60 * MINUTE, SLOT = C.LIGHTNING_SLOT_MS, KM_PER_MILE = 1.609344, KM_PER_DEGREE = 111.195;
  const AHEAD_MS = 90 * MINUTE, FAR_MILES = 150, TALK_MILES = 30, STALE_MS = 30 * MINUTE;
  // A storm is the lightning of the satellite's last ten minutes, linked cell to cell; long lines are cut into parts that can move differently.
  const NOW_MS = 10 * MINUTE, HISTORY_MS = 50 * MINUTE, LINK_KM = 32, PART_KM = 60;
  // Motion: pairs of cells 10 to 30 minutes apart vote. Shorter gaps only show the steps of the grid.
  const LAGS = [2, 3, 4, 5, 6], TOP_KMH = 130, STEP_KMH = 10, HALF = TOP_KMH / STEP_KMH, SIDE = 2 * HALF + 1, SIZE = SIDE * SIDE;
  const TILE_KM = 50, NEAR_KM = 60, CELL_ERROR_KM = 9, REGION_KM = 150, REACH_KM = 420;
  const EVIDENCE = 10, USUAL_KMH = 80, DRIFT_KMH = 15;
  const radians = (degrees) => degrees * Math.PI / 180, wrap = (degrees) => ((degrees + 540) % 360 + 360) % 360 - 180;
  /** A cell's flashes are spread over its time; Meteosat's over the five minutes of the picture. */
  const middle = (cell) => (cell.time + cell.latest) / 2;
  const usable = (cell, now) => C.isRecentCell(cell) && cell.latest <= now + SLOT && cell.latest >= cell.time && cell.flashes > 0 && Number.isFinite(cell.lat) && Number.isFinite(cell.lon);

  /** The speeds and directions looked at, as east and north in km/h. */
  const SPEEDS = Array.from({ length: SIZE }, (_, at) => ({ at, east: (at % SIDE - HALF) * STEP_KMH, north: (Math.floor(at / SIDE) - HALF) * STEP_KMH }))
    .filter(({ east, north }) => Math.hypot(east, north) <= TOP_KMH).map((speed) => ({ ...speed, unusual: (speed.east ** 2 + speed.north ** 2) / (2 * USUAL_KMH * USUAL_KMH) }));
  function bell(sigma) { const reach = Math.ceil(2 * sigma), weights = []; for (let i = -reach; i <= reach; i += 1) weights.push(Math.exp(-i * i / (2 * sigma * sigma))); return { reach, weights }; }
  // The same error in place is a larger error in speed over a shorter time.
  const LAG_BELLS = LAGS.map((lag) => bell(CELL_ERROR_KM / (lag * SLOT / HOUR) / STEP_KMH)), DRIFT_BELL = bell(DRIFT_KMH / STEP_KMH);
  function blur(grid, { reach, weights }) {
    const rows = new Float32Array(SIZE), out = new Float32Array(SIZE);
    for (let y = 0; y < SIDE; y += 1) for (let x = 0; x < SIDE; x += 1) {
      const value = grid[y * SIDE + x];
      if (value) for (let i = Math.max(-reach, -x), last = Math.min(reach, SIDE - 1 - x); i <= last; i += 1) rows[y * SIDE + x + i] += value * weights[i + reach];
    }
    for (let y = 0; y < SIDE; y += 1) for (let i = Math.max(-reach, -y), last = Math.min(reach, SIDE - 1 - y); i <= last; i += 1) {
      const weight = weights[i + reach], from = y * SIDE, to = (y + i) * SIDE;
      for (let x = 0; x < SIDE; x += 1) out[to + x] += rows[from + x] * weight;
    }
    return out;
  }

  /** Up to when each satellite has reported. Satellites differ in delay, so each has its own "now". */
  function lastReports(cells) {
    const last = new Map();
    for (const { satellite, latest } of cells) if (!(last.get(satellite) >= latest)) last.set(satellite, latest);
    return last;
  }
  /** East and north from one point to another in km, true enough for the few hundred that matter here. */
  const eastKm = (from, to) => { const width = to.lon - from.lon; return (width > 180 ? width - 360 : width < -180 ? width + 360 : width) * KM_PER_DEGREE * (from.narrow + to.narrow) / 2; };
  const northKm = (from, to) => (to.lat - from.lat) * KM_PER_DEGREE;
  const spot = (lat, lon) => ({ lat, lon, narrow: Math.max(0.01, Math.cos(radians(lat))) });
  /** The point that lies some km east and north of another. */
  const offset = (from, x, y) => { const lat = from.lat + y / KM_PER_DEGREE; return spot(lat, wrap(from.lon + x / KM_PER_DEGREE / Math.max(0.01, Math.cos(radians((from.lat + lat) / 2))))); };
  /** The cells of the last 50 minutes, everywhere or around one place. */
  function readPoints(cells, last, centre = null, reachKm = Infinity) {
    const points = [], band = reachKm / KM_PER_DEGREE;
    for (const cell of cells) {
      const until = last.get(cell.satellite), at = middle(cell);
      if (!(at >= until - HISTORY_MS) || centre && Math.abs(cell.lat - centre.lat) > band) continue;
      const point = { cell, lat: cell.lat, lon: cell.lon, narrow: Math.max(0.01, Math.cos(radians(cell.lat))), at, slot: Math.floor(cell.time / SLOT), weight: Math.sqrt(cell.flashes), current: cell.latest > until - NOW_MS, until };
      if (!centre || Math.hypot(eastKm(centre, point), northKm(centre, point)) <= reachKm) points.push(point);
    }
    return points;
  }
  /** Rows of boxes at least `size` km wide around the whole globe, so that the neighbours of a point are in the boxes next to its own. */
  function inBoxes(points, size) {
    const boxes = new Map(), height = size / KM_PER_DEGREE, columns = new Map();
    const across = (row) => { let count = columns.get(row); if (!count) columns.set(row, count = Math.max(1, Math.floor(360 * Math.max(0.01, Math.min(Math.cos(radians(row * height)), Math.cos(radians((row + 1) * height)))) / height))); return count; };
    for (const point of points) { const row = Math.floor(point.lat / height), key = row * 8192 + Math.floor((point.lon + 180) / 360 * across(row)) % across(row), list = boxes.get(key); if (list) list.push(point); else boxes.set(key, [point]); }
    return (point, visit) => {
      const row = Math.floor(point.lat / height);
      for (let r = row - 1; r <= row + 1; r += 1) {
        const count = across(r), column = Math.floor((point.lon + 180) / 360 * count);
        for (let c = count < 3 ? 0 : column - 1, end = count < 3 ? count - 1 : column + 1; c <= end; c += 1) { const list = boxes.get(r * 8192 + (c + count) % count); if (list) for (const other of list) visit(other); }
      }
    };
  }
  /** Storms as linked cells, strongest first. */
  function gatherStorms(points) {
    const current = points.filter((point) => point.current).sort((a, b) => b.cell.flashes - a.cell.flashes || (a.cell.id < b.cell.id ? -1 : 1)), around = inBoxes(current, LINK_KM), used = new Set(), storms = [];
    const within = (from, to, km) => Math.hypot(eastKm(from, to), northKm(from, to)) <= km;
    for (const seed of current) {
      if (used.has(seed)) continue;
      const parts = [seed]; used.add(seed);
      for (let index = 0; index < parts.length; index += 1) around(parts[index], (to) => { if (!used.has(to) && within(parts[index], to, LINK_KM) && within(seed, to, PART_KM)) { used.add(to); parts.push(to); } });
      let weight = 0, x = 0, y = 0, flashes = 0;
      for (const part of parts) { weight += part.weight; x += eastKm(seed, part) * part.weight; y += northKm(seed, part) * part.weight; flashes += part.cell.flashes; }
      storms.push({ seed, parts, ...offset(seed, x / weight, y / weight), flashes, observedAt: parts.reduce((latest, part) => Math.max(latest, part.cell.latest), 0) });
    }
    return storms;
  }

  /** Every pair of cells that one storm could have made votes for the speed between them, in the tile halfway. */
  function castVotes(points) {
    const slots = new Map(), tiles = new Map(), reach = TOP_KMH * (LAGS.at(-1) + 1) * SLOT / HOUR, height = TILE_KM / KM_PER_DEGREE;
    for (const point of points) { const list = slots.get(point.slot); if (list) list.push(point); else slots.set(point.slot, [point]); }
    const earlier = new Map([...slots].map(([slot, list]) => [slot, inBoxes(list, reach)]));
    const widths = new Map(), widthOf = (row) => { let width = widths.get(row); if (!width) widths.set(row, width = height / Math.max(0.01, Math.cos(radians((row + 0.5) * height)))); return width; };
    for (const [slot, list] of slots) for (const [index, lag] of LAGS.entries()) {
      const before = earlier.get(slot - lag);
      if (before) for (const to of list) before(to, (from) => {
        const hours = (to.at - from.at) / HOUR, x = eastKm(from, to), east = x / hours, north = northKm(from, to) / hours;
        if (east * east + north * north > TOP_KMH * TOP_KMH) return;
        const row = Math.floor((to.lat + from.lat) / 2 / height), width = widthOf(row), column = Math.floor(wrap(to.lon - x / 2 / KM_PER_DEGREE / to.narrow) / width), key = row * 8192 + column;
        let tile = tiles.get(key);
        if (!tile) tiles.set(key, tile = { ...spot((row + 0.5) * height, wrap((column + 0.5) * width)), pairs: 0, lags: LAGS.map(() => null) });
        tile.pairs += 1;
        (tile.lags[index] ||= new Float32Array(SIZE))[(Math.round(north / STEP_KMH) + HALF) * SIDE + Math.round(east / STEP_KMH) + HALF] += from.weight * to.weight;
      });
    }
    return inBoxes([...tiles.values()], 2 * NEAR_KM);
  }
  /** Gives each storm the odds of every speed and direction: its own votes, steadied by those of the storms around it. */
  function findMotions(points, storms) {
    const tilesAround = castVotes(points), stormsAround = inBoxes(storms, REGION_KM * 2.5);
    for (const storm of storms) {
      const near = [];
      storm.pairs = 0; storm.lags = 0; storm.votes = new Float32Array(SIZE);
      tilesAround(storm, (tile) => { const squared = eastKm(storm, tile) ** 2 + northKm(storm, tile) ** 2; if (squared <= 4 * NEAR_KM * NEAR_KM) { near.push([tile, Math.exp(-squared / (2 * NEAR_KM * NEAR_KM))]); storm.pairs += tile.pairs; } });
      for (const [index] of LAGS.entries()) {
        let sum = null;
        for (const [tile, weight] of near) { const votes = tile.lags[index]; if (!votes) continue; sum ||= new Float32Array(SIZE); for (let at = 0; at < SIZE; at += 1) sum[at] += votes[at] * weight; }
        if (!sum) continue;
        const smooth = blur(sum, LAG_BELLS[index]); let most = 0;
        for (let at = 0; at < SIZE; at += 1) if (smooth[at] > most) most = smooth[at];
        // Each gap counts the same, however many cells there were then.
        for (let at = 0; at < SIZE; at += 1) storm.votes[at] += smooth[at] / most;
        storm.lags += 1;
      }
      if (storm.lags) for (let at = 0; at < SIZE; at += 1) storm.votes[at] /= storm.lags;
    }
    for (const storm of storms) {
      const region = new Float32Array(SIZE); let total = 0;
      stormsAround(storm, (other) => {
        if (other === storm || !other.lags) return;
        const weight = Math.exp(-(eastKm(storm, other) ** 2 + northKm(storm, other) ** 2) / (2 * REGION_KM * REGION_KM)) * other.lags * Math.min(1, other.pairs / 200);
        if (weight < 0.05) return;
        total += weight; for (let at = 0; at < SIZE; at += 1) region[at] += weight * other.votes[at];
      });
      const share = !total ? 0 : storm.lags ? 0.4 * Math.min(1, total / 3) : 1;
      storm.odds = new Float32Array(SIZE);
      let sum = 0, sharp = 0, east = 0, north = 0, squares = 0;
      const own = EVIDENCE * (1 - share), others = total ? EVIDENCE * share / total : 0;
      for (const { at, unusual } of SPEEDS) sum += storm.odds[at] = Math.exp(own * storm.votes[at] + others * region[at] - unusual);
      // The average of all the odds is too slow for a large storm, which overlaps itself at any speed; the likeliest speeds are not.
      for (const speed of SPEEDS) { const odds = storm.odds[speed.at] /= sum, weight = odds * odds * odds; sharp += weight; east += weight * speed.east; north += weight * speed.north; squares += weight * (speed.east * speed.east + speed.north * speed.north); }
      storm.east = east / sharp; storm.north = north / sharp; storm.kmh = Math.hypot(storm.east, storm.north);
      storm.spreadKmh = Math.sqrt(Math.max(0, squares / sharp - storm.kmh ** 2));
    }
    return storms;
  }
  /** More or less lightning than ten minutes before in the same storm, counted over whole slots and along its own path. */
  function findTrend(storm, points) {
    let recent = 0, before = 0;
    for (const point of points) {
      const back = Math.floor(point.until / SLOT) - point.slot;
      if (back < 1 || back > 4) continue;
      const hours = (point.at - point.until) / HOUR;
      if (Math.hypot(eastKm(storm, point) - storm.east * hours, northKm(storm, point) - storm.north * hours) > PART_KM) continue;
      if (back < 3) recent += point.cell.flashes; else before += point.cell.flashes;
    }
    return recent + before < 10 ? "steady" : recent >= before * 1.5 ? "growing" : recent * 1.5 <= before ? "fading" : "steady";
  }
  /** How far a motion can be trusted: enough pairs, and gaps that agree with each other. */
  function trust(storm) {
    if (storm.lags < 3 || storm.pairs < 6) return null;
    let peak = 0; for (const value of storm.votes) if (value > peak) peak = value;
    return storm.pairs >= 60 && peak >= 0.9 && storm.spreadKmh <= 25 ? "good" : storm.pairs >= 20 && peak >= 0.8 ? "fair" : "low";
  }
  const degreesOf = (east, north) => (Math.atan2(east, north) * 180 / Math.PI + 360) % 360;
  function describe(storm, points) {
    const confidence = trust(storm);
    return {
      id: storm.seed.cell.id.replace(/^cell/, "storm"), lat: storm.lat, lon: storm.lon, flashes: storm.flashes, observedAt: storm.observedAt,
      radiusKm: Math.round(storm.parts.reduce((most, part) => Math.max(most, Math.hypot(eastKm(storm, part), northKm(storm, part))), 0) + CELL_ERROR_KM), trend: findTrend(storm, points),
      motion: confidence && { towards: Math.round(degreesOf(storm.east, storm.north)) % 360, kmh: Math.round(storm.kmh), spreadKmh: Math.round(storm.spreadKmh), confidence },
    };
  }
  /** Every storm in the cells. `spreadKmh` is how far the likely speeds lie apart, not a measured error. The ids hold for this answer only: the next one starts afresh from newer lightning. */
  function trackStorms({ cells, now }) {
    const held = cells.filter((cell) => usable(cell, now)), last = lastReports(held), points = readPoints(held, last), around = inBoxes(points, 2 * PART_KM);
    const storms = findMotions(points, gatherStorms(points)).map((storm) => { const near = []; around(storm, (point) => near.push(point)); return describe(storm, near); });
    return { observedAt: last.size ? Math.max(...last.values()) : null, storms: storms.sort((a, b) => b.flashes - a.flashes) };
  }

  // Odds of lightning inside the circle, fitted to real lightning: they rise with the flashes that may be carried in and fall
  // with distance. Of the storms said to be likely about three in four came, of the possible ones about half.
  const ODDS = { start: -0.6, inside: 0.46, far: 0.44 }, SURE = 0.58, LIKELY = 0.5, POSSIBLE = 0.4, DOUBTFUL = 0.3;
  // The nearest storm may leave while others follow it in. With less than this inside later on, three in four circles did clear.
  const CLEARING = 2;
  /** What the storm would bring into the circle over all its likely motions, and when. */
  function carryIn(storm, radiusKm, now) {
    const odds = blur(storm.odds, DRIFT_BELL), parts = storm.path.map(({ x, y, at, weight }) => ({ x, y, weight, squared: x * x + y * y, age: (now - at) / HOUR })), until = AHEAD_MS / HOUR;
    let total = 0, inside = 0, staying = 0; const entries = [], later = 0.75; // Hours from now: is it still here then?
    for (const { at, east, north } of SPEEDS) total += odds[at];
    for (const { at, east, north } of SPEEDS) {
      const share = odds[at] / total, speed = east * east + north * north; let first = Infinity;
      if (share < 0.0005) continue;
      for (const { x, y, weight, squared, age } of parts) {
        let time = 0;
        if ((x + east * (age + later)) ** 2 + (y + north * (age + later)) ** 2 <= radiusKm * radiusKm) staying += share * weight;
        if (squared > radiusKm * radiusKm) {
          const towards = x * east + y * north;
          if (towards >= 0) continue;
          const root = towards * towards - speed * (squared - radiusKm * radiusKm);
          if (root < 0) continue;
          time = (-towards - Math.sqrt(root)) / speed;
          if (time > age + until) continue;
        }
        inside += share * weight; first = Math.min(first, Math.max(0, time - age));
      }
      if (first < Infinity) entries.push([first, share]);
    }
    storm.inside = inside; storm.staying = staying; storm.entries = entries;
  }
  /** Distances from the place to the nearest edge along the likeliest path, every five minutes from now. */
  function pathOf(storm, now) {
    const steps = [];
    for (let ahead = 0; ahead <= AHEAD_MS; ahead += SLOT) {
      let nearest = null;
      for (const part of storm.path) { const hours = (now + ahead - part.at) / HOUR, x = part.x + storm.east * hours, y = part.y + storm.north * hours, km = Math.hypot(x, y); if (!nearest || km < nearest.km) nearest = { x, y, km }; }
      steps.push(nearest);
    }
    return steps;
  }
  function quantile(entries, share) {
    const sorted = [...entries].sort((a, b) => a[0] - b[0]), total = sorted.reduce((sum, entry) => sum + entry[1], 0); let sum = 0;
    for (const [time, weight] of sorted) if ((sum += weight) >= share * total) return time;
    return sorted.at(-1)[0];
  }
  const TURN_KM = 5, WINDOW_SLACK_MS = 5 * MINUTE;
  /**
   * What the storms around a place mean for it: the one most likely to bring lightning into the circle, otherwise the nearest.
   * `miles` and `direction` are where its nearest edge should be now, carried on from when it was seen at `observedAt`.
   * `chance` is the share of such cases in which real lightning came inside within 90 minutes, from whichever storm.
   */
  function approachingStorm({ cells, place, radiusMiles, now }) {
    const held = cells.filter((cell) => usable(cell, now)), last = lastReports(held), radiusKm = radiusMiles * KM_PER_MILE, farKm = FAR_MILES * KM_PER_MILE;
    for (const [satellite, latest] of last) if (now - latest > STALE_MS) last.delete(satellite); // Too old to say where its storms are now.
    const home = spot(place.lat, place.lon), points = readPoints(held, last, home, REACH_KM), all = gatherStorms(points);
    for (const storm of all) { storm.path = storm.parts.map((part) => ({ x: eastKm(home, part), y: northKm(home, part), at: part.at, weight: part.weight })); storm.edge = Math.min(...storm.path.map(({ x, y }) => Math.hypot(x, y))); }
    const storms = all.filter((storm) => storm.edge <= farKm);
    if (!storms.length) return null;
    findMotions(points, all);
    const nearest = storms.reduce((least, storm) => storm.edge < least.edge ? storm : least), here = nearest.edge <= radiusKm;
    let inside = 0, staying = 0;
    for (const storm of storms) { carryIn(storm, radiusKm, now); inside += storm.inside; staying += storm.staying; }
    const chance = 1 / (1 + Math.exp(-(ODDS.start + ODDS.inside * Math.log(0.05 + inside) - ODDS.far * nearest.edge / 50)));
    const storm = here || chance < POSSIBLE ? nearest : storms.reduce((most, other) => other.inside > most.inside ? other : most);
    const trusted = trust(storm), path = pathOf(storm, now), closest = path.reduce((least, step) => step.km < least.km ? step : least);
    const halfHour = path[30 * MINUTE / SLOT], course = path[0].km - closest.km >= TURN_KM ? "nearer" : halfHour.km - path[0].km >= TURN_KM && (!here || staying < CLEARING) ? "away" : "unclear", steady = trusted === "good" || trusted === "fair";
    const state = here ? "here"
      : trusted && course === "nearer" && chance >= POSSIBLE ? "approaching"
      : steady && chance < DOUBTFUL && course === "nearer" && closest.km > radiusKm ? "passing"
      : steady && chance < DOUBTFUL && course === "away" ? "leaving" : "unclear";
    let arrival = null;
    if (state === "approaching") {
      const from = quantile(storm.entries, 0.1) * HOUR - WINDOW_SLACK_MS, to = quantile(storm.entries, 0.9) * HOUR + WINDOW_SLACK_MS;
      arrival = { from: Math.round(now + Math.max(0, from)), to: Math.round(now + Math.min(AHEAD_MS, to)) };
    }
    return {
      state, miles: path[0].km / KM_PER_MILE, direction: C.compass(degreesOf(path[0].x, path[0].y)), towards: trusted && Math.round(degreesOf(storm.east, storm.north)) % 360, mph: trusted && Math.round(storm.kmh / KM_PER_MILE),
      course: steady ? course : "unclear", closestMiles: closest.km / KM_PER_MILE, closestDirection: C.compass(degreesOf(closest.x, closest.y)), arrival, observedAt: storm.observedAt, chance,
      confidence: state === "approaching" ? chance >= SURE ? "good" : chance >= LIKELY ? "fair" : "low" : state === "unclear" ? "low" : trusted ?? "low",
    };
  }

  const fives = (value) => Math.round(value / 5) * 5;
  /** Lightning is placed to about 6 miles, so nearer than that has no direction, and further off only round numbers. */
  function whereText({ state, miles, direction }, radiusMiles) {
    if (miles < 5) return "Within about 5 miles";
    const round = miles < 10 ? Math.round(miles) : fives(miles);
    return `${state !== "here" && round <= radiusMiles ? `About ${C.milesText(radiusMiles)}` : C.milesText(round)} to the ${direction}`;
  }
  function arrivalText({ from, to }, now) {
    const first = Math.max(0, Math.floor((from - now) / (5 * MINUTE)) * 5), last = Math.max(10, Math.ceil((to - now) / (5 * MINUTE)) * 5);
    return first < 5 ? `in the next ${last} minutes` : last - first < 10 ? `in about ${last} minutes` : `in about ${first} to ${last} minutes`;
  }
  /** One line for the small card, or null where there is nothing useful to say. `inside` when lightning was in the circle a little while ago. */
  function stormLine(result, { now, radiusMiles, inside = false }) {
    if (!result) return null;
    const { state, course, confidence } = result, where = whereText(result, radiusMiles), source = `Estimate from lightning ${C.minutesAgo(result.observedAt, now)}.`;
    if (state === "here") return { title: `Storm within ${radiusMiles} miles${course === "nearer" ? ", coming nearer" : course === "away" ? ", moving away" : ""}`, detail: `${where}. ${source}`, urgent: true };
    if (state === "approaching" && confidence !== "low") return { title: "Storm heading your way", detail: `${where}. ${inside ? `Some lightning has already been within ${radiusMiles} miles. More could come` : `Could come within ${radiusMiles} miles`} ${arrivalText(result.arrival, now)}. ${source}`, urgent: result.arrival.from - now <= 30 * MINUTE };
    if (state === "approaching") return { title: "Storm may come your way", detail: `${where}. About an even chance of lightning within ${radiusMiles} miles in the next 90 minutes. ${source}`, urgent: false };
    if (result.miles > radiusMiles + TALK_MILES) return null;
    if (state === "passing") return { title: `Storm may pass to the ${result.closestDirection}`, detail: `${where}. ${source}`, urgent: false };
    if (state === "leaving") return { title: "Storm moving away", detail: `${where}. ${source}`, urgent: false };
    return { title: "Storm nearby, path unclear", detail: `${where}. It may or may not come within ${radiusMiles} miles. ${source}`, urgent: false };
  }
  Object.assign(C, { trackStorms, approachingStorm, stormLine });
})();
