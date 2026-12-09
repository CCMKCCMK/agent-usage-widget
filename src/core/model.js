'use strict';
const { roll, computePace } = require('./pace');

// Snapshot: { id, provider, name, label, hue, state: ok|stale|needsLogin|error|checking, plan,
//             updatedAt, windows: [{ key, label, usedPercent, resetsAt, windowMinutes }], error, hint }

function windowView(window, nowSeconds) {
  const rolled = roll(window.usedPercent, window.resetsAt, window.windowMinutes, nowSeconds);
  const percent = Math.max(0, Math.min(100, Math.round(rolled.used)));
  return {
    key: window.key, label: window.label, percent, resetsAt: rolled.resetsAt,
    windowMinutes: window.windowMinutes, pace: computePace(window.usedPercent, window.resetsAt, window.windowMinutes, nowSeconds)
  };
}

// One ring per account. The weekly window (the one that is paced) drives the ring when there is
// one; otherwise the tightest window does. A short session window stays visible as `session`.
function gaugeRow(snapshot, nowSeconds) {
  const identity = { id: snapshot.id, provider: snapshot.provider, name: snapshot.label ? `${snapshot.name} · ${snapshot.label}` : snapshot.name, hue: snapshot.hue, state: snapshot.state };
  const views = (snapshot.windows || []).filter(w => Number.isFinite(w.usedPercent)).map(w => windowView(w, nowSeconds));
  if (!views.length) {
    return { ...identity, remaining: null, marker: null, over: false, session: null, needsLogin: snapshot.state === 'needsLogin', windows: [] };
  }
  const weekly = views.filter(v => v.pace && !/^model:|^seven_day_/.test(v.key));
  const budget = weekly.length ? weekly.reduce((a, b) => (b.percent > a.percent ? b : a)) : null;
  const driver = budget || views.reduce((a, b) => (b.percent > a.percent ? b : a));
  const remaining = 100 - driver.percent;
  const sessions = budget ? views.filter(v => !v.pace) : [];
  return {
    ...identity, remaining,
    marker: budget ? budget.pace.marker : null,
    resetsAt: driver.resetsAt ?? null,
    over: Boolean(budget && budget.pace.over),
    session: sessions.length ? 100 - Math.max(...sessions.map(v => v.percent)) : null,
    needsLogin: false, windows: views
  };
}

function gaugeRows(snapshots, nowSeconds = Date.now() / 1000) {
  return snapshots.map(s => gaugeRow(s, nowSeconds));
}

// True when a reading's window has already reset, so a fresh one should be asked for.
function hasExpiredReading(snapshots, nowSeconds = Date.now() / 1000) {
  return snapshots.some(s => (s.windows || []).some(w => Number.isFinite(w.resetsAt) && w.windowMinutes > 0 && w.resetsAt <= nowSeconds));
}

module.exports = { windowView, gaugeRow, gaugeRows, hasExpiredReading };
