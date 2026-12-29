(() => {
  "use strict";
  // When rain starts or stops at one place, worked out from the last few radar pictures: find how the rain moves, look
  // back along that way from the place, and say so only when enough of the likely ways agree.
  const C = globalThis.StormtraceCore ||= {};
  const MINUTE = 60000, STEP = 5, EARTH_KM = 6371.0088;
  const radians = (degrees) => degrees * Math.PI / 180, mercator = (lat) => Math.log(Math.tan(Math.PI / 4 + radians(lat) / 2));
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  // Chosen on past radar pictures, not by eye. Rates are in mm/h, distances in km, speeds in km/h, times in minutes.
  const RAIN = {
    wet: 0.2, wetShare: 0.5, // rain counts from here on, and when it covers half of the cells around the place
    near: 75, prior: 0.01, fastest: 130, // the area that sets the motion, and a small preference for slow over fast
    spread: 9, unknownSpread: 35, offset: 2, members: 61, // how far the likely ways fan out
    lifeNear: 100, lifeTimes: 2, lifeMin: 20, lifeMax: 600, // how long a pattern may live
    horizon: 60, wetFor: 10, dryFor: 10, start: 0.55, stop: 0.7, further: 0.2, narrowest: 15, widest: 50, // what it takes to say "likely"
    moderate: 2, heavy: 8, mostWays: 0.7, // what counts as moderate and heavy rain
    stale: 45,
  };

  // --- which pictures ---
  const CANADA = [[-141, 67], [-141, 60.3], [-137.5, 58.9], [-135.4, 59.7], [-130, 56], [-130, 54.8], [-134, 54.5], [-134, 50], [-125.3, 48.45], [-123.5, 48.27], [-123.15, 48.4], [-123.3, 49], [-95.15, 49], [-95.15, 49.38], [-94.6, 48.72], [-93, 48.58], [-91.5, 48.07], [-89.6, 48], [-88.4, 48.3], [-84.9, 46.9], [-84.55, 46.46], [-84.2, 46.52], [-83.6, 46.1], [-82.5, 45.3], [-82.41, 43], [-82.5, 42.6], [-83.02, 42.325], [-83.15, 42.05], [-82.7, 41.68], [-81.3, 42.2], [-78.92, 42.83], [-79.06, 43.1], [-79.1, 43.45], [-78.7, 43.63], [-76.8, 43.63], [-76.3, 44.2], [-75.3, 44.85], [-74.7, 45], [-71.5, 45.01], [-70.9, 45.25], [-70.3, 45.9], [-70, 46.7], [-69.2, 47.45], [-68.3, 47.36], [-67.8, 47.07], [-67.8, 45.7], [-67.45, 45.3], [-67, 44.85], [-66.9, 44.4], [-66, 43], [-52, 43], [-52, 67], [-141, 67]];
  const UNITED_STATES = [[-125.5, 48.5], [-123.3, 49], [-95.15, 49.4], [-82, 47], [-66.8, 47.5], [-66.8, 44.3], [-69.5, 40.5], [-75, 34], [-79.6, 27], [-79.8, 24.4], [-83, 24.3], [-97, 25.9], [-97.45, 25.87], [-99.1, 26.35], [-99.55, 27.5], [-100.6, 28.6], [-101.4, 29.76], [-102.4, 29.78], [-103.15, 28.95], [-104.5, 29.6], [-106.5, 31.77], [-108.2, 31.78], [-108.2, 31.33], [-111.07, 31.33], [-114.8, 32.5], [-117.2, 32.53], [-121, 33], [-125.5, 40], [-125.5, 48.5]];
  // The Channel runs between the UK's radar and the rest of Europe; the Channel Islands lie on the near side.
  const UK_IRELAND = [[-11.5, 51], [-7, 49.4], [-3, 48.95], [-1.96, 48.95], [-1.96, 49.85], [0.3, 50.35], [1.45, 50.98], [2.4, 51.7], [2.4, 53.5], [0.5, 61.3], [-5, 61.3], [-11.5, 56], [-11.5, 51]];
  const inside = (lat, lon, ring) => C.pointInPolygon([lon, lat], { type: "Polygon", coordinates: [ring] });
  const within = (lat, lon, [west, south, east, north]) => lon >= west && lon <= east && lat >= south && lat <= north;
  /** The radar pictures that show a place best, or null where none do. */
  function radarSourceFor(lat, lon) {
    if (![lat, lon].every(Number.isFinite) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    if (inside(lat, lon, UK_IRELAND)) return "metoffice-radar";
    if (within(lat, lon, [-25, 34, 45, 72])) return "opera-radar";
    if (inside(lat, lon, CANADA)) return "eccc-rain";
    if (inside(lat, lon, UNITED_STATES)) return "noaa-conus";
    if (within(lat, lon, [-180, 51, -129, 72])) return "noaa-alaska";
    if (within(lat, lon, [-160.8, 18.7, -154.5, 22.5])) return "noaa-hawaii";
    if (within(lat, lon, [-68, 17.5, -64.3, 18.8])) return "noaa-carib";
    if (within(lat, lon, [144.4, 13, 146.2, 15.5])) return "noaa-guam";
    return null;
  }

  // --- how far the radars see ---
  // The pictures are clear both where it is dry and where no radar looks. These are the usual ranges, read from the
  // sources' own files: lengths of runs out of and in range, over blocks of so many pixels.
  const CODE = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
  const SIZES = { "metoffice-radar": [640, 800], "opera-radar": [1000, 700], "eccc-rain": [1600, 840] };
  const RANGES = {
    "metoffice-radar": [10, "gM8WrEWmIWiLWgOWdWWVWaRWdPWfMWhLWiKWjIWkIWlHWlHWmHWlHWlHWlIWkIWkJWjKWiKWhNWfOWdOWeNWgLWiJWjJWkHWlHWlHWlGWmFWoCWrAWs9Wu7Wv6Ww6Ww5Wx5Wx5Wx5Wy4Wz3Wz3W-2W-3Wz3Wz4Wy5Wx6Ww7Wv9WtCWqGWmGWlHWkIWjJWiLWfNWdQWaSWZUWYVWXWXUC"],
    "opera-radar": [5, "XpWXYcWZYaWaYaWbYUWgYSWiYQWlYOWmYNWnYNWnYMWoYMWoYLWoYMWoYLWoYLWpYKWpYKWpYKWqYJWrYJWrXP6WpWsXNBWmWsXMDWlWsXLFWkWrXLH16WcWrXKRWaWqXLTWYWqXKVWYWpXKVWYWpXKWWWYWoXKWWWYWnXLWXWWWoXKWYWWWpXIWZWWWqXGWaVWsXFWaVWtXDWbUWuXDWbUWvXCWaSWyXCWaPW_XCWZOX1XCJ1EOX2XCJ3AQX2XDI64SX3XDHWdX2XFFWdX4XFDWeX4XHAWfX4XK4WiX4Y4X4Y5X3Y5X3Y6X1Y6X1Xs5CX1XqA9W_XrC8W-XrI3WyXsL1WxXtXGXtXHXtXHXt81G1WtXtP2WrXuP3WqXv21L3WqXwN4WoXxN5WmXzM6WjY0K8WjXz11L6WlXxP1WpXxXEXwXEXvXFXtXHXsXIXsXHXsXIXsXHXtXGXuXEXwXAX-XAX_XAX_X9Y0X9Y1X7Y3X5Y3X5Y4X4Y4X3Y5X326X-X218XzXCXzXCXyXCXzXBX-XAY0X8Y2X5Y4X5Y2X7Y0X8X_WX2WcX_WX3WbXzWb1WbXtWh1G2JXrW-2IXrWl1F4FXrWf252EY8Wf165AY8Wn59Y9WY1D86YAWX3CYPWW58YRV74YTM35YgMYoOYnNYnOYmOP6YHOO8YHNO8YHIT8YIHT8YJFU8YL426WW6Z34zX"],
    "noaa-conus": [8, "0XN1__0yW1Xt1Xs2Xr3Xq4Xo6Xn7Xm8Xl9XkAXkAXjBXiCXiCXiCXiDXhDXhEXgEXfGXeGXdIXcJXaLXXPXUSXQVXOWXXNWYXNWZXLWeXGWlX9Wo2533WvW_WvX0WuX0WuX1OALX2KDLX4IDLX4IDLX4IDLX5GFKK"],
    "noaa-alaska": [12, "gn4X7EWdCCKWYH8MVL4QRO2SPQ1SOWvNWvMWwMWwMWwMWwMWvOWuOWtQWrSWqUWpVWoUWyKW-JW_IW_IW-JWzLWxOWuRWrSH2WXUDGLWY5LKWzHX1DX76et"],
    "eccc-rain": [20, "jm1XF2XE214X99X7AX6BX5BF2WqB8145WpB6526WoB6616WoB5716WoB3HWnA4HWnA3JWo6562CWz52CW-PWsVWmWXR3HWa64311445G91S351848DWe1F38CWv47BWx64BWz53BWz62BWzKWs23KWtPWtPWtE"],
  };
  const ranges = new Map();
  /** The usual range of a source's radars as { columns, rows, cells }, or null when its radars see the whole picture. */
  function radarRange(source) {
    if (!Object.hasOwn(RANGES, source)) return null;
    if (ranges.has(source)) return ranges.get(source);
    const [block, text] = RANGES[source], [width, height] = SIZES[source] ?? [960, 600], columns = width / block, rows = height / block, cells = new Uint8Array(columns * rows);
    for (let i = 0, at = 0, on = 0; i < text.length; i++, on ^= 1) { let run = CODE.indexOf(text[i]); if (run >= 32) run = (run - 32) * 64 + CODE.indexOf(text[++i]); cells.fill(on, at, at += run); }
    const range = { columns, rows, cells }; ranges.set(source, range); return range;
  }
  /** The same from a source's own picture of its range, which is hatched where no radar sees. */
  function radarRangeFromHatching({ width, height, data }, block = 8) {
    const columns = Math.floor(width / block), rows = Math.floor(height / block), cells = new Uint8Array(columns * rows).fill(1);
    for (let y = 0; y < rows * block; y++) for (let x = 0; x < columns * block; x++) if (data[(y * width + x) * 4 + 3] > 24) cells[Math.floor(y / block) * columns + Math.floor(x / block)] = 0;
    return { columns, rows, cells };
  }
  /** Whether radar usually sees a place. */
  function inRadarRange(range, bounds, { lat, lon }) {
    const [west, south, east, north] = bounds, x = (lon - west) / (east - west), y = (mercator(north) - mercator(lat)) / (mercator(north) - mercator(south));
    if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return false;
    return !range || range.cells[Math.floor(y * range.rows) * range.columns + Math.floor(x * range.columns)] === 1;
  }

  // --- colours to rain rates ---
  const hex = (colour) => { const v = parseInt(colour.slice(1), 16); return [v >> 16, v >> 8 & 255, v & 255]; };
  // Read from NOAA's legend and checked against the numbers behind the same picture.
  const NOAA_DBZ = [[-25, "#8d817f"], [-20, "#959053"], [-10, "#d1d3b3"], [0, "#949bb5"], [5, "#6477a8"], [10, "#435e9f"], [15, "#5dabce"], [20, "#52d5a2"], [25, "#0fd617"], [30, "#0b890f"], [35, "#095f09"], [40, "#fadf00"], [45, "#eab42d"], [50, "#feb101"], [50, "#fd0000"], [55, "#a41011"], [60, "#b00000"], [60, "#fefcff"], [65, "#e377fc"], [70, "#fe75ff"], [70, "#aa00fb"], [75, "#5b00d3"]];
  const ECCC_RATES = [[0.1, "#98cbff"], [1, "#0098fe"], [2, "#00fe66"], [4, "#00cb00"], [8, "#009800"], [12, "#006600"], [16, "#fefe00"], [24, "#fecb00"], [32, "#fe9800"], [50, "#fe6600"], [64, "#fe0000"], [100, "#fe0298"], [125, "#9833cb"], [200, "#660098"]];
  // Marshall-Palmer. Echoes below 15 dBZ are mostly drizzle and cloud that never reach the ground.
  const rateOfDbz = (dbz) => dbz < 15 ? 0 : (10 ** (dbz / 10) / 200) ** 0.625;
  /** Turns a picture's colours into mm/h: rate(red, green, blue), NaN for a colour that is not on the scale. Null for an unknown scale. */
  function rainScale(source, legend) {
    const wms = /^noaa-(?!ptype)/.test(source) ? { stops: NOAA_DBZ, rate: rateOfDbz } : source === "eccc-rain" ? { stops: ECCC_RATES, rate: (value) => value } : null;
    if (!wms) {
      if (legend?.unit !== "mm/h" || !Array.isArray(legend.levels) || !legend.levels.length || legend.levels.length !== legend.colours?.length) return null;
      // A colour stands for a band of rates; its middle on a scale of doublings speaks for it.
      const bands = new Map(legend.colours.map((colour, i) => [parseInt(colour.slice(1), 16), Math.sqrt(legend.levels[i] * (legend.levels[i + 1] ?? legend.levels[i] * 2))]));
      return { rate: (r, g, b) => bands.get(r << 16 | g << 8 | b) ?? NaN };
    }
    const stops = wms.stops.map(([value, colour]) => [value, ...hex(colour)]);
    return { rate(r, g, b) {
      let nearest = 200, value = NaN;
      for (let i = 1; i < stops.length; i++) {
        const [v0, r0, g0, b0] = stops[i - 1], [v1, r1, g1, b1] = stops[i], dr = r1 - r0, dg = g1 - g0, db = b1 - b0;
        const along = clamp(((r - r0) * dr + (g - g0) * dg + (b - b0) * db) / (dr * dr + dg * dg + db * db), 0, 1), away = (r0 + along * dr - r) ** 2 + (g0 + along * dg - g) ** 2 + (b0 + along * db - b) ** 2;
        if (away < nearest) { nearest = away; value = v0 + along * (v1 - v0); }
      }
      return wms.rate(value);
    } };
  }

  // --- the surroundings of a place ---
  let table = { key: "" };
  /** The picture pixel under every cell. The frames of one check share it. */
  function pixelsUnder({ width, height }, [west, south, east, north], place, half, cellKm) {
    const key = [width, height, west, south, east, north, place.lat, place.lon, half, cellKm].join(); if (table.key === key) return table.pixels;
    const size = half * 2 + 1, pixels = new Int32Array(size * size), top = mercator(north), tall = top - mercator(south), sin0 = Math.sin(radians(place.lat)), cos0 = Math.cos(radians(place.lat));
    for (let j = 0, i = 0; j < size; j++) for (let k = 0; k < size; k++, i++) {
      const x = (k - half) * cellKm, y = (half - j) * cellKm, far = Math.hypot(x, y), sin = Math.sin(far / EARTH_KM), cos = Math.cos(far / EARTH_KM);
      const lat = far ? Math.asin(cos * sin0 + y * sin * cos0 / far) : radians(place.lat), lon = place.lon + (far ? Math.atan2(x * sin, far * cos0 * cos - y * sin0 * sin) * 180 / Math.PI : 0);
      const px = Math.floor((lon - west) / (east - west) * width), py = Math.floor((top - Math.log(Math.tan(Math.PI / 4 + lat / 2))) / tall * height);
      pixels[i] = px < 0 || py < 0 || px >= width || py >= height ? -1 : py * width + px;
    }
    table = { key, pixels }; return pixels;
  }
  /**
   * The rain around a place as a square of cells in mm/h, north at the top and the place in the middle. NaN means no radar
   * looks there, or the colour is not on the scale; 0 means dry. `range` says where radar sees, as from radarRange().
   */
  function rainGrid({ image, bounds, scale, place, reachKm = 200, cellKm = 0, range = null, observedAt = null }) {
    const { width, height, data } = image, pixelKm = (bounds[2] - bounds[0]) / width * 111.2 * Math.cos(radians(place.lat));
    cellKm ||= pixelKm < 3 ? 2 : 4;
    const half = Math.round(reachKm / cellKm), size = half * 2 + 1, rates = new Float32Array(size * size), pixels = pixelsUnder(image, bounds, place, half, cellKm), known = new Map();
    let coloured = 0, unread = 0;
    for (let i = 0; i < rates.length; i++) {
      const at = pixels[i] * 4;
      if (at < 0) { rates[i] = NaN; continue; }
      const x = pixels[i] % width, y = (pixels[i] - x) / width;
      if (range && !range.cells[Math.floor(y * range.rows / height) * range.columns + Math.floor(x * range.columns / width)]) { rates[i] = NaN; continue; }
      // A trace of opacity is how a picture can mark "no radar" without showing it.
      const alpha = data[at + 3]; if (alpha < 8) { rates[i] = alpha ? NaN : 0; continue; }
      const key = data[at] << 16 | data[at + 1] << 8 | data[at + 2]; let rate = known.get(key);
      if (rate === undefined) known.set(key, rate = scale.rate(data[at], data[at + 1], data[at + 2]));
      rates[i] = rate; coloured++; if (rate !== rate) unread++;
    }
    return { size, cellKm, pixelKm, observedAt, rates, readable: unread <= coloured * 0.05 };
  }

  // --- motion ---
  /** Rates on a scale of doublings, averaged over larger cells. Cells without radar stay out of it. */
  function smaller(grid, factor) {
    const { size, rates } = grid, kept = grid.smaller ??= {}; if (kept[factor]) return kept[factor];
    const log = grid.log ??= rates.map((rate) => rate !== rate ? NaN : rate ? Math.log2(1 + Math.min(rate, 20) * 10) : 0), n = Math.floor(size / factor), field = new Float32Array(n * n), edge = (size - n * factor) >> 1;
    for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
      let sum = 0, count = 0;
      for (let b = 0; b < factor; b++) for (let a = 0; a < factor; a++) { const v = log[(edge + j * factor + b) * size + edge + k * factor + a]; if (v === v) { sum += v; count++; } }
      field[j * n + k] = count * 2 >= factor * factor ? sum / count : NaN;
    }
    return kept[factor] = { n, field };
  }
  /** How much each cell counts in a comparison, and the box outside which none does. */
  function weigh(n, cell, x0, y0, near) {
    const weight = new Float32Array(n * n), mid = (n - 1) / 2, far = near * 2.6, box = (at) => clamp(Math.round(at), 0, n);
    for (let j = 0, i = 0; j < n; j++) for (let k = 0; k < n; k++, i++) { const x = (k - mid) * cell - x0, y = (mid - j) * cell - y0; weight[i] = Math.exp(-(x * x + y * y) / (2 * near * near)); }
    return { weight, left: box(mid + (x0 - far) / cell), right: box(mid + (x0 + far) / cell + 1), top: box(mid - (y0 + far) / cell), bottom: box(mid - (y0 - far) / cell + 1) };
  }
  /** Correlation of the newer picture with the older one moved by so many cells. */
  function likeness(older, newer, n, dx, dy, { weight, left, right, top, bottom }) {
    let w = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let j = Math.max(top, dy), last = Math.min(bottom, n + dy); j < last; j++) for (let k = Math.max(left, dx), end = Math.min(right, n + dx), i = j * n + k, o = (j - dy) * n + k - dx; k < end; k++, i++, o++) {
      const a = older[o], b = newer[i]; if (a !== a || b !== b) continue;
      const v = weight[i]; w += v; sa += v * a; sb += v * b; saa += v * a * a; sbb += v * b * b; sab += v * a * b;
    }
    if (!w) return 0;
    const va = saa - sa * sa / w, vb = sbb - sb * sb / w;
    return va > 1e-6 * w && vb > 1e-6 * w ? (sab - sa * sb / w) / Math.sqrt(va * vb) : 0;
  }
  /** Where the rain is going, in km/h to the east and north, and how long its pattern lives. Null without a clear answer. */
  function rainMotion(grids) {
    const newest = grids.at(-1), cell = newest.cellKm, pairs = [];
    for (const newer of grids.slice(-2)) for (const older of grids) { const gap = (newer.observedAt - older.observedAt) / MINUTE; if (gap >= 10 && gap <= 50) pairs.push({ older, newer, hours: gap / 60, share: Math.min(1, gap / 30) }); }
    if (!pairs.length) return null;
    const total = pairs.reduce((sum, pair) => sum + pair.share, 0);
    function search(factor, centre, range, step, aim, near) {
      const km = cell * factor, { n } = smaller(newest, factor), box = weigh(n, km, aim.x, aim.y, near), found = [];
      for (let y = centre.y - range; y <= centre.y + range; y += step) for (let x = centre.x - range; x <= centre.x + range; x += step) {
        if (Math.hypot(x, y) > RAIN.fastest) continue;
        let sum = 0;
        for (const { older, newer, hours, share } of pairs) sum += share * likeness(smaller(older, factor).field, smaller(newer, factor).field, n, Math.round(x * hours / km), Math.round(-y * hours / km), box);
        found.push({ x, y, score: sum / total - RAIN.prior * (x * x + y * y) / 2500 });
      }
      return found;
    }
    const top = (list) => list.reduce((best, item) => item.score > best.score ? item : best), fine = Math.max(1, Math.round(4 / cell));
    const wide = top(search(Math.round(8 / cell), { x: 0, y: 0 }, 120, 10, { x: 0, y: 0 }, RAIN.near));
    if (wide.score < 0.1) return null;
    // The rain that matters is the rain on its way here, so look again on that side.
    const aim = { x: -wide.x * 0.75, y: -wide.y * 0.75 }, close = search(fine, top(search(fine, wide, 20, 5, aim, RAIN.near * 0.7)), 4, 2, aim, RAIN.near * 0.7), best = top(close);
    // The middle of the best few, because a cell is a coarse step.
    let x = 0, y = 0, sum = 0; for (const item of close) { const w = Math.max(0, item.score - best.score + 0.02); x += w * item.x; y += w * item.y; sum += w; }
    x /= sum; y /= sum;
    // How long rain lives here: how much of the older pictures' rain, moved along, is still there in the newer ones.
    const { size } = newest, mid = (size - 1) / 2; let tt = 0, tl = 0;
    for (const { older, newer, hours } of pairs) {
      const from = wetness(older).share, to = wetness(newer).share, dx = Math.round(x * hours / cell), dy = Math.round(-y * hours / cell); let was = 0, still = 0, all = 0, wet = 0;
      for (let j = Math.max(0, dy), last = Math.min(size, size + dy); j < last; j++) for (let k = Math.max(0, dx), end = Math.min(size, size + dx); k < end; k++) {
        const u = (k - mid) * cell - aim.x, v = (mid - j) * cell - aim.y; if (u * u + v * v > RAIN.lifeNear ** 2) continue;
        const p = from[(j - dy) * size + k - dx], q = to[j * size + k]; if (p !== p || q !== q) continue;
        all++; if (q >= RAIN.wetShare) wet++; if (p >= RAIN.wetShare) { was++; if (q >= RAIN.wetShare) still++; }
      }
      if (was < 20) continue;
      const base = wet / all, kept = base > 0.95 ? 0.98 : clamp((still / was - base) / (1 - base), 0.02, 0.98); tt += hours * hours; tl -= hours * Math.log(kept);
    }
    return { x, y, score: best.score, life: tl > 0 ? RAIN.lifeTimes * 60 * tt / tl : RAIN.lifeMin };
  }

  // --- chances ---
  /** Rain that counts: the share of wet cells and the mean rate around every cell, without lone specks. */
  function wetness(grid) {
    if (grid.wetness) return grid.wetness;
    const { size, rates } = grid, clean = rates.slice(), share = new Float32Array(size * size), rate = new Float32Array(size * size);
    for (let j = 1; j < size - 1; j++) for (let k = 1, i = j * size + 1; k < size - 1; k++, i++) if (rates[i] >= RAIN.wet) {
      let near = 0; for (let b = -size; b <= size; b += size) for (let a = -1; a < 2; a++) if (rates[i + b + a] >= RAIN.wet) near++;
      if (near < 3) clean[i] = 0;
    }
    for (let j = 0, i = 0; j < size; j++) for (let k = 0; k < size; k++, i++) {
      let seen = 0, wet = 0, sum = 0;
      for (let b = Math.max(0, j - 1); b <= Math.min(size - 1, j + 1); b++) for (let a = Math.max(0, k - 1); a <= Math.min(size - 1, k + 1); a++) { const v = clean[b * size + a]; if (v !== v) continue; seen++; sum += v; if (v >= RAIN.wet) wet++; }
      share[i] = seen < 5 ? NaN : wet / seen; rate[i] = seen ? sum / seen : 0;
    }
    return grid.wetness = { share, rate };
  }
  // An even, fixed spread of ways the rain may take: the same pictures always give the same answer.
  const WAYS = Array.from({ length: RAIN.members }, (_, i) => { const r = Math.sqrt(-2 * Math.log(1 - (i + 0.5) / RAIN.members)), turn = i * 2.399963; return [r * Math.cos(turn), r * Math.sin(turn)]; });
  /** The chance of rain at the place every five minutes from now on, and what each way the rain may take brings. */
  function rainOutlook({ grids, now }) {
    const newest = grids.at(-1), { size, cellKm, observedAt } = newest, half = (size - 1) / 2, { share, rate } = wetness(newest), motion = rainMotion(grids);
    const lag = Math.max(0, (now - observedAt) / MINUTE), spread = motion ? RAIN.spread : RAIN.unknownSpread, life = clamp(motion?.life ?? RAIN.lifeMax, RAIN.lifeMin, RAIN.lifeMax), count = RAIN.horizon / STEP + 1;
    let wet = 0, seen = 0; for (const v of share) if (v === v) { seen++; if (v >= RAIN.wetShare) wet++; }
    const blind = new Array(count).fill(0), background = seen ? wet / seen : 0;
    const ways = WAYS.map(([east, north]) => {
      const way = { wet: new Uint8Array(count), rate: new Float32Array(count) };
      for (let s = 0; s < count; s++) {
        const hours = (lag + s * STEP) / 60, off = Math.hypot(spread * hours, RAIN.offset + newest.pixelKm / 4);
        const k = Math.round(half + (east * off - (motion?.x ?? 0) * hours) / cellKm), j = Math.round(half - (north * off - (motion?.y ?? 0) * hours) / cellKm), i = j * size + k;
        if (k < 0 || j < 0 || k >= size || j >= size || share[i] !== share[i]) blind[s]++;
        else if (share[i] >= RAIN.wetShare) { way.wet[s] = 1; way.rate[s] = rate[i]; }
      }
      return way;
    });
    // The further ahead, the less today's pattern says and the more the usual share of rain around here does.
    const chance = blind.map((none, s) => { const p = ways.reduce((sum, way) => sum + way.wet[s], 0) / Math.max(1, ways.length - none); return background + (p - background) * Math.exp(-(lag + s * STEP) / life); });
    const far = blind.findIndex((none) => none > ways.length * 0.3);
    return { motion, life, background, chance, ways, steps: far < 0 ? count : far, lag, observedAt, here: share[half * size + half] };
  }

  // --- what can be said ---
  /** The shortest stretch of steps that holds enough of the chance, or null. */
  function shortest(chances, enough) {
    let best = null;
    for (let a = 0; a < chances.length; a++) for (let b = a, sum = 0; b < chances.length; b++) if ((sum += chances[b]) >= enough) { if (!best || b - a < best[1] - best[0]) best = [a, b]; break; }
    return best;
  }
  /** Whether it rains now, and when that is likely to change: `range` in steps from now, null when that cannot be said. */
  function rainDecision({ motion, chance, ways, steps, lag, life }) {
    const raining = chance[0] >= 0.5, turns = new Array(steps).fill(0), hold = (raining ? RAIN.dryFor : RAIN.wetFor) / STEP;
    for (const { wet } of ways) for (let s = 0; s < steps; s++) {
      let turned = true; for (let h = s; h < Math.min(steps, s + hold); h++) if (Boolean(wet[h]) === raining) turned = false;
      // Rain that is still some way off may be gone when it gets here.
      if (turned) { turns[s] += (raining ? 1 : Math.exp(-(lag + s * STEP) / life)) / ways.length; break; }
    }
    // Without a known motion there is nothing to time.
    const enough = raining ? RAIN.stop : RAIN.start; let range = motion ? shortest(turns, enough) : null;
    // From half an hour ahead on, the ways agree more often than the weather does. A start then needs more of them, and an
    // end is not timed at all: on past pictures it came true only six times in ten.
    if (range && (range[0] + range[1] + 1) * STEP >= 60) range = raining ? null : shortest(turns, enough + RAIN.further);
    // Rain mostly starts and stops a little before its main edge gets here, and pictures minutes apart cannot time it closely.
    if (range) { range[0] = Math.max(0, range[0] - 1); range[1] = Math.min(steps - 1, Math.max(range[1], range[0] + RAIN.narrowest / STEP - 1)); }
    if (range && (range[1] - range[0] + 1) * STEP > RAIN.widest) range = null;
    return { raining, turns, range };
  }
  const middle = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
  /** The strongest rain to expect. "Heavy" only when most ways bring it: a card may shout about it. */
  function intensity(ways, wet, steps) {
    const peaks = wet.map((way) => Math.max(...way.rate.slice(0, steps)));
    return peaks.filter((rate) => rate >= RAIN.heavy).length >= ways.length * RAIN.mostWays ? "heavy" : middle(peaks) >= RAIN.moderate ? "moderate" : "light";
  }
  /**
   * What the pictures say about the coming hour at the place, or null when they say nothing: no radar there, a picture that
   * is too old, or one that does not reach far enough to where the rain comes from.
   * from, to: when rain is likely to start ("starting") or stop ("stopping"), otherwise null.
   * until: how long it is likely to stay dry ("dry"), keep raining ("raining"), or rain once it has started ("starting"); null when that lies beyond what can be said.
   * chance: how likely a change is within the hour; confidence: how likely the statement itself is to come true, both 0 to 1.
   */
  function rainNowcast({ grids, now }) {
    const usable = grids.filter((grid) => grid?.readable && grid.observedAt <= now + 2 * MINUTE).sort((a, b) => a.observedAt - b.observedAt), newest = usable.at(-1);
    if (!newest || now - newest.observedAt > RAIN.stale * MINUTE) return null;
    const outlook = rainOutlook({ grids: usable.filter((grid) => grid.size === newest.size && grid.cellKm === newest.cellKm), now }), { ways, steps, motion, observedAt } = outlook;
    if (Number.isNaN(outlook.here) || steps * STEP < 20) return null;
    const { raining, turns, range } = rainDecision(outlook), at = (step) => now + step * STEP * MINUTE, sum = (list) => list.reduce((total, v) => total + v, 0);
    const state = raining ? range ? "stopping" : "raining" : range ? "starting" : "dry", chance = Math.min(1, sum(turns)), wet = ways.filter((way) => way.wet.some(Boolean));
    let until = null, confidence = 1 - chance;
    if (range) confidence = Math.min(1, sum(turns.slice(range[0], range[1] + 1)));
    if (state === "raining") { const end = outlook.chance.slice(0, steps).findIndex((p) => p < 0.5); until = at((end < 0 ? steps : end) - 1); }
    if (state === "dry") { let total = 0; const end = turns.findIndex((p) => (total += p) > 0.1); until = at(end < 0 ? steps - 1 : end); }
    if (state === "starting") {
      const ends = wet.map((way) => { const start = way.wet.indexOf(1), end = way.wet.findIndex((v, s) => s > start && s < steps - 1 && !v && !way.wet[s + 1]); return end < 0 ? Infinity : end; });
      if (Number.isFinite(middle(ends))) until = Math.max(at(middle(ends)), at(range[1] + 1));
    }
    return {
      state, from: range ? at(range[0]) : null, to: range ? at(range[1] + 1) : null, until, observedAt, chance, confidence,
      peak: state === "dry" ? null : intensity(ways, wet, steps),
      motion: motion && { kmh: Math.hypot(motion.x, motion.y), towards: (Math.atan2(motion.x, motion.y) * 180 / Math.PI + 360) % 360 },
    };
  }

  /** Whether what falls may well be snow. The pictures do not say, so this goes by the season alone. */
  function mayBeSnow(source, { lat, lon }, time) {
    const month = new Date(time).getUTCMonth() + 1, winter = month >= 11 || month <= 3;
    if (source === "eccc-rain" || source === "noaa-alaska") return month >= 10 || month <= 4;
    if (source === "noaa-conus") return winter && lat >= 37;
    return source === "opera-radar" && winter && (lat >= 57 || lat >= 44 && lon >= 5);
  }

  // --- in words ---
  const RADARS = { "metoffice-radar": "Met Office radar", "opera-radar": "European radar", "eccc-rain": "Canadian radar" };
  const ukTime = (time) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" }).format(time);
  /**
   * The result in words for a small card, or null when there is nothing to say any more. Always worded as an estimate: the
   * radar's owner has not forecast anything. `time` writes a time of day, UK time unless the caller has its own way.
   */
  function rainLine(result, { now, time = ukTime } = {}) {
    if (!result || !(now - result.observedAt <= RAIN.stale * MINUTE)) return null;
    const { state, peak, chance } = result, minutes = (at) => (at - now) / MINUTE, what = result.snow ? "rain or snow" : "rain", capital = (text) => text[0].toUpperCase() + text.slice(1);
    let title, urgent = false;
    if (state === "starting" || state === "stopping") {
      const from = Math.max(0, Math.floor(minutes(result.from) / 5) * 5), to = Math.max(10, Math.ceil(minutes(result.to) / 5) * 5);
      if (minutes(result.to) < 0) return null;
      title = `${state === "stopping" ? `${what} easing` : peak === "heavy" ? `heavy ${what} likely` : `${what} likely`} ${from > 5 ? `in about ${from} to ${to} minutes` : `within about ${to} minutes`}`;
      urgent = state === "starting" && peak === "heavy" && from <= 30;
    } else {
      const left = minutes(result.until);
      if (left < -10) return null; // Nothing newer came, and what was said then is over.
      const long = left >= 45 ? "the next hour or so" : `the next ${Math.floor(left / 5) * 5} minutes or so`;
      if (state === "raining") title = chance < 0.4 && left >= 15 ? `${what} likely for ${long}` : `${what} likely now, may ease within the hour`;
      else if (chance >= 0.1) title = `${what} possible in the next hour or so`;
      else { if (left < 15) return null; title = `dry for ${long}`; }
    }
    const radar = RADARS[result.source] ?? (/^noaa-/.test(result.source) ? "NOAA radar" : "radar");
    return { title: capital(title), detail: `Estimate from ${radar} at ${time(result.observedAt)}, ${C.minutesAgo(result.observedAt, now)}.`, urgent };
  }
  Object.assign(C, { RAIN, radarSourceFor, radarRange, radarRangeFromHatching, inRadarRange, rainScale, rainGrid, rainMotion, rainOutlook, rainDecision, rainNowcast, mayBeSnow, rainLine });
})();
