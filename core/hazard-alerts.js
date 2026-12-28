(() => {
  'use strict';
  // Location alerts for official hazards, alongside nearby lightning. The open window and the background watcher run the
  // same checks; each says where its records come from. Alerts copy official information; they never replace it.
  const C = globalThis.StormtraceCore ||= {};
  const NOTIFIED_KEY = 'stormtrace:hazard-alerts-notified';
  const MAX_NOTIFIED = 300;
  const KM_PER_MILE = 1.609344;
  const DEFAULTS = Object.freeze({ warnings: false, floods: false, quakes: false, quakeMagnitude: 5, quakeRadiusMiles: 300 });
  const WARNING_RANK = { RED: 0, AMBER: 1 };
  const UK_WARNINGS = 'metoffice-warnings-esri';
  // Where each source has anything to say, as [west, south, east, north]. Elsewhere it is not asked, and its silence is
  // never reported as "no warnings". Only a warning's own area decides whether it applies.
  const COVERAGE = { warning: [-9, 49.5, 2.5, 61.5], flood: [-6.5, 49.8, 2, 55.9] };
  const covers = (kind, { lat, lon }) => { const box = COVERAGE[kind]; return !box || (lon >= box[0] && lat >= box[1] && lon <= box[2] && lat <= box[3]); };
  // Met Office warnings are always given in UK local time.
  const ukDate = (value) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' }).format(value) + ' UK local';

  function readSettings(value) {
    const v = value && typeof value === 'object' ? value : {};
    const magnitude = Number(v.quakeMagnitude), radius = Number(v.quakeRadiusMiles);
    return {
      warnings: v.warnings === true, floods: v.floods === true, quakes: v.quakes === true,
      quakeMagnitude: [4, 4.5, 5, 6].includes(magnitude) ? magnitude : DEFAULTS.quakeMagnitude,
      quakeRadiusMiles: [100, 300, 500, 1000].includes(radius) ? radius : DEFAULTS.quakeRadiusMiles,
    };
  }

  // Amber and red Met Office warning areas that contain the point.
  function warningMatches(records, point, now) {
    return records.filter((r) => WARNING_RANK[r.domainPayload.badge] != null && r.validTo > now && C.pointInPolygon([point.lon, point.lat], r.geometry))
      .map((r) => ({
        kind: 'warning', id: r.id, rank: WARNING_RANK[r.domainPayload.badge], until: r.validTo,
        key: `warning:${r.id}:${r.domainPayload.badge}:${r.observedAt}:${r.domainPayload.version ?? ''}:${r.validTo}`,
        title: `${r.domainPayload.badge === 'RED' ? 'Red' : 'Amber'} weather warning at your location`,
        body: `Met Office: ${r.domainPayload.title.toLowerCase()} warning until ${ukDate(r.validTo)}. Check the Met Office for full details.`,
      }));
  }

  // England flood warnings (level 1 severe, level 2 warning) whose area contains the point.
  function floodMatches(records, areas, point) {
    return records.filter((r) => r.domainPayload.status === 'ACTIVE' && r.domainPayload.level <= 2)
      .filter((r) => (areas.get(r.domainPayload.areaId) || []).some((geometry) => C.pointInPolygon([point.lon, point.lat], geometry)))
      .map((r) => ({
        kind: 'flood', id: r.id, rank: r.domainPayload.level === 1 ? 0 : 2,
        key: `flood:${r.id}:${r.domainPayload.level}:${r.domainPayload.sourceTimes.severityChanged || r.domainPayload.sourceTimes.reviewed || ''}`,
        title: `${r.domainPayload.classification} at your location`,
        body: `Environment Agency: ${r.domainPayload.headline}. Check GOV.UK for current advice.`,
      }));
  }

  // Earthquakes from the past day at or above the magnitude, within the radius.
  function quakeMatches(records, point, settings, now) {
    return records.flatMap((r) => {
      const p = r.domainPayload, km = C.distanceKm([point.lon, point.lat], r.geometry?.coordinates);
      if (p.magnitude == null || p.magnitude < settings.quakeMagnitude || r.observedAt < now - 86400000 || km == null || km > settings.quakeRadiusMiles * KM_PER_MILE) return [];
      const miles = Math.round(km / KM_PER_MILE);
      return [{ kind: 'earthquake', id: r.id, rank: 3, key: `earthquake:${r.id}`,
        title: `M ${p.magnitude} earthquake ${miles} miles away`,
        body: `USGS: ${p.place || 'location description unavailable'}. Preliminary details can change; check USGS for updates.` }];
    });
  }

  /**
   * `sources` gives the records: warnings(id), floods(), floodArea(id) as geometries, and quakes(). `storage` remembers what
   * was already announced.
   */
  function createHazardAlerts({ sources, now = Date.now, getLocation, getSettings, notify, onChange = () => {}, storage = null, demo = false, setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) } = {}) {
    const areas = new Map(), areaTries = new Map();
    // The last records of each source. They are matched afresh for the place, settings and time of the moment, so a failed
    // check never keeps an alert that has expired or that belongs to somewhere else.
    const held = {}, KINDS = { warning: 'warnings', flood: 'floods', earthquake: 'quakes' };
    const state = { matches: [], status: {}, checking: false };
    let timer = null, soon = null, generation = 0;
    function notified() { try { const v = JSON.parse(storage?.getItem(NOTIFIED_KEY) || '[]'); return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : []; } catch { return []; } }
    function remember(keys) { try { storage?.setItem(NOTIFIED_KEY, JSON.stringify(keys.slice(-MAX_NOTIFIED))); } catch { /* alerts still work for this session */ } }
    /** Matches what is held and passes on anything new. Called for each source as it answers: none waits for another. */
    function publish() {
      const settings = readSettings(getSettings?.()), point = getLocation?.();
      const match = { warning: (records) => warningMatches(records, point, now()), flood: (records) => floodMatches(records, areas, point), earthquake: (records) => quakeMatches(records, point, settings, now()) };
      const found = [];
      for (const [kind, setting] of Object.entries(KINDS)) {
        if (demo || !point || !settings[setting]) { delete held[kind]; delete state.status[kind]; continue; }
        if (!covers(kind, point)) { delete held[kind]; state.status[kind] = { uncovered: true }; continue; }
        if (state.status[kind]?.uncovered) delete state.status[kind];
        const matches = held[kind] ? match[kind](held[kind]) : [];
        if (state.status[kind]) state.status[kind].count = matches.length;
        found.push(...matches);
      }
      state.matches = found.sort((a, b) => a.rank - b.rank);
      // Notify each source revision once, across restarts; the app decides whether desktop alerts are on.
      const seen = notified(), delivered = state.matches.filter((m) => !seen.includes(m.key)).filter((m) => notify?.(m) === true);
      if (delivered.length) remember([...seen, ...delivered.map((m) => m.key)]);
      onChange(state);
    }
    /** Area outlines rarely change, so they are kept. Severe warnings come first, and one that fails goes to the back. */
    async function floodAreas(records, current) {
      const active = records.filter((r) => r.domainPayload.status === 'ACTIVE' && r.domainPayload.level <= 2).sort((a, b) => a.domainPayload.level - b.domainPayload.level);
      const missing = () => [...new Set(active.map((r) => r.domainPayload.areaId))].filter((id) => !areas.has(id));
      const wanted = missing().sort((a, b) => (areaTries.get(a) || 0) - (areaTries.get(b) || 0)).slice(0, 100);
      state.status.flood.unchecked = missing().length;
      // Small batches bound upstream requests. In a widespread flood the rest follow a minute later.
      for (let i = 0; i < wanted.length && current(); i += 3) {
        await Promise.all(wanted.slice(i, i + 3).map(async (id) => {
          try { areas.set(id, (await sources.floodArea(id)).map((geometry) => C.normalizeGeometry(geometry)).filter(Boolean)); areaTries.delete(id); }
          catch { areaTries.set(id, (areaTries.get(id) || 0) + 1); }
        }));
        if (current() && state.status.flood) { state.status.flood.unchecked = missing().length; publish(); }
      }
    }
    async function check() {
      const settings = readSettings(getSettings?.()), point = getLocation?.(), token = ++generation, current = () => token === generation;
      state.checking = !demo && Boolean(point) && (settings.warnings || settings.floods || settings.quakes);
      publish();
      if (!state.checking) return state;
      const source = async (kind, load, then) => {
        if (!settings[KINDS[kind]] || !covers(kind, point)) return;
        try {
          const records = await load();
          if (!current()) return;
          held[kind] = records; state.status[kind] = { checkedAt: now(), count: 0, error: false };
        } catch {
          if (!current()) return;
          state.status[kind] = { ...(state.status[kind] || {}), error: true, failedAt: now() };
        }
        publish();
        if (!state.status[kind]?.error) await then?.(held[kind]);
      };
      await Promise.all([
        source('warning', () => sources.warnings(UK_WARNINGS)),
        source('flood', () => sources.floods(), (records) => records && floodAreas(records, current)),
        source('earthquake', () => sources.quakes()),
      ]);
      if (!current()) return state;
      clearTimer(soon); soon = state.status.flood?.unchecked && timer ? setTimer(check, 60 * 1000) : null;
      state.checking = false;
      onChange(state);
      return state;
    }
    // Also while the window is hidden: that is when an alert matters most.
    function start() { stop(); again(); return check(); }
    function again() { timer = setTimer(() => { again(); return check(); }, 10 * 60 * 1000); }
    /** A check that is still under way must not announce anything after this. */
    function stop() { generation += 1; clearTimer(timer); clearTimer(soon); timer = soon = null; }
    return { state, check, start, stop };
  }

  C.HazardAlerts = Object.freeze({ DEFAULTS, NOTIFIED_KEY, MAX_NOTIFIED, readSettings, warningMatches, floodMatches, quakeMatches, create: createHazardAlerts });
})();
