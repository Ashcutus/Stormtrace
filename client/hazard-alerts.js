(() => {
  'use strict';
  // Location alerts for official hazards, alongside nearby lightning.
  // Consumes the app's normalized local endpoints only and reuses each view's
  // validator. Alerts copy official information; they never replace it.
  const C = globalThis.StormtraceCore;
  const NOTIFIED_KEY = 'stormtrace:hazard-alerts-notified';
  const MAX_NOTIFIED = 300;
  const KM_PER_MILE = 1.609344;
  const DEFAULTS = { warnings: false, floods: false, quakes: false, quakeMagnitude: 5, quakeRadiusMiles: 300 };
  const WARNING_RANK = { RED: 0, AMBER: 1 };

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
        kind: 'warning', id: r.id, rank: WARNING_RANK[r.domainPayload.badge],
        key: `warning:${r.id}:${r.domainPayload.badge}:${r.observedAt}:${r.domainPayload.version ?? ''}:${r.validTo}`,
        title: `${r.domainPayload.badge === 'RED' ? 'Red' : 'Amber'} weather warning at your location`,
        body: `Met Office: ${r.domainPayload.title.toLowerCase()} warning until ${globalThis.StormtraceUI.fixedUkDate(r.validTo)}. Check the Met Office for full details.`,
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

  /** An earthquake gets another ID when another network takes it over. USGS lists all of them. */
  function quakeKeys(record) {
    const ids = record.domainPayload.sourceFields?.ids;
    return [...new Set([record.id, ...(typeof ids === 'string' ? ids.split(',').filter((id) => /^[\w-]{1,60}$/.test(id)).slice(0, 20) : [])])].map((id) => `earthquake:${id}`);
  }
  // Earthquakes from the past day at or above the magnitude, within the radius.
  function quakeMatches(records, point, settings, now) {
    return records.flatMap((r) => {
      const p = r.domainPayload, km = C.distanceKm([point.lon, point.lat], r.geometry?.coordinates);
      if (p.magnitude == null || p.magnitude < settings.quakeMagnitude || r.observedAt < now - 86400000 || km == null || km > settings.quakeRadiusMiles * KM_PER_MILE) return [];
      const miles = Math.round(km / KM_PER_MILE);
      return [{ kind: 'earthquake', id: r.id, rank: 3, key: `earthquake:${r.id}`, keys: quakeKeys(r),
        title: `M ${p.magnitude} earthquake ${miles} miles away`,
        body: `USGS: ${p.place || 'location description unavailable'}, ${globalThis.StormtraceUI.date(r.observedAt)}. Preliminary details can change; check USGS for updates.` }];
    });
  }

  function create({ fetch: fetcher = (...args) => globalThis.fetch(...args), now = Date.now, getLocation, getSettings, notify, onChange = () => {}, storage = globalThis.StormtracePlatform?.settingsStorage, demo = false } = {}) {
    const areas = new Map(), areaTries = new Map();
    // The last records of each source. They are matched afresh for the place, settings and time of the moment, so a failed
    // check never keeps an alert that has expired or that belongs to somewhere else.
    const held = {}, KINDS = { warning: 'warnings', flood: 'floods', earthquake: 'quakes' };
    const state = { matches: [], status: {}, checking: false };
    let timer = null, soon = null, generation = 0;
    const json = async (url) => { const response = await fetcher(url, { cache: 'no-store' }); if (!response.ok) throw new Error('unavailable'); return response.json(); };
    function notified() { try { const v = JSON.parse(storage?.getItem(NOTIFIED_KEY) || '[]'); return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : []; } catch { return []; } }
    function remember(keys) { try { storage?.setItem(NOTIFIED_KEY, JSON.stringify(keys.slice(-MAX_NOTIFIED))); } catch { /* alerts still work for this session */ } }
    const severe = (records) => records.filter((r) => r.domainPayload.status === 'ACTIVE' && r.domainPayload.level <= 2).sort((a, b) => a.domainPayload.level - b.domainPayload.level);
    const missingAreas = (records) => [...new Set(severe(records).map((r) => r.domainPayload.areaId))].filter((id) => !areas.has(id));
    /** Matches what is held and passes on anything new. Called for each source as it answers: none waits for another. */
    function publish() {
      const settings = readSettings(getSettings?.()), point = getLocation?.();
      const match = { warning: (records) => warningMatches(records, point, now()), flood: (records) => floodMatches(records, areas, point), earthquake: (records) => quakeMatches(records, point, settings, now()) };
      const found = [];
      for (const [kind, setting] of Object.entries(KINDS)) {
        if (demo || !point || !settings[setting]) { delete held[kind]; delete state.status[kind]; continue; }
        const matches = held[kind] ? match[kind](held[kind]) : [];
        if (state.status[kind]) state.status[kind].count = matches.length;
        // From the first moment: a warning whose area is not known yet may well be about this place.
        if (kind === 'flood' && state.status.flood) state.status.flood.unchecked = missingAreas(held.flood || []).length;
        found.push(...matches);
      }
      state.matches = found.sort((a, b) => a.rank - b.rank);
      // Notify each source revision once, across restarts; the app decides whether desktop alerts are on.
      const seen = notified(), keys = (m) => m.keys || [m.key], known = (m) => keys(m).some((key) => seen.includes(key));
      const before = seen.length;
      // One earthquake can be in the list twice, so what has just been announced counts for the rest of the list.
      for (const m of state.matches) if (known(m) || notify?.(m) === true) seen.push(...keys(m).filter((key) => !seen.includes(key)));
      if (seen.length > before) remember(seen);
      onChange(state);
    }
    /** Area outlines rarely change, so they are kept. Severe warnings come first, and one that fails goes to the back. */
    async function floodAreas(records, current) {
      const wanted = missingAreas(records).sort((a, b) => (areaTries.get(a) || 0) - (areaTries.get(b) || 0)).slice(0, 100);
      // Small batches bound upstream requests. In a widespread flood the rest follow a minute later.
      for (let i = 0; i < wanted.length && current(); i += 3) {
        await Promise.all(wanted.slice(i, i + 3).map(async (id) => {
          try { const result = await json(`/api/floods/area?id=${encodeURIComponent(id)}`); const outline = (result.features || []).map((f) => C.normalizeGeometry(f.geometry)).filter(Boolean); if (!outline.length) throw new Error('no outline'); areas.set(id, outline); areaTries.delete(id); }
          catch { areaTries.set(id, (areaTries.get(id) || 0) + 1); }
        }));
        if (current() && state.status.flood) publish();
      }
    }
    async function check() {
      const settings = readSettings(getSettings?.()), point = getLocation?.(), token = ++generation, current = () => token === generation;
      state.checking = !demo && Boolean(point) && (settings.warnings || settings.floods || settings.quakes);
      publish();
      if (!state.checking) return state;
      const source = async (kind, load, then) => {
        if (!settings[KINDS[kind]]) return;
        try {
          const { records, components } = await load();
          if (!current()) return;
          // Entries that could not be read might be about this place, so they are said instead of passed over.
          held[kind] = records; state.status[kind] = { checkedAt: now(), count: 0, error: false, unreadable: (components || []).reduce((sum, part) => sum + (part.unreadable || 0), 0) };
        } catch {
          if (!current()) return;
          state.status[kind] = { ...(state.status[kind] || {}), error: true, failedAt: now() };
        }
        publish();
        if (!state.status[kind]?.error) await then?.(held[kind]);
      };
      await Promise.all([
        source('warning', async () => globalThis.StormtraceWarningMap.valid(await json('/api/hazards?source=metoffice-warnings-esri'))),
        source('flood', async () => globalThis.StormtraceFloods.validBatch(await json('/api/floods')), (records) => records && floodAreas(records, current)),
        source('earthquake', async () => globalThis.StormtraceEarthquakes.validBatch(await json('/api/earthquakes'))),
      ]);
      if (!current()) return state;
      clearTimeout(soon); soon = state.status.flood?.unchecked && timer ? setTimeout(check, 60 * 1000) : null;
      state.checking = false;
      onChange(state);
      return state;
    }
    // Also while the window is hidden: that is when an alert matters most.
    function start() { stop(); timer = setInterval(check, 10 * 60 * 1000); return check(); }
    function stop() { clearInterval(timer); clearTimeout(soon); timer = soon = null; }
    return { state, check, start, stop };
  }

  globalThis.StormtraceHazardAlerts = { DEFAULTS, readSettings, warningMatches, floodMatches, quakeMatches, create };
})();
