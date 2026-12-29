(() => {
  "use strict";
  const MAX_WAIT_MS = 5 * 60000;
  /**
   * Keeps the satellites that matter up to date, each at its own pace. `wanted` names them: a satellite nobody is looking
   * at, and that does not watch the saved location, is not downloaded.
   */
  function create({ providers, wanted, onLightning, onStatus = () => {}, setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) }) {
    const feeds = providers.map((provider) => ({ provider, timer: null, busy: false, failures: 0, gaps: 0, stopped: false, loaded: false }));
    let running = false;
    const active = () => { const ids = wanted(); return feeds.filter((feed) => ids.has(feed.provider.id)); };
    function report() {
      if (!running) return;
      const now = active(), names = (which) => now.filter(which).map((feed) => feed.provider.satellite.name);
      onStatus({ watching: names(() => true), failed: names((feed) => feed.failures), stopped: names((feed) => feed.stopped && !feed.failures), gaps: names((feed) => feed.gaps && !feed.stopped && !feed.failures), waiting: names((feed) => !feed.loaded && !feed.failures) });
    }
    async function check(feed) {
      if (!running || feed.busy) return;
      clearTimer(feed.timer); feed.timer = null;
      if (!wanted().has(feed.provider.id)) return;
      feed.busy = true;
      try {
        const result = await feed.provider.poll();
        // Paused while it was on its way: ask for it again when lightning is resumed.
        if (!running) { feed.provider.restart(); return; }
        if (feed.failures) globalThis.StormtraceDiagnostics?.count("reconnects");
        feed.failures = 0; feed.gaps = result.gaps || 0;
        feed.stopped = globalThis.StormtraceCore.satelliteSilent(feed.provider.satellite.id, result.sourceDataTimestamp, feed.provider.now?.() ?? Date.now());
        onLightning({ provider: feed.provider, records: result.records, since: result.since, until: result.sourceDataTimestamp, complete: result.complete, first: !feed.loaded, health: result.health });
        feed.loaded = true;
      } catch {
        globalThis.StormtraceDiagnostics?.count("networkFailures");
        feed.failures += 1;
      } finally {
        feed.busy = false;
        if (running) {
          feed.timer = setTimer(() => check(feed), Math.min(MAX_WAIT_MS, feed.provider.interval * 2 ** Math.min(6, feed.failures)));
          report();
        }
      }
    }
    function refresh() { if (running) { for (const feed of active()) if (!feed.busy && feed.timer === null) check(feed); report(); } }
    return {
      start() { running = true; for (const feed of feeds) { clearTimer(feed.timer); feed.timer = null; feed.failures = 0; } refresh(); },
      stop() { running = false; for (const feed of feeds) { clearTimer(feed.timer); feed.timer = null; } },
      refresh,
    };
  }
  /** Pixels of a downloaded picture. */
  async function decodeImage(blob) {
    const picture = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = picture.width; canvas.height = picture.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(picture, 0, 0);
      const pixels = context.getImageData(0, 0, picture.width, picture.height);
      canvas.width = canvas.height = 0; // Gives the memory back at once.
      return pixels;
    } finally { picture.close(); }
  }
  globalThis.StormtraceLightningFeed = { create, decodeImage };
})();
