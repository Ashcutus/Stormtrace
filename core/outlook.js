(() => {
  "use strict";
  // Is a storm or rain coming to this place? The window and the background watch ask the same questions here.
  const C = globalThis.StormtraceCore, MINUTE = 60000;
  // The tracker looks at storms up to 150 miles away and at the lightning around them.
  const TRACK_MILES = 270, TRACK_MS = 65 * MINUTE, TRACK_CELLS = 8000, SEEN_MS = 30 * MINUTE, STORM_ALERT_PAUSE_MS = 60 * MINUTE, RAIN_CHECK_MS = 10 * MINUTE;
  const RAIN_REASONS = {
    "no-source": ["No rain timing here", "No free radar covers this place."],
    decoder: ["Rain timing needs the radar setup", "Open Radar in Stormtrace and set it up once."],
    stale: ["No rain timing right now", "The newest radar picture is too old."],
    "too-far": ["No rain timing right now", "The radar does not see far enough around this place."],
    unavailable: ["No rain timing right now", "The radar could not be read. Stormtrace keeps trying."],
    unsupported: ["No rain timing in this setup", "It needs Stormtrace's Node.js service."],
  };

  /**
   * The storm that matters most to this place, with its line for the card. Null means there is nothing to say, never that
   * nothing is coming: about a third of all lightning is born on the spot. It needs all recent cells, also those far away,
   * because the newest one of each satellite tells how far that satellite has reported.
   */
  function stormOutlook({ cells, place, radiusMiles, now }) {
    if (!place) return null;
    const result = cells.length ? C.approachingStorm({ cells, place, radiusMiles, now }) : null;
    if (!result) return null;
    const inside = result.state === "approaching" && cells.some((cell) => cell.latest > now - SEEN_MS && Math.abs(cell.lat - place.lat) < 1 && C.milesBetween(place, cell) <= radiusMiles);
    const line = C.stormLine(result, { now, radiusMiles, inside });
    return line ? { result, line, inside } : null;
  }
  /** The lightning that shows how the storms around a place move, for whoever watches next: without it their way is unknown for half an hour. */
  const stormHistory = (cells, place, now) => cells.filter((cell) => C.isRecentCell(cell) && cell.latest >= now - TRACK_MS && C.milesBetween(place, cell) <= TRACK_MILES).sort((a, b) => b.latest - a.latest).slice(0, TRACK_CELLS);
  /** Only a storm whose way is known well enough, and one alert an hour: it is an estimate, not a warning. Lightning that is here already has an alert of its own. */
  const stormAlertDue = (storm, lastStormAt, now) => storm?.result.state === "approaching" && !storm.inside && storm.result.confidence !== "low" && Boolean(storm.result.arrival) && Math.abs(now - lastStormAt) >= STORM_ALERT_PAUSE_MS;
  const stormAlertText = ({ line }) => ({ title: line.title, body: `${line.detail} Not an official warning.` });

  /** One check that failed does not wipe what the last one found: that says itself when it is out of date. */
  const nextRain = (before, answer) => answer.reason === "unavailable" && before?.result ? { ...answer, result: before.result } : answer;
  /** What the radar says now, or null. A reason why it says nothing is only worth a line where there is room for it. */
  function rainStatus(answer, now, { reasons = false, time } = {}) {
    if (!answer) return null;
    const line = answer.result ? C.rainLine(answer.result, { now, time }) : null;
    if (line || !reasons || !answer.reason) return line;
    const [title, detail] = RAIN_REASONS[answer.reason] || RAIN_REASONS.unavailable;
    return { title, detail, urgent: false };
  }
  Object.assign(C, { RAIN_CHECK_MS, stormOutlook, stormHistory, stormAlertDue, stormAlertText, nextRain, rainStatus });
})();
