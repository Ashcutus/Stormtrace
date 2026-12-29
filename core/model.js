(() => {
  "use strict";
  const C = globalThis.StormtraceCore ||= {};
  const ERROR_CODES = new Set(["network", "upstream", "timeout", "authentication", "rate_limited", "malformed", "unsupported_schema", "stale", "configuration", "parse", "unavailable"]);
  class ProviderError extends Error {
    constructor(code, provider, operation, { status = null, retryAfter = null } = {}) {
      if (!ERROR_CODES.has(code)) throw new TypeError("Unknown provider error code");
      super(`${provider}: ${operation}: ${code}`);
      this.name = "ProviderError";
      Object.assign(this, { code, provider, operation, status, retryAfter });
    }
    toJSON() { const { code, provider, operation, status, retryAfter } = this; return { code, provider, operation, status, retryAfter }; }
  }
  function providerError(error, provider, operation) {
    if (error instanceof ProviderError) return error;
    return new ProviderError(error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "network", provider, operation);
  }
  function httpError(status, provider, operation, retryAfter = null) {
    return new ProviderError(status === 401 || status === 403 ? "authentication" : status === 429 ? "rate_limited" : "upstream", provider, operation, { status, retryAfter });
  }
  function health(expectedUpdateInterval = null) {
    return { lastAttemptedFetch: null, lastSuccessfulFetch: null, sourceDataTimestamp: null, expectedUpdateInterval, lastError: null, consecutiveFailures: 0, available: false };
  }
  function freshness(state, now = Date.now()) {
    if (state.lastError?.code === "malformed" || state.lastError?.code === "parse" || state.lastError?.code === "unsupported_schema") return "malformed";
    if (state.lastError?.code === "stale") return "stale";
    if (state.lastError) return state.lastError.code === "unavailable" || state.lastError.code === "configuration" ? "unavailable" : "provider_error";
    if (state.lastSuccessfulFetch == null) return state.lastAttemptedFetch == null ? "never_loaded" : "unavailable";
    if (!state.available) return "unavailable";
    const age = now - (state.freshnessBasis === "fetch" ? state.lastSuccessfulFetch : Math.min(state.lastSuccessfulFetch, state.sourceDataTimestamp ?? state.lastSuccessfulFetch));
    if (!state.expectedUpdateInterval) return "fresh";
    if (age > state.expectedUpdateInterval * 3) return "stale";
    return age > state.expectedUpdateInterval * 1.5 ? "delayed" : "fresh";
  }
  class ProviderRunner {
    constructor(source, { now = Date.now, log = () => {}, freshnessBasis = "source" } = {}) {
      this.source = source; this.now = now; this.log = log;
      this.health = { ...health(source.expectedUpdateInterval), freshnessBasis };
    }
    async run(operation, retrieve) {
      const started = this.now();
      this.health.lastAttemptedFetch = started;
      try {
        const result = await retrieve();
        if (!result || !Array.isArray(result.records) || (result.sourceDataTimestamp != null && !Number.isFinite(result.sourceDataTimestamp))) throw new ProviderError("malformed", this.source.id, operation);
        Object.assign(this.health, { lastSuccessfulFetch: this.now(), sourceDataTimestamp: result.sourceDataTimestamp ?? null, lastError: result.rejectedRecords ? new ProviderError("malformed", this.source.id, operation).toJSON() : null, consecutiveFailures: 0, available: true });
        this.emit({ operation, duration: this.now() - started, success: true, sourceTimestamp: this.health.sourceDataTimestamp, records: result.records.length, freshness: freshness(this.health, this.now()) });
        return { ...result, health: { ...this.health, freshness: freshness(this.health, this.now()) } };
      } catch (error) {
        const typed = providerError(error, this.source.id, operation);
        this.health.lastError = typed.toJSON(); this.health.consecutiveFailures++;
        this.emit({ operation, duration: this.now() - started, success: false, error: typed.toJSON(), freshness: freshness(this.health, this.now()) });
        throw typed;
      }
    }
    emit(context) { try { this.log({ provider: this.source.id, ...context }); } catch { /* diagnostics must not break retrieval */ } }
  }
  /**
   * Reads every row. A few that cannot be read are left out and counted, so that one odd entry does not hide the others.
   * When many fail, the source itself has changed and that is an error. providers/entries.py does the same in Python.
   */
  function readEach(rows, read, provider, operation = "normalize") {
    const records = [];
    let unreadable = 0;
    for (const row of rows) {
      try { const record = read(row); if (record) records.push(record); }
      catch { unreadable += 1; }
    }
    if (unreadable > Math.max(3, Math.floor(rows.length / 20)) || (unreadable && unreadable === rows.length)) throw new ProviderError("malformed", provider, operation);
    return { records, unreadable };
  }
  /** How a result says that entries were left out; nothing when all were read. */
  const leftOut = (unreadable, fetchedAt) => unreadable ? { components: [{ id: "entries", lastSuccessfulFetch: fetchedAt, unreadable, error: { code: "malformed", status: null } }] } : {};
  /** The same for a batch that is ready for use, in place: `check` throws for a record that cannot be used. */
  function keepReadable(batch, check, provider, fetchedAt = Date.now()) {
    const seen = new Set();
    const { records, unreadable } = readEach(batch.records, (record) => { check(record); if (seen.has(record.id)) throw new TypeError("Repeated ID"); seen.add(record.id); return record; }, provider, "local_response");
    if (batch.observations?.length) batch.observations = readEach(batch.observations, (record) => { check(record); return record; }, provider, "local_response").records;
    if (!unreadable) return batch;
    const others = (batch.components || []).filter((part) => part.id !== "entries"), before = batch.components?.find((part) => part.id === "entries")?.unreadable || 0;
    return Object.assign(batch, { records, components: [...others, ...leftOut(before + unreadable, fetchedAt).components] });
  }
  function provenance(source, { fetchedAt, upstreamId = null, observedAt = null, updatedAt = null, transformations = [] }) {
    if (!Number.isFinite(fetchedAt)) throw new TypeError("A fetch timestamp is required");
    for (const value of [observedAt, updatedAt]) if (value != null && !Number.isFinite(value)) throw new TypeError("Invalid provenance timestamp");
    return { provider: source.id, sourceAuthority: source.authority, sourceUrl: source.homepage, upstreamId: upstreamId == null ? null : String(upstreamId), fetchedAt, observedAt, updatedAt, transformations: [...transformations] };
  }
  function event({ id, kind, provider, sourceAuthority, provenance: origin, geometry = null, observedAt = null, updatedAt = null, validFrom = null, validTo = null, sourceSeverity = null, displayPriority = "normal", domainPayload }) {
    if (!id || !kind || !provider || !origin || origin.provider !== provider || origin.sourceAuthority !== sourceAuthority || !domainPayload || typeof domainPayload !== "object") throw new TypeError("Invalid event envelope");
    if (!sourceAuthority || !Number.isFinite(origin.fetchedAt) || !Array.isArray(origin.transformations) || !origin.transformations.every((v) => typeof v === "string") || Array.isArray(domainPayload)) throw new TypeError("Invalid event provenance/payload");
    for (const value of [origin.observedAt, origin.updatedAt, observedAt, updatedAt, validFrom, validTo]) if (value != null && !Number.isFinite(value)) throw new TypeError("Invalid event timestamp");
    if (!["low", "normal", "high", "urgent"].includes(displayPriority)) throw new TypeError("Invalid display priority");
    const normalizedGeometry = geometry == null ? null : C.normalizeGeometry(geometry);
    if (geometry != null && !normalizedGeometry) throw new TypeError("Invalid event geometry");
    return { id: String(id), kind, provider, sourceAuthority, observedAt, updatedAt, validFrom, validTo, geometry: normalizedGeometry, sourceSeverity, displayPriority, provenance: origin, domainPayload };
  }
  function provenanceFreshness(origin, now = Date.now()) {
    const source = C.getSource(origin.provider);
    return freshness({ ...health(source.expectedUpdateInterval), lastSuccessfulFetch: origin.fetchedAt, sourceDataTimestamp: origin.updatedAt ?? origin.observedAt, available: true }, now);
  }
  Object.assign(C, { readEach, leftOut, keepReadable, provenanceFreshness, ProviderError, providerError, httpError, health, freshness, ProviderRunner, provenance, event });
})();
