(() => {
  "use strict";
  // The open window and the background watcher take turns. The window says every minute that it is there; when it closes it
  // lets go, and when it opens again it gets what was seen in between.
  const C = globalThis.StormtraceCore, BATCH_KEY = "stormtrace:watch-batch", HEARTBEAT_MS = 60000;
  const read = (storage, key) => { try { return storage?.getItem(key) ?? null; } catch { return null; } };

  function create({ describe, onReply, fetch: fetcher = (...args) => globalThis.fetch(...args), storage = globalThis.StormtracePlatform?.settingsStorage, setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) }) {
    let timer = null, queue = Promise.resolve(), received = read(storage, BATCH_KEY), taken = null, closing = false, supported = false, answered = false, turn = 0, misses = 0;
    // One at a time, so a late "still here" can never arrive after the window has let go.
    function send(action, extra) {
      const next = queue.then(async () => {
        const response = await fetcher("/api/watch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, received, taken, ...describe(), ...extra }), signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error("unavailable");
        return response.json();
      });
      queue = next.catch(() => {});
      return next;
    }
    async function hold() {
      if (closing) return;
      clearTimer(timer);
      const mine = turn += 1;
      try {
        const reply = await send("hold");
        supported = reply.supported === true; answered = true; misses = 0;
        const lightning = reply.lightning?.id && reply.lightning.id !== received && reply.lightning.id !== taken ? { id: String(reply.lightning.id), cells: C.unpackCells(reply.lightning.cells) } : null;
        if (lightning) taken = lightning.id;
        onReply({ supported, alerted: reply.alerted, notified: reply.notified, lastAlertAt: reply.lastAlertAt, lastStormAt: reply.lastStormAt, coverage: reply.coverage, lightning });
      } catch { misses += 1; }
      // Only the last one goes on. An answer that got lost can hold lightning, so it is asked for again soon.
      if (!closing && mine === turn) timer = setTimer(hold, misses && misses < 4 ? 2000 : HEARTBEAT_MS);
    }
    return {
      /** Also for news that cannot wait a minute, such as a changed setting. */
      async start() {
        await hold();
        // Without the answer the page would announce again what the service already did.
        if (misses === 1) await hold();
      },
      get supported() { return supported; },
      /** What the service announced is known, or it stays silent and there is no use in waiting. Alerts that can be tried again wait for this. */
      get settled() { return answered || misses > 3; },
      /** The lightning in this batch is in the archive, so the service can forget it. */
      received(id) { received = id; try { storage?.setItem(BATCH_KEY, id); } catch { /* it is offered again next time */ } },
      /** The window closes, and the service goes on alone when `watch` says so. */
      release({ watch = true, track } = {}) { closing = true; clearTimer(timer); return send("release", watch ? { track } : { keepWatching: false }); },
    };
  }

  /**
   * Adds the lightning seen while the window was closed to what the archive holds. Both may have counted the five minutes
   * around closing, where the fuller count has seen everything; hours are only ever counted by one of them.
   */
  function joinWatched(saved, cells, origin) {
    const known = new Map(saved.map((record) => [record.id, record])), changed = [];
    for (const cell of cells) {
      const record = known.get(cell.id);
      if (record && C.isRecentCell(cell) && cell.flashes <= record.flashes) continue;
      const joined = !record ? { ...cell, deviation: 10000, provenance: origin(cell.satellite) }
        : C.isRecentCell(cell) ? { ...record, flashes: cell.flashes, lat: cell.lat, lon: cell.lon, time: Math.min(record.time, cell.time), latest: Math.max(record.latest, cell.latest) }
          : C.joinParts(record, cell);
      known.set(cell.id, joined); changed.push(joined);
    }
    return { records: [...known.values()].sort((a, b) => a.time - b.time), changed };
  }
  globalThis.StormtraceWatch = { create, joinWatched };
})();
