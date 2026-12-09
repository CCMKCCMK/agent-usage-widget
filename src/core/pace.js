'use strict';
// Even-spend pace of a multi-day quota window: the share that "should" be used by now is the
// share of the window already elapsed since *that window's own* reset. Times are unix seconds.
const MINIMUM_WINDOW_MINUTES = 2 * 24 * 60;

// A reading whose reset has passed describes a window that no longer exists. Assume the fresh one
// (nothing used, next reset one length later) until the next reading arrives.
function roll(usedPercent, resetsAt, windowMinutes, nowSeconds) {
  if (!Number.isFinite(resetsAt) || !(windowMinutes > 0)) return { used: usedPercent, resetsAt };
  if (resetsAt > nowSeconds) return { used: usedPercent, resetsAt };
  const length = windowMinutes * 60;
  const periods = Math.floor((nowSeconds - resetsAt) / length) + 1;
  return { used: 0, resetsAt: resetsAt + periods * length };
}

function computePace(usedPercent, resetsAt, windowMinutes, nowSeconds) {
  const rolled = roll(usedPercent, resetsAt, windowMinutes, nowSeconds);
  if (!Number.isFinite(rolled.resetsAt) || !(windowMinutes >= MINIMUM_WINDOW_MINUTES)) return null;
  const length = windowMinutes * 60;
  const elapsed = Math.min(length, Math.max(0, length - (rolled.resetsAt - nowSeconds)));
  const days = Math.round(windowMinutes / 1440);
  const day = Math.min(days, Math.max(1, Math.floor(elapsed / 86400) + 1));
  const allowed = 100 * elapsed / length;
  const used = Math.min(100, Math.max(0, rolled.used));
  return { day, days, allowed, used, over: used > allowed, overBy: Math.max(0, used - allowed), marker: 100 - allowed };
}

module.exports = { MINIMUM_WINDOW_MINUTES, roll, computePace };
