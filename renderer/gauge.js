(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Gauge = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // Open-bottom concentric rings on a 70-unit grid (240 degrees, starting at 150). Arc length is the
  // quota left; the white notch is where an even spend says it should be; when over that pace only
  // the stretch between the two is red, so every ring keeps its own colour.
  const CENTER = 35;
  const RINGS = [
    [],
    [[30, 7]],
    [[30, 7], [19.5, 5.5]],
    [[31.5, 6.2], [23.2, 5], [15.4, 4]],
    [[32, 5], [25, 4.4], [18.5, 3.8], [12.3, 3.2]],
    [[32.5, 4.2], [26.4, 3.8], [20.6, 3.4], [15.2, 3], [10.2, 2.5]],
    [[33, 3.6], [27.6, 3.3], [22.4, 3], [17.6, 2.7], [13.2, 2.3], [9.2, 2]]
  ];
  const MAX_RINGS = 6;

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const at = (radius, degrees) => {
    const radians = degrees * Math.PI / 180;
    return `${(CENTER + radius * Math.cos(radians)).toFixed(2)} ${(CENTER + radius * Math.sin(radians)).toFixed(2)}`;
  };
  const arc = radius => `M${at(radius, 150)}A${radius} ${radius} 0 1 1 ${at(radius, 30)}`;

  function ring(row, radius, stroke) {
    const path = arc(radius);
    const fill = row.remaining > 0
      ? `<path d="${path}" pathLength="100" stroke-dasharray="${Math.max(0.5, Math.min(100, row.remaining))} 100" stroke-width="${stroke}" stroke="${esc(row.hue)}" fill="none" stroke-linecap="butt"/>` : '';
    let deficit = '';
    if (row.over && Number.isFinite(row.marker) && row.remaining !== null && row.marker > row.remaining) {
      const from = Math.max(0, row.remaining);
      const length = Math.max(0.6, Math.min(100, row.marker) - from);
      deficit = `<path d="${path}" pathLength="100" stroke-dasharray="${length} 100" stroke-dashoffset="${-from}" stroke-width="${stroke}" stroke="#ff5a5f" fill="none"/>`;
    }
    let notch = '';
    if (Number.isFinite(row.marker) && row.marker > 0 && row.marker < 100) {
      const degrees = 150 + 240 * row.marker / 100;
      notch = `<path d="M${at(radius - stroke / 2 - 1.3, degrees)}L${at(radius + stroke / 2 + 1.3, degrees)}" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/>`;
    }
    return `<path d="${path}" stroke-width="${stroke}" stroke="rgba(255,255,255,.12)" fill="none"/>${fill}${deficit}${notch}`;
  }

  function tone(row) {
    if (!row || row.remaining === null) return 'off';
    return row.over || row.remaining <= 15 ? 'critical' : row.remaining <= 35 ? 'warning' : 'normal';
  }

  function glyph(rows) {
    const shown = rows.slice(0, MAX_RINGS);
    const first = shown[0];
    const number = first && first.remaining !== null ? first.remaining : '–';
    const layout = RINGS[shown.length];
    const spacing = shown.length <= 2 ? 14 : shown.length === 3 ? 9.5 : shown.length === 4 ? 8 : 6.6;
    const dots = shown.map((row, index) => {
      const x = (CENTER + (index - (shown.length - 1) / 2) * spacing).toFixed(1);
      const r = shown.length >= 5 ? 2 : 2.6;
      const alert = Number.isFinite(row.session) && row.session <= 35
        ? `<circle cx="${x}" cy="60" r="${r + 1.7}" fill="none" stroke="${row.session <= 15 ? '#ff5a5f' : '#ffb347'}" stroke-width="1"/>` : '';
      const dot = row.needsLogin
        ? `<circle cx="${x}" cy="60" r="${r}" fill="none" stroke="${esc(row.hue)}" stroke-width="1.1"/>`
        : `<circle cx="${x}" cy="60" r="${r}" fill="${esc(row.hue)}"/>`;
      return dot + alert;
    }).join('');
    const size = shown.length >= 5 ? (number >= 100 ? 8 : 10) : shown.length >= 3 ? (number >= 100 ? 11 : 14) : (number >= 100 ? 15 : 21);
    const colour = { off: 'rgba(255,255,255,.45)', critical: '#ff5a5f', warning: '#ffb347', normal: '#fff' }[tone(first)];
    return `<svg viewBox="0 0 70 70" width="100%" height="100%" aria-hidden="true">${shown.map((row, i) => ring(row, ...layout[i])).join('')}${dots}` +
      `<text x="35" y="35" text-anchor="middle" dominant-baseline="central" font-size="${size}" font-weight="700" fill="${colour}" font-family="system-ui,sans-serif">${number}</text></svg>`;
  }

  function resetText(resetsAt, nowSeconds) {
    if (!Number.isFinite(resetsAt)) return '';
    const seconds = resetsAt - nowSeconds;
    if (seconds <= 0) return '即将重置';
    const minutes = Math.ceil(seconds / 60);
    if (minutes < 60) return `${minutes} 分钟后重置`;
    if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ''}后重置`;
    const date = new Date(resetsAt * 1000);
    return `${['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()]} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')} 重置`;
  }

  function rows(list, nowSeconds) {
    return list.map(row => {
      const cls = [row.remaining === null ? 'off' : row.over ? 'over' : ''].filter(Boolean).join(' ');
      const session = Number.isFinite(row.session) ? `<em class="${row.session <= 15 ? 'critical' : row.session <= 35 ? 'warning' : ''}">5h ${row.session}%</em>` : '';
      const value = row.needsLogin ? `<a class="login" data-login="${esc(row.profileId)}">点击登录</a>` : `<span class="pct">${row.remaining === null ? '--' : `${row.remaining}%`}</span>`;
      const sub = row.needsLogin || row.remaining === null ? '' : resetText(row.resetsAt, nowSeconds);
      return `<div class="row ${cls}"><i style="background:${row.needsLogin ? 'transparent' : esc(row.hue)};border-color:${esc(row.hue)}"></i><div class="who"><b>${esc(row.name)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>${session}${value}</div>`;
    }).join('');
  }

  return { glyph, rows, ring, arc, tone, resetText, RINGS, MAX_RINGS, esc };
});
