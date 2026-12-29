(() => {
  "use strict";
  const C = globalThis.StormtraceCore ||= {};
  const MINUTE = 60000, JUMP_MS = 2000, AGAIN_MS = 30 * MINUTE, RETRY_MS = MINUTE;
  /**
   * This computer's clock, put right with a server's. Lightning matters for minutes only, so a clock that is a few minutes
   * out would hide every alert. `ask` answers how many milliseconds to add, or null when that cannot be told. `steady` is
   * a clock nobody can set: when the two move apart, this computer slept or its clock was set, and the answer is void.
   */
  class CorrectedClock {
    constructor({ ask, wall = () => Date.now(), steady = () => performance.now(), onChange = () => {} }) {
      Object.assign(this, { ask, wall, steady, onChange });
      this.offset = 0; this.told = 0; this.base = wall() - steady(); this.askedAt = -Infinity; this.known = false; this.asking = false;
      this.now = () => { this.look(); return this.wall() + this.offset; };
    }
    look() {
      const base = this.wall() - this.steady();
      if (Math.abs(base - this.base) <= JUMP_MS) return;
      this.base = base; this.offset = 0; this.known = false; this.askedAt = -Infinity;
    }
    /** Asks when it is time to. Safe to call often. */
    async refresh() {
      this.look();
      if (this.asking || this.steady() - this.askedAt < (this.known ? AGAIN_MS : RETRY_MS)) return;
      const base = this.base; this.asking = true; this.askedAt = this.steady();
      let offset = null;
      try { offset = await this.ask(); } catch { /* asked again in a minute */ }
      this.asking = false; this.look();
      if (this.base !== base || !Number.isFinite(offset)) return;
      this.known = true; this.offset = offset;
      if (Math.abs(offset - this.told) > JUMP_MS) { this.told = offset; this.onChange(offset); }
    }
  }
  Object.assign(C, { CorrectedClock });
})();
