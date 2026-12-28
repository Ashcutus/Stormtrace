(() => {
  'use strict';
  // Gives the shared hazard checks their records from the app's own normalized endpoints, through each view's validator.
  const alerts = globalThis.StormtraceCore.HazardAlerts;
  function create({ fetch: fetcher = (...args) => globalThis.fetch(...args), storage = globalThis.StormtracePlatform?.settingsStorage, ...options } = {}) {
    const json = async (url) => { const response = await fetcher(url, { cache: 'no-store' }); if (!response.ok) throw new Error('unavailable'); return response.json(); };
    const sources = {
      warnings: async (id) => {
        const batch = await json(`/api/hazards?source=${encodeURIComponent(id)}`);
        return id === 'metoffice-warnings-esri' ? globalThis.StormtraceWarningMap.valid(batch) : globalThis.StormtraceWarnings.worldBatch(id, batch);
      },
      floods: async () => globalThis.StormtraceFloods.validBatch(await json('/api/floods')).records,
      floodArea: async (id) => ((await json(`/api/floods/area?id=${encodeURIComponent(id)}`)).features || []).map((feature) => feature.geometry),
      quakes: async () => globalThis.StormtraceEarthquakes.validBatch(await json('/api/earthquakes')).records,
    };
    return alerts.create({ ...options, storage, sources });
  }
  globalThis.StormtraceHazardAlerts = { ...alerts, create };
})();
