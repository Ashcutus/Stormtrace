// How wrong this computer's clock is. A page may not read the time in a server's answer, so the local server does. The
// address is the public archive the lightning comes from, and nothing is sent along. providers/clock.py does the same.
const ADDRESS = "https://noaa-goes19.s3.amazonaws.com/", TIMEOUT_MS = 8000, SMALL_MS = 5000;

/** Milliseconds to add to this computer's clock: 0 when it is right to within a few seconds, null when that is unknown. */
export async function clockOffset({ fetch: fetcher = (...args) => globalThis.fetch(...args), now = Date.now } = {}) {
  const asked = now();
  let headers;
  try { ({ headers } = await fetcher(ADDRESS, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) })); }
  catch { return null; }
  const taken = now() - asked, date = Date.parse(headers.get("date") ?? "");
  // An answer from a cache has an old time, and one that took long, or that the computer slept through, says too little.
  if (!Number.isFinite(date) || headers.get("age") !== null || taken < 0 || taken > TIMEOUT_MS) return null;
  // The header has whole seconds, and it was written somewhere between the question and the answer.
  const offset = Math.round(date + 500 - (asked + taken / 2));
  return Math.abs(offset) < SMALL_MS + taken / 2 ? 0 : offset;
}
