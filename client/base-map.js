(() => {
  "use strict";
  const FIRST_WAIT_MS = 15000, LONGEST_WAIT_MS = 60000;
  /**
   * Asks for the map again when it could not be loaded, for example without a connection: the map engines try only once.
   * Once there is a map it stays. Parts of it that fail are asked for again by `refresh`, when the connection returns.
   */
  function keepLoaded({ again, onProblem = () => {}, onLoaded = () => {}, setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) }) {
    let there = false, missing = false, stopped = false, timer = null, wait = FIRST_WAIT_MS;
    const cancel = () => { clearTimer(timer); timer = null; };
    function retry() { cancel(); there = missing = false; again(); }
    return {
      get missing() { return missing; },
      failed() {
        if (stopped) return;
        missing = true;
        if (there || timer !== null) return;
        onProblem(); timer = setTimer(retry, wait); wait = Math.min(LONGEST_WAIT_MS, wait * 1.5);
      },
      loaded() { if (there || stopped) return; there = true; wait = FIRST_WAIT_MS; cancel(); onLoaded(); },
      refresh() { if (missing && !stopped) retry(); },
      stop() { stopped = true; cancel(); },
    };
  }
  globalThis.StormtraceBaseMap = { keepLoaded };
})();
