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
  const CHECK_MS = 5 * 60 * 1000;
  const UK_WARNINGS = 'metoffice-warnings-esri';
  // The sources that have anything to say about a place. Elsewhere none is asked, and its silence is never reported as
  // "no warnings". Only a warning's own area decides whether it applies.
  const sourcesFor = {
    warning: ({ lat, lon }) => C.warningSourcesFor(lat, lon),
    flood: ({ lat, lon }) => C.floodsCover(lat, lon) ? ['flood'] : [],
    earthquake: () => ['earthquake'],
  };
  // Met Office warnings are always given in UK local time, the others in the time of this device.
  const ukDate = (value) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', dateStyle: 'medium', timeStyle: 'short' }).format(value) + ' UK local';
  const localDate = (value) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(value);
  const period = (r, now, date) => `${r.validFrom > now ? `from ${date(r.validFrom)} ` : ''}until ${date(r.validTo)}`;

  function readSettings(value) {
    const v = value && typeof value === 'object' ? value : {};
    const magnitude = Number(v.quakeMagnitude), radius = Number(v.quakeRadiusMiles);
    return {
      warnings: v.warnings === true, floods: v.floods === true, quakes: v.quakes === true, storms: v.storms === true,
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
        body: `Met Office: ${r.domainPayload.title.toLowerCase()} warning ${period(r, now, ukDate)}. Check the Met Office for full details.`,
      }));
  }

  // Severe warnings from the other national services. Each source says which of its levels count as `major`: orange and
  // red in Canada and Europe, and warnings (not watches or advisories) of severe or extreme events in the US.
  const isMajor = (r, now) => r.domainPayload.major === true && r.validTo > now;
  function worldWarningMatches(records, point, now, source) {
    // Services reissue a warning to update its text. Only another event, level, end or place is news; a place is about 70 miles wide.
    // Where the source numbers its events (US), two of the same kind next to each other are told apart by that.
    const near = `${Math.round(point.lat)},${Math.round(point.lon)}`;
    return records.filter((r) => isMajor(r, now) && r.geometry && C.pointInPolygon([point.lon, point.lat], r.geometry)).map((r) => {
      const { badge, event, authority, tracking } = r.domainPayload, europe = r.provider === 'meteoalarm-warnings', level = badge[0] + badge.slice(1).toLowerCase();
      return {
        kind: 'warning', id: r.id, rank: badge === 'RED' || r.displayPriority === 'urgent' ? 0 : 1, until: r.validTo,
        key: `warning:${source || r.provider}:${event}:${badge}:${r.validTo}:${near}${typeof tracking === 'string' ? `:${tracking}` : ''}`,
        title: `${r.provider === 'nws-warnings' ? event : `${level} weather warning`} at your location`,
        body: `${europe ? 'EUMETNET – MeteoAlarm' : authority}: ${event} ${period(r, now, localDate)}.${europe ? ` Issued ${localDate(r.observedAt)}.` : ''} Check the official warning for full details.`,
      };
    });
  }
  /** Severe warnings that cannot be compared with a place, because all or part of their area is missing. */
  const unplaced = (records, matches, now) => records.filter((r) => isMajor(r, now) && (!r.geometry || r.domainPayload.geometryNote) && !matches.some((match) => match.id === r.id)).length;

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
        body: `USGS: ${p.place || 'location description unavailable'}, ${localDate(r.observedAt)}. Preliminary details can change; check USGS for updates.` }];
    });
  }

  /**
   * `sources` gives warnings(id), floods() and quakes() as { records, components }, and floodArea(id) as geometries.
   * `storage` remembers what was already announced.
   */
  function createHazardAlerts({ sources, now = Date.now, getLocation, getSettings, notify, onChange = () => {}, storage = null, demo = false, setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) } = {}) {
    const areas = new Map(), areaTries = new Map(), told = new Set();
    // The last records of each source. They are matched afresh for the place, settings and time of the moment, so a failed
    // check never keeps an alert that has expired or that belongs to somewhere else.
    // By kind and then by source: near a border more than one country's warnings are asked for.
    const held = { warning: new Map(), flood: new Map(), earthquake: new Map() }, KINDS = { warning: 'warnings', flood: 'floods', earthquake: 'quakes' };
    const state = { matches: [], status: {}, checking: false };
    let timer = null, soon = null, generation = 0;
    function notified() { try { const v = JSON.parse(storage?.getItem(NOTIFIED_KEY) || '[]'); return Array.isArray(v) ? v.filter((k) => typeof k === 'string') : []; } catch { return []; } }
    function remember(keys) { try { storage?.setItem(NOTIFIED_KEY, JSON.stringify(keys.slice(-MAX_NOTIFIED))); } catch { /* alerts still work for this session */ } }
    /** The active flood warnings whose outline has not been read yet, most severe first. */
    const missingAreas = (records) => [...new Set(records.filter((r) => r.domainPayload.status === 'ACTIVE' && r.domainPayload.level <= 2)
      .sort((a, b) => a.domainPayload.level - b.domainPayload.level).map((r) => r.domainPayload.areaId))].filter((id) => !areas.has(id));
    /** Matches what is held and passes on anything new. Called for each source as it answers: none waits for another. */
    function publish(announce = true) {
      const settings = readSettings(getSettings?.()), point = getLocation?.();
      const match = { warning: (records, id) => (id === UK_WARNINGS ? warningMatches : worldWarningMatches)(records, point, now(), id), flood: (records) => floodMatches(records, areas, point), earthquake: (records) => quakeMatches(records, point, settings, now()) };
      const found = [], keys = new Set();
      for (const [kind, setting] of Object.entries(KINDS)) {
        const parts = held[kind], ids = demo || !point || !settings[setting] ? null : sourcesFor[kind](point);
        for (const id of parts.keys()) if (!ids?.includes(id)) parts.delete(id);
        if (!ids) { delete state.status[kind]; continue; }
        if (!ids.length) { state.status[kind] = { uncovered: true }; continue; }
        if (!parts.size) { if (state.status[kind]?.uncovered) delete state.status[kind]; continue; }
        const answers = [...parts.values()], matches = [...parts].flatMap(([id, part]) => part.records ? match[kind](part.records, id) : []);
        const status = {
          // Only when all have answered has the place been checked, as long ago as the oldest answer.
          checkedAt: parts.size === ids.length && answers.every((part) => part.checkedAt) ? Math.min(...answers.map((part) => part.checkedAt)) : null,
          error: answers.some((part) => part.error), count: matches.length,
        };
        const failedAt = Math.max(0, ...answers.map((part) => part.failedAt || 0));
        if (failedAt) status.failedAt = failedAt;
        // Entries that could not be read might be about this place, so they are said instead of passed over.
        status.unreadable = answers.reduce((sum, part) => sum + (part.unreadable || 0), 0);
        if (kind === 'warning') {
          status.sources = ids;
          status.unplaced = [...parts].reduce((sum, [id, part]) => sum + (part.records && id !== UK_WARNINGS ? unplaced(part.records, matches, now()) : 0), 0);
        }
        if (kind === 'flood') status.unchecked = missingAreas(answers[0].records || []).length;
        state.status[kind] = status;
        for (const item of matches) if (!keys.has(item.key)) { keys.add(item.key); found.push(item); }
      }
      state.matches = found.sort((a, b) => a.rank - b.rank);
      // Notify each source revision once, across restarts; the app decides whether desktop alerts are on.
      const seen = announce ? notified() : [], delivered = [];
      for (const m of announce ? state.matches : []) {
        const names = m.keys || [m.key];
        // An earthquake keeps every ID it is given, so a later one is not taken for another earthquake.
        if (names.some((key) => seen.includes(key))) { delivered.push(...names.filter((key) => !seen.includes(key))); continue; }
        if (names.some((key) => told.has(key))) continue;
        // True when it was shown, or a promise of that: one that could not be shown is tried again at the next check.
        const shown = notify?.(m);
        if (shown !== true && typeof shown?.then !== 'function') continue;
        // Kept here as well: without storage an alert would come back at every check.
        const forget = () => { for (const key of names) told.delete(key); };
        for (const key of names) told.add(key);
        // Written down once it is on the screen, so whoever watches next never inherits one that was not shown.
        if (shown === true) delivered.push(...names); else shown.then((ok) => { if (ok === true) remember([...notified(), ...names]); else forget(); }, forget);
      }
      if (delivered.length) remember([...seen, ...delivered]);
      onChange(state);
    }
    /** Area outlines rarely change, so they are kept. Severe warnings come first, and one that fails goes to the back. */
    async function floodAreas(records, current) {
      const wanted = missingAreas(records).sort((a, b) => (areaTries.get(a) || 0) - (areaTries.get(b) || 0)).slice(0, 100);
      // Small batches bound upstream requests. In a widespread flood the rest follow a minute later.
      for (let i = 0; i < wanted.length && current(); i += 3) {
        await Promise.all(wanted.slice(i, i + 3).map(async (id) => {
          try { const outline = (await sources.floodArea(id)).map((geometry) => C.normalizeGeometry(geometry)).filter(Boolean); if (!outline.length) throw new Error('no outline'); areas.set(id, outline); areaTries.delete(id); }
          catch { areaTries.set(id, (areaTries.get(id) || 0) + 1); }
        }));
        if (current()) publish();
      }
    }
    async function check() {
      const settings = readSettings(getSettings?.()), point = getLocation?.(), token = ++generation, current = () => token === generation;
      state.checking = !demo && Boolean(point) && (settings.warnings || settings.floods || settings.quakes);
      publish();
      if (!state.checking) return state;
      const source = async (kind, id, load, then) => {
        const parts = held[kind];
        try {
          const { records, components, partial } = await load();
          if (!current()) return;
          const unreadable = (components || []).reduce((sum, item) => sum + (item.unreadable || 0), 0);
          parts.set(id, { records, unreadable, partial: partial === true, checkedAt: now(), error: false });
        } catch {
          if (!current()) return;
          parts.set(id, { ...parts.get(id), error: true, failedAt: now() });
        }
        publish();
        if (!parts.get(id)?.error) await then?.(parts.get(id)?.records);
      };
      const wanted = (kind) => settings[KINDS[kind]] ? sourcesFor[kind](point) : [];
      await Promise.all([
        ...wanted('warning').map((id) => source('warning', id, () => sources.warnings(id))),
        ...wanted('flood').map((id) => source('flood', id, () => sources.floods(), (rows) => rows && floodAreas(rows, current))),
        ...wanted('earthquake').map((id) => source('earthquake', id, () => sources.quakes())),
      ]);
      if (!current()) return state;
      // Warnings whose areas have yet to arrive cannot be placed: they are looked at again soon.
      const unfinished = state.status.flood?.unchecked || [...held.warning.values()].some((part) => part.partial);
      clearTimer(soon); soon = unfinished && timer ? setTimer(check, 60 * 1000) : null;
      state.checking = false;
      onChange(state);
      return state;
    }
    // Also while the window is hidden: that is when an alert matters most.
    function start() { stop(); again(); return check(); }
    function again() { timer = setTimer(() => { again(); return check(); }, CHECK_MS); }
    /** A check that is still under way must not announce anything after this. */
    function stop() { generation += 1; clearTimer(timer); clearTimer(soon); timer = soon = null; }
    /** Compares what is held with the time and place of the moment, without asking any source. */
    const refresh = () => publish(false);
    return { state, check, refresh, start, stop };
  }

  C.HazardAlerts = Object.freeze({ DEFAULTS, NOTIFIED_KEY, MAX_NOTIFIED, readSettings, warningMatches, worldWarningMatches, floodMatches, quakeMatches, create: createHazardAlerts });
})();
