// Bar alert state reported by the open window to the local server, so the
// Omarchy bar widget can show it through /api/health. Values are bounded and
// expire on their own: a closed or crashed window cannot leave a stale alert.
export const BAR_ALERT_KINDS = ["lightning", "warning", "flood", "earthquake"];
export const BAR_ALERT_MAX_MS = 15 * 60 * 1000;

export function sanitizeBarStatus(value, now = Date.now()) {
  if (value === null || value?.alert === null) return null;
  const alert = value?.alert;
  if (!alert || typeof alert !== "object" || !BAR_ALERT_KINDS.includes(alert.kind)) throw new TypeError("invalid bar alert");
  const until = Number(alert.until);
  if (!Number.isFinite(until) || until <= now || until > now + BAR_ALERT_MAX_MS) throw new TypeError("invalid bar alert expiry");
  const title = typeof alert.title === "string" ? alert.title.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 140) : "";
  return { kind: alert.kind, title, until };
}

const LINE_IDS = ["place", "lightning", "storm", "rain", "warning", "flood", "earthquake", "clear", "failed"];
const plain = (value, limit) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit) : "";
/** The lines of the card under the bar icon. They expire like the alert, so an old summary is never shown as current. */
export function sanitizeGlance(value, now = Date.now()) {
  if (value == null) return null;
  const until = Number(value.until);
  if (!Array.isArray(value.lines) || value.lines.length > 10 || !Number.isFinite(until) || until <= now || until > now + BAR_ALERT_MAX_MS) throw new TypeError("invalid summary");
  return { until, lines: value.lines.map((line) => {
    const title = plain(line?.title, 140);
    if (!LINE_IDS.includes(line?.id) || !title) throw new TypeError("invalid summary line");
    return { id: line.id, title, detail: plain(line.detail, 280), urgent: line.urgent === true };
  }) };
}
export function currentGlance(glance, now = Date.now()) { return glance && glance.until > now ? glance.lines : null; }

export function currentBarAlert(alert, now = Date.now()) {
  return alert && alert.until > now ? { kind: alert.kind, title: alert.title } : null;
}
