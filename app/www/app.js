/* DS3 – live weight and fuel movement tracking for the DS3 vessel (read only) */
(function () {
  'use strict';

  const REPO = 'm9r1u5/DS3';
  const LIVE_MS = 500;
  const STALE_MS = 4000;
  const $ = (id) => document.getElementById(id);
  const C = window.Capacitor;
  const isNative = !!(C && C.isNativePlatform && C.isNativePlatform());

  const store = {
    get(k, d) { try { const v = localStorage.getItem('ds3.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('ds3.' + k, JSON.stringify(v)); } catch (e) {} }
  };

  // When the page comes from the PC program itself (http://pc:8091) use that address.
  const servedByBridge = !isNative && location.protocol === 'http:' && !!location.host;
  let bridgeUrl = store.get('url', servedByBridge ? location.host : '');
  let demo = store.get('demo', !bridgeUrl);
  if (/[?&]demo=1/.test(location.search)) demo = true;

  let live = null;          // last /api/live answer
  let lastOk = 0, lastErr = '';
  let tab = 'live';

  // ---------- helpers ----------
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = (n) => String(n).padStart(2, '0');
  const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const p = k.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const niceD = (k) => parseKey(k).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const shortD = (k) => parseKey(k).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
  const hm = (iso) => (iso || '').slice(11, 16);
  const unit = () => (live && live.live && live.live.unit) || 'kg';
  const dpOf = () => { const d = live && live.live ? live.live.dp : 1; return Math.min(Math.max(d || 0, 0), 2); };
  const density = () => (live && live.density) || 0;

  function fmt(v, dp) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    dp = dp === undefined ? dpOf() : dp;
    return Number(v).toLocaleString('en-ZA', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }
  function signed(v, dp) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    dp = dp === undefined ? dpOf() : dp;
    const r = Number(Math.abs(v).toFixed(dp));
    return (r === 0 ? '' : v > 0 ? '+' : '−') + fmt(Math.abs(v), dp);
  }
  function litres(kg) { const d = density(); return d > 0 && kg !== null && kg !== undefined ? kg / d : null; }
  function lt(kg, sign) { const l = litres(kg); if (l === null) return ''; return (sign ? signed(l, 0) : fmt(l, 0)) + ' L'; }
  const csvNum = (v, dp) => (v === null || v === undefined || isNaN(v) ? '' : Number(v).toFixed(dp === undefined ? 1 : dp));
  const csvTxt = (t) => '"' + String(t == null ? '' : t).replace(/"/g, '""') + '"';

  // ---------- seven segment display (same as the Scales app) ----------
  const SEG = {
    '0': 'abcdef', '1': 'bc', '2': 'abdeg', '3': 'abcdg', '4': 'bcfg', '5': 'acdfg', '6': 'acdefg', '7': 'abc',
    '8': 'abcdefg', '9': 'abcdfg', '-': 'g', ' ': '', 'o': 'cdeg', 'L': 'def', 'E': 'adefg', 'r': 'eg', 'n': 'ceg', 'd': 'bcdeg', 'A': 'abcefg', 'C': 'adef', 'P': 'abefg', 'U': 'bcdef', 't': 'defg'
  };
  const T = 8;
  const hseg = (x, y, l) => `${x},${y} ${x + T / 2},${y - T / 2} ${x + l - T / 2},${y - T / 2} ${x + l},${y} ${x + l - T / 2},${y + T / 2} ${x + T / 2},${y + T / 2}`;
  const vseg = (x, y, l) => `${x},${y} ${x + T / 2},${y + T / 2} ${x + T / 2},${y + l - T / 2} ${x},${y + l} ${x - T / 2},${y + l - T / 2} ${x - T / 2},${y + T / 2}`;
  const GEOM = { a: hseg(10, 8, 36), g: hseg(10, 50, 36), d: hseg(10, 92, 36), f: vseg(8, 10, 38), b: vseg(48, 10, 38), e: vseg(8, 52, 38), c: vseg(48, 52, 38) };
  const digits = [];
  function buildLed() {
    const ns = 'http://www.w3.org/2000/svg';
    for (let i = 0; i < 6; i++) {
      const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '-2 0 66 102');
      const g = document.createElementNS(ns, 'g'); g.setAttribute('transform', 'skewX(-6) translate(8 0)');
      const segs = {};
      for (const k of 'abcdefg') { const p = document.createElementNS(ns, 'polygon'); p.setAttribute('points', GEOM[k]); p.setAttribute('class', 'seg'); g.appendChild(p); segs[k] = p; }
      const dp = document.createElementNS(ns, 'circle'); dp.setAttribute('cx', 58); dp.setAttribute('cy', 93); dp.setAttribute('r', 4.5); dp.setAttribute('class', 'seg');
      g.appendChild(dp); segs.dp = dp; svg.appendChild(g); $('ledDigits').appendChild(svg); digits.push(segs);
    }
  }
  function showLed(text) {
    const cells = [];
    for (const ch of text) { if (ch === '.' && cells.length) cells[cells.length - 1].dp = true; else cells.push({ ch, dp: false }); }
    while (cells.length < 6) cells.unshift({ ch: ' ', dp: false });
    cells.slice(-6).forEach((c, i) => {
      const on = SEG[c.ch] !== undefined ? SEG[c.ch] : '';
      for (const k of 'abcdefg') digits[i][k].classList.toggle('on', on.includes(k));
      digits[i].dp.classList.toggle('on', c.dp);
    });
  }
  function ledText(v, dp) {
    if (v === null || v === undefined || isNaN(v)) return '------';
    let s = Math.abs(v).toFixed(dp);
    const neg = v < 0;
    if (s.replace('.', '').length + (neg ? 1 : 0) > 6) { s = Math.abs(v).toFixed(0); if (s.length + (neg ? 1 : 0) > 6) return neg ? '-oL' : 'oL'; }
    return (neg ? '-' : '') + s;
  }

  // ---------- talking to the PC program (or the demo) ----------
  function baseUrl(u) {
    u = (u || '').trim().replace(/\/+$/, '');
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    return u;
  }
  async function fetchJson(url, ms, opts) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 4000);
    try {
      const r = await fetch(url, Object.assign({ signal: ctl.signal, cache: 'no-store' }, opts || {}));
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  async function api(path, params, ms) {
    if (demo) return Demo.api(path, params || {});
    if (!bridgeUrl) throw new Error('Set the PC program address in Settings');
    const q = params ? '?' + Object.keys(params).map((k) => k + '=' + encodeURIComponent(params[k])).join('&') : '';
    return fetchJson(baseUrl(bridgeUrl) + path + q, ms || 6000);
  }
  async function post(path, body) {
    if (demo) return Demo.post(path, body);
    return fetchJson(baseUrl(bridgeUrl) + path, 8000, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  }

  // ---------- LIVE ----------
  let liveBusy = false;
  async function pollLive() {
    if (liveBusy || (!demo && !bridgeUrl)) return;
    liveBusy = true;
    try {
      live = await api('/api/live', null, 3000);
      lastOk = Date.now(); lastErr = '';
      if (live.name) { $('title').textContent = live.name; document.title = live.name; }
    } catch (e) {
      lastErr = e.name === 'AbortError' ? 'PC program not answering' : (e.message || 'Error');
    } finally { liveBusy = false; }
  }
  const fresh = () => !!live && Date.now() - lastOk < STALE_MS;

  function renderConn() {
    const c = $('conn'); c.className = 'conn';
    if (demo) { c.classList.add('demo'); $('connText').textContent = 'Demo'; }
    else if (!bridgeUrl) { c.classList.add('bad'); $('connText').textContent = 'Not set up'; }
    else if (fresh() && live.demo) { c.classList.add('demo'); $('connText').textContent = 'Demo (PC)'; }
    else if (fresh() && live.live && live.live.online) { c.classList.add('ok'); $('connText').textContent = 'Live'; }
    else if (fresh()) { c.classList.add('bad'); $('connText').textContent = 'No indicator'; }
    else { c.classList.add('bad'); $('connText').textContent = 'Offline'; }
  }

  function renderLive() {
    renderConn();
    if (tab !== 'live') return;
    const lv = live && live.live;
    const ok = fresh() && lv && lv.online;
    const flash = Math.floor(Date.now() / 700) % 2 === 0;
    $('ledUnit').textContent = unit();
    if (!live) showLed(flash ? '------' : '');
    else if (!ok) showLed(flash ? '------' : ' Err ');
    else if (lv.overflow) showLed(flash ? 'oL' : '');
    else showLed(ledText(lv.gross, lv.dp));
    $('stStable').classList.toggle('on', !!(ok && lv.stable));
    $('stZero').classList.toggle('on', !!(ok && lv.zero));
    $('stNet').classList.toggle('on', !!(ok && lv.tare));
    $('stIn').classList.toggle('on', !!(ok && live.state === 'in'));
    $('stOut').classList.toggle('on', !!(ok && live.state === 'out'));

    // not connected to the scale yet: point to the IP box
    const sb = $('setupBanner');
    let bh = '';
    if (!demo && bridgeUrl && fresh() && live.demo) bh = '🔌 Not connected to the scale yet<small>Tap here to enter the scale\'s IP address. Until then the weights are made up (demo).</small>';
    else if (!demo && bridgeUrl && fresh() && lv && !lv.online) bh = '🔌 Can\'t reach the scale<small>Tap here to check the scale\'s IP address.</small>';
    sb.hidden = !bh;
    if (bh && sb.dataset.h !== bh) { sb.innerHTML = bh; sb.dataset.h = bh; }

    // movement state
    const s = $('state');
    let cls = '', html = '';
    if (!demo && !bridgeUrl) { cls = 'off'; html = '⚙ <span>Open Settings and enter the PC program address.</span>'; }
    else if (!fresh()) { cls = 'off'; html = `⚠ <span>Can't reach the PC program<small>${esc(lastErr || 'Waiting…')}</small></span>`; }
    else if (!lv.online) { cls = 'off'; html = `⚠ <span>No reading from the indicator<small>${esc(lv.error || '')} — movements are not being recorded</small></span>`; }
    else if (live.state === 'in') { cls = 'in'; html = `<span class="big">▲</span><span>FUEL IN ${signed(live.sofar)} ${unit()} <small>${lt(live.sofar, true)} since ${hm(live.since)} – still moving</small></span>`; }
    else if (live.state === 'out') { cls = 'out'; html = `<span class="big">▼</span><span>FUEL OUT ${signed(live.sofar)} ${unit()} <small>${lt(live.sofar, true)} since ${hm(live.since)} – still moving</small></span>`; }
    else if (live.state === 'starting') { html = '⏳ <span>Waiting for a steady weight…<small>Tracking starts once the weight is steady</small></span>'; }
    else { html = `✔ <span>At rest<small>No fuel moving${live.demo ? ' · PC program is in demo mode (' + esc(live.demoReason) + ')' : ''}</small></span>`; }
    s.className = 'state ' + cls;
    // the tank card shows at rest / in / out; this line is only for problems and start-up
    s.hidden = !(cls === 'off' || (live && live.state === 'starting'));
    if (s.dataset.h !== html) { s.innerHTML = html; s.dataset.h = html; }
    renderTank(ok, lv);

    // today
    const t = live && live.today;
    $('todayDate').textContent = t ? niceD(t.date) : '';
    const g = t ? sumCells(t.open, t.in, t.nIn, t.out, t.nOut, t.close, t.variance, 'Now') : '';
    if ($('todayGrid').dataset.h !== g) { $('todayGrid').innerHTML = g; $('todayGrid').dataset.h = g; }

    const rec = live && live.recent ? live.recent.map(mvHtml).join('') || '<p class="small">No movements in the last 7 days.</p>' : '';
    if ($('recent').dataset.h !== rec) { $('recent').innerHTML = rec; $('recent').dataset.h = rec; }
  }

  // ---------- the tank picture ----------
  const DEF_VESSEL = { diameter: 2.5, straight: 5.21, cone: 1.0, pumpIn: 360, pumpOut: 240, lowPct: 15 };
  let tankKey = '';
  function vessel() { return Object.assign({}, DEF_VESSEL, (live && live.vessel) || {}); }
  function tankGeo(v) {
    const R = v.diameter / 2, A = Math.PI * R * R, Vc = A * v.cone / 3, Vt = Vc + A * v.straight; // m³
    const sc = Math.min(86 / v.diameter, 213 / (v.straight + v.cone));
    const w = v.diameter * sc / 2, coneTop = 247 - v.cone * sc, top = coneTop - v.straight * sc;
    const hOf = (fr) => { const vol = Math.max(0, Math.min(1, fr)) * Vt; return vol <= Vc && Vc > 0 ? v.cone * Math.cbrt(vol / Vc) : v.cone + (vol - Vc) / A; };
    const yOf = (fr) => +(247 - hOf(fr) * sc).toFixed(1);
    return { Vt, hOf, yOf, w, top, coneTop };
  }
  function renderTank(ok, lv) {
    const v = vessel(), g = tankGeo(v), name = (live && live.name) || 'DS3';
    const key = JSON.stringify(v) + name;
    if (key !== tankKey) {   // shape only changes when the settings change
      tankKey = key;
      const L = (85 - g.w).toFixed(1), Rr = (85 + g.w).toFixed(1);
      const shell = `M${L} ${g.top.toFixed(1)} H${Rr} V${g.coneTop.toFixed(1)} L85 247 L${L} ${g.coneTop.toFixed(1)} Z`;
      $('tkShell').setAttribute('d', shell); $('tkClip').setAttribute('d', shell);
      const inl = `M12 140 V${(g.top - 12).toFixed(1)} H${(85 - g.w + 12).toFixed(1)} V${(g.top + 2).toFixed(1)}`;
      $('tkIn').setAttribute('d', inl); $('tkInFlow').setAttribute('d', inl);
      const mid = (g.top + (g.coneTop - g.top) * 0.5).toFixed(1);
      $('tkSeam').setAttribute('y1', mid); $('tkSeam').setAttribute('y2', mid);
      $('tkName').setAttribute('y', (g.top + (g.coneTop - g.top) * 0.4).toFixed(1)); $('tkName').textContent = name;
      $('tkMarks').innerHTML = [0.25, 0.5, 0.75].map((f) => `<line x1="40" x2="130" y1="${g.yOf(f)}" y2="${g.yOf(f)}"/>`).join('');
      $('tank').setAttribute('aria-label', name + ' vessel');
    }
    const dens = density() > 0 ? density() : 0.835;
    const totalL = g.Vt * 1000;
    const L = ok ? Math.max(0, lv.gross / dens) : null;
    const fr = L === null ? 0 : Math.min(1, L / totalL);
    const y = g.yOf(fr);
    $('tkFuel').setAttribute('y', y); $('tkFuel').setAttribute('height', Math.max(0, 252 - y));
    $('tkSurf').setAttribute('y1', y); $('tkSurf').setAttribute('y2', y);
    $('tkSurf').style.display = L ? '' : 'none';
    $('tkArrow').setAttribute('d', L === null ? '' : `M${(85 + g.w + 3).toFixed(1)} ${y} l7 -5 v10 z`);
    const low = L !== null && fr * 100 < v.lowPct;
    $('fuelA').setAttribute('stop-color', low ? '#b8401c' : '#c77d0a'); $('fuelC').setAttribute('stop-color', low ? '#b8401c' : '#c77d0a');
    $('fuelB').setAttribute('stop-color', low ? '#ff7b54' : '#f7b23b'); $('tkSurf').setAttribute('stroke', low ? '#ff7b54' : '#f7b23b');
    $('tkPct').textContent = L === null ? '–' : Math.round(fr * 100) + '%';
    $('tkPct').classList.toggle('low', low);
    $('tkL').textContent = L === null ? '–' : fmt(L, 0) + ' L';
    $('tkRoom').textContent = L === null ? '–' : fmt(Math.max(0, totalL - L), 0) + ' L';
    $('tkLevel').textContent = L === null ? '–' : '≈ ' + g.hOf(fr).toFixed(1).replace('.', ',') + ' m';
    const st = ok ? live.state : '';
    $('tkInFlow').setAttribute('opacity', st === 'in' ? 1 : 0);
    $('tkOutFlow').setAttribute('opacity', st === 'out' ? 1 : 0);

    // chip: at rest / fuel in / fuel out, with flow and time left
    let cls = '', t = '–', sub = '';
    if (!ok) { t = 'No reading'; sub = 'Waiting for the scale'; }
    else if (st === 'in' || st === 'out') {
      const inn = st === 'in';
      cls = (inn ? 'in' : 'out') + ' pulse';
      t = (inn ? '▲ Fuel in  ' : '▼ Fuel out  ') + signed(live.sofar, 0) + ' ' + unit();
      const pump = inn ? v.pumpIn : v.pumpOut;
      const fl = live.flowPerMin === null || live.flowPerMin === undefined ? null : Math.abs(live.flowPerMin) / dens;
      if (fl && fl > 1) {
        const left = inn ? Math.max(0, totalL - L) / fl : L / fl;
        sub = `${fmt(fl, 0)} L/min (pump ${fmt(pump, 0)}) · ${inn ? 'full' : 'empty'} in ${left < 90 ? Math.max(1, Math.round(left)) + ' min' : (left / 60).toFixed(1).replace('.', ',') + ' h'}`;
        if (pump > 0 && fl < pump * 0.7) { cls += ' slow'; sub += ' · slower than the pump – check pump / filter'; }
      } else sub = (lt(live.sofar, true) ? lt(live.sofar, true) + ' · ' : '') + 'since ' + hm(live.since);
      if (low) t += '  ·  Low';
    } else if (low) { cls = 'low'; t = 'Low level'; sub = `Below ${fmt(v.lowPct, 0)} % – order fuel`; }
    else if (st === 'starting') { t = 'Starting'; sub = 'Waiting for a steady weight'; }
    else { t = 'At rest'; sub = 'No fuel moving' + (live.demo ? ' · demo' : ''); }
    const chip = $('tkChip');
    chip.className = 'chip ' + cls;
    $('tkChipT').textContent = t; $('tkChipS').textContent = sub;
  }

  function sumCells(open, inn, nIn, out, nOut, close, variance, closeLabel) {
    const u = unit();
    const vc = variance === null || variance === undefined ? '' : Math.abs(variance) >= ((live && live.minMovement) || 20) ? 'warn' : '';
    return `<div><span>Opening</span><b>${fmt(open)}</b><i>${u}${density() > 0 ? ' · ' + lt(open) : ''}</i></div>
      <div><span>In (${nIn})</span><b class="pos">${signed(inn)}</b><i>${lt(inn, true)}</i></div>
      <div><span>Out (${nOut})</span><b class="neg">${signed(-out)}</b><i>${lt(-out, true)}</i></div>
      <div><span>${closeLabel}</span><b>${fmt(close)}</b><i>${u}${density() > 0 ? ' · ' + lt(close) : ''}</i></div>
      <div><span>Expected</span><b>${open === null || open === undefined ? '—' : fmt(open + inn - out)}</b><i>opening + in − out</i></div>
      <div><span>Variance</span><b class="${vc}">${signed(variance)}</b><i>${lt(variance, true)}</i></div>`;
  }

  function mvHtml(m) {
    const inn = m.delta >= 0;
    const sameDay = (m.start || '').slice(0, 10) === (m.end || '').slice(0, 10);
    const when = `${shortD(m.end.slice(0, 10))} · ${sameDay ? hm(m.start) : shortD(m.start.slice(0, 10)) + ' ' + hm(m.start)}–${hm(m.end)}`;
    return `<div class="mv ${inn ? 'in' : 'out'}" data-id="${m.id}">
      <div class="ar">${inn ? '▲' : '▼'}</div>
      <div class="body">
        <div class="top"><span>${inn ? 'IN' : 'OUT'} ${fmt(Math.abs(m.delta))} ${esc(m.unit || unit())}</span><span>${lt(Math.abs(m.delta))}</span></div>
        <div class="sub">${when} · ${fmt(m.startWeight)} → ${fmt(m.endWeight)}</div>
        ${m.whileOff ? '<div class="flag">⚠ Happened while the PC program was off or not reading – times are approximate</div>' : ''}
        ${m.note ? `<div class="note">📝 ${esc(m.note)}</div>` : ''}
      </div></div>`;
  }

  // ---------- chart of today's weight ----------
  let trend = null, trendAt = 0;
  async function loadTrend() {
    try { trend = await api('/api/trend', { date: key(new Date()) }); trendAt = Date.now(); drawChart(); } catch (e) { /* keep old */ }
  }
  function drawChart() {
    const cv = $('chart');
    const w = cv.clientWidth || 320, h = 170, r = window.devicePixelRatio || 1;
    cv.width = w * r; cv.height = h * r;
    const g = cv.getContext('2d'); g.scale(r, r); g.clearRect(0, 0, w, h);
    const pts = (trend && trend.points) || [];
    const L = 46, R = 8, Tp = 8, B = 20;
    g.font = '10px system-ui,sans-serif'; g.fillStyle = '#8b96a1'; g.strokeStyle = '#2a3037'; g.lineWidth = 1;
    if (!pts.length) { $('chartNote').textContent = 'No readings yet today.'; return; }
    let lo = Infinity, hi = -Infinity;
    pts.forEach((p) => { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); });
    if (hi - lo < 100) { const m = (hi + lo) / 2; lo = m - 50; hi = m + 50; }
    const padv = (hi - lo) * 0.08; lo -= padv; hi += padv;
    const X = (min) => L + (w - L - R) * min / 1440, Y = (v) => Tp + (h - Tp - B) * (1 - (v - lo) / (hi - lo));
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4, y = Y(v);
      g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke();
      g.textAlign = 'right'; g.fillText(Math.round(v).toLocaleString('en-ZA'), L - 4, y + 3);
    }
    g.textAlign = 'center';
    for (let hh = 0; hh <= 24; hh += 6) { g.textAlign = hh === 24 ? 'right' : 'center'; g.fillText(pad(hh) + ':00', X(hh * 60), h - 5); }
    g.strokeStyle = '#ff3b30'; g.lineWidth = 2; g.beginPath();
    pts.forEach((p, i) => { const x = X(p[0]), y = Y(p[1]); if (i && p[0] - pts[i - 1][0] > 15) g.moveTo(x, y); else if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
    $('chartNote').textContent = 'One reading per minute, ' + unit() + '.';
  }

  // ---------- MOVEMENTS ----------
  let mData = null;
  function setRange(q) {
    const t = today();
    let a = t, b = t;
    if (q === 'yesterday') { a = b = addDays(t, -1); }
    else if (q === 'week') { a = addDays(t, -((t.getDay() + 6) % 7)); }
    else if (q === 'month') { a = new Date(t.getFullYear(), t.getMonth(), 1); }
    $('mFrom').value = key(a); $('mTo').value = key(b);
    document.querySelectorAll('#mQuick button').forEach((x) => x.classList.toggle('on', x.dataset.q === q));
    if (tab === 'moves') loadMoves();
  }
  async function loadMoves() {
    $('mMsg').textContent = 'Loading…';
    try {
      mData = await api('/api/moves', { from: $('mFrom').value, to: $('mTo').value });
      $('mMsg').textContent = '';
    } catch (e) { mData = null; $('mMsg').textContent = '✖ Could not load: ' + (e.message || e); }
    renderMoves();
  }
  function kindFilter() { return (document.querySelector('input[name=mKind]:checked') || {}).value || 'all'; }
  function filteredMoves() {
    const k = kindFilter();
    return ((mData && mData.moves) || []).filter((m) => k === 'all' || (k === 'in' ? m.delta >= 0 : m.delta < 0));
  }
  function renderMoves() {
    const list = filteredMoves();
    let inn = 0, out = 0, ni = 0, no = 0;
    list.forEach((m) => { if (m.delta >= 0) { inn += m.delta; ni++; } else { out -= m.delta; no++; } });
    $('mSum').innerHTML = mData ? `<span>${list.length} movement${list.length === 1 ? '' : 's'}</span><span class="pos">In ${fmt(inn)} ${unit()} (${ni}) ${lt(inn)}</span><span class="neg">Out ${fmt(out)} ${unit()} (${no}) ${lt(out)}</span>` : '';
    $('mList').innerHTML = mData ? (list.map(mvHtml).join('') || '<p class="small center">No movements in this period.</p>') : '';
  }
  $('mQuick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setRange(b.dataset.q); });
  ['mFrom', 'mTo'].forEach((id) => $(id).addEventListener('change', () => { document.querySelectorAll('#mQuick button').forEach((x) => x.classList.remove('on')); loadMoves(); }));
  document.querySelectorAll('input[name=mKind]').forEach((r) => r.addEventListener('change', renderMoves));

  // notes
  let noteMove = null;
  document.addEventListener('click', (e) => {
    const mv = e.target.closest('.mv');
    if (!mv) return;
    const id = +mv.dataset.id;
    const all = [].concat((mData && mData.moves) || [], (live && live.recent) || [], (rMoves && rMoves.moves) || []);
    noteMove = all.find((m) => m.id === id);
    if (!noteMove) return;
    $('noteTitle').textContent = (noteMove.delta >= 0 ? 'IN ' : 'OUT ') + fmt(Math.abs(noteMove.delta)) + ' ' + unit();
    $('noteInfo').textContent = niceD(noteMove.end.slice(0, 10)) + ', ' + hm(noteMove.start) + '–' + hm(noteMove.end);
    $('noteIn').value = noteMove.note || ''; $('noteMsg').textContent = '';
    $('noteBox').hidden = false; $('noteIn').focus();
  });
  $('noteCancel').onclick = () => { $('noteBox').hidden = true; };
  $('noteBox').addEventListener('click', (e) => { if (e.target.id === 'noteBox') $('noteBox').hidden = true; });
  $('noteSave').onclick = async () => {
    if (!noteMove) return;
    $('noteMsg').textContent = 'Saving…';
    try {
      const j = await post('/api/note', { id: noteMove.id, note: $('noteIn').value.trim() });
      if (!j.ok) { $('noteMsg').textContent = '✖ ' + j.message; return; }
      noteMove.note = $('noteIn').value.trim();
      $('noteBox').hidden = true;
      if (tab === 'moves') loadMoves(); else if (tab === 'recon') loadRecon(); else pollLive();
    } catch (e) { $('noteMsg').textContent = '✖ Could not save – is the PC program running?'; }
  };

  // ---------- RECONCILE ----------
  let rPeriod = 'day', rAnchor = today(), rData = null, rMoves = null;
  function rRange() {
    const a = new Date(rAnchor);
    if (rPeriod === 'day') return [a, a];
    if (rPeriod === 'week') { const s = addDays(a, -((a.getDay() + 6) % 7)); return [s, addDays(s, 6)]; }
    const s = new Date(a.getFullYear(), a.getMonth(), 1); return [s, new Date(a.getFullYear(), a.getMonth() + 1, 0)];
  }
  function rLabel() {
    const [a, b] = rRange();
    if (rPeriod === 'day') return niceD(key(a));
    if (rPeriod === 'week') return 'Week ' + a.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }) + ' – ' + b.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    return a.toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });
  }
  async function loadRecon() {
    const [a, b] = rRange();
    $('rLabel').textContent = rLabel();
    $('rNext').disabled = b >= today();
    $('rMsg').textContent = 'Loading…';
    try {
      const p = { from: key(a), to: key(b) };
      [rData, rMoves] = await Promise.all([api('/api/days', p), rPeriod === 'day' ? api('/api/moves', p) : Promise.resolve(null)]);
      $('rMsg').textContent = '';
    } catch (e) { rData = null; rMoves = null; $('rMsg').textContent = '✖ Could not load: ' + (e.message || e); }
    renderRecon();
  }
  function rTotals() {
    const rows = (rData && rData.rows) || [];
    if (!rows.length) return null;
    const t = { open: rows[0].open, close: rows[rows.length - 1].close, in: 0, out: 0, nIn: 0, nOut: 0, missing: 0 };
    rows.forEach((r) => { t.in += r.in; t.out += r.out; t.nIn += r.nIn; t.nOut += r.nOut; if (r.noReadings) t.missing++; });
    t.expected = t.open === null ? null : t.open + t.in - t.out;
    t.variance = t.open === null || t.close === null ? null : t.close - t.expected;
    t.isToday = rows[rows.length - 1].date === key(today());
    return t;
  }
  function renderRecon() {
    const t = rTotals();
    const u = unit();
    if (!t) { $('rSummary').innerHTML = '<p class="small center">No data for this period.</p>'; $('rDaysCard').hidden = true; return; }
    const thr = t.in + t.out;
    const pct = t.variance === null || thr <= 0 ? '' : ' (' + (Math.abs(t.variance) / thr * 100).toFixed(2) + '% of fuel moved)';
    const vc = t.variance !== null && Math.abs(t.variance) >= ((live && live.minMovement) || 20) ? 'warn' : '';
    const row = (label, sub, v, cls, sign) => `<div class="row ${cls || ''}"><span>${label}<small>${sub || ''}</small></span><b>${sign ? signed(v) : fmt(v)} ${u}<small>${lt(v, sign)}</small></b></div>`;
    $('rSummary').innerHTML =
      row('Opening', 'weight at the start', t.open) +
      row('<span class="pos">+ Fuel in</span>', t.nIn + ' movement' + (t.nIn === 1 ? '' : 's'), t.in, '', true) +
      row('<span class="neg">− Fuel out</span>', t.nOut + ' movement' + (t.nOut === 1 ? '' : 's'), -t.out, '', true) +
      row('= Expected closing', 'opening + in − out', t.expected, 'total') +
      row(t.isToday ? 'Actual now' : 'Actual closing', t.isToday ? 'live weight' : 'weight at the end', t.close, 'total') +
      `<div class="row var"><span>Variance<small>actual − expected${pct}</small></span><b class="${vc}">${signed(t.variance)} ${u}<small>${lt(t.variance, true)}</small></b></div>` +
      (t.missing ? `<p class="small warn">⚠ ${t.missing} day${t.missing === 1 ? '' : 's'} with no readings (PC program off) – fuel moved then shows only in the variance.</p>` : '');

    const card = $('rDaysCard');
    card.hidden = false;
    if (rPeriod === 'day') {
      $('rDaysTitle').textContent = 'Movements';
      const ms = (rMoves && rMoves.moves) || [];
      $('rDays').innerHTML = `<tr><td style="white-space:normal">${ms.map(mvHtml).join('') || '<p class="small">No movements this day.</p>'}</td></tr>`;
      return;
    }
    $('rDaysTitle').textContent = 'Day by day (' + u + ')';
    const rows = rData.rows;
    let h = '<tr><th>Date</th><th>Opening</th><th>In</th><th>Out</th><th>Closing</th><th>Var.</th></tr>';
    rows.forEach((r) => {
      h += `<tr class="${r.noReadings ? 'nod' : ''}"><td>${shortD(r.date)}</td><td>${fmt(r.open, 0)}</td><td class="pos">${r.in ? fmt(r.in, 0) : '–'}</td><td class="neg">${r.out ? fmt(r.out, 0) : '–'}</td><td>${fmt(r.close, 0)}</td><td class="${r.variance !== null && Math.abs(r.variance) >= ((live && live.minMovement) || 20) ? 'warn' : ''}">${signed(r.variance, 0)}</td></tr>`;
    });
    h += `<tr class="tot"><td>Total</td><td>${fmt(t.open, 0)}</td><td class="pos">${fmt(t.in, 0)}</td><td class="neg">${fmt(t.out, 0)}</td><td>${fmt(t.close, 0)}</td><td>${signed(t.variance, 0)}</td></tr>`;
    $('rDays').innerHTML = h;
  }
  $('rPeriod').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    rPeriod = b.dataset.p; document.querySelectorAll('#rPeriod button').forEach((x) => x.classList.toggle('on', x === b));
    loadRecon();
  });
  $('rPrev').onclick = () => { rAnchor = rPeriod === 'day' ? addDays(rAnchor, -1) : rPeriod === 'week' ? addDays(rAnchor, -7) : new Date(rAnchor.getFullYear(), rAnchor.getMonth() - 1, 1); loadRecon(); };
  $('rNext').onclick = () => {
    let n = rPeriod === 'day' ? addDays(rAnchor, 1) : rPeriod === 'week' ? addDays(rAnchor, 7) : new Date(rAnchor.getFullYear(), rAnchor.getMonth() + 1, 1);
    if (n > today()) n = today();
    rAnchor = n; loadRecon();
  };

  // ---------- export: CSV, PDF, message ----------
  const vname = () => (live && live.name) || $('title').textContent || 'DS3';
  const fileTag = () => vname().replace(/[^A-Za-z0-9]+/g, '_');

  async function saveFile(name, data, mime, isB64, msgEl, title) {
    if (isNative && C.Plugins && C.Plugins.Filesystem && C.Plugins.Share) {
      try {
        const opt = isB64 ? {} : { encoding: 'utf8' };
        const saved = await C.Plugins.Filesystem.writeFile(Object.assign({ path: name, data, directory: 'DOCUMENTS' }, opt)).then(() => true, () => false);
        const res = await C.Plugins.Filesystem.writeFile(Object.assign({ path: name, data, directory: 'CACHE' }, opt));
        msgEl.textContent = (saved ? '✔ Saved in Documents as ' + name + '. ' : '') + 'Choose Drive, WhatsApp, email or a printer app.';
        await C.Plugins.Share.share({ title, files: [res.uri], dialogTitle: title });
      } catch (e) { if (!/cancel/i.test(String((e && e.message) || e))) msgEl.textContent = '✖ Could not save: ' + ((e && e.message) || e); }
      return;
    }
    const bytes = isB64 ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: mime }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    msgEl.textContent = '✔ Saved to Downloads as ' + name + (mime === 'application/pdf' ? ' – open it to print.' : '.');
  }
  const pdfB64 = (s) => btoa(s);
  const printed = () => 'Printed: ' + new Date().toLocaleString('en-ZA');

  // movements
  $('mCsv').onclick = () => {
    const list = filteredMoves();
    if (!list.length) { $('mMsg').textContent = 'Nothing to export.'; return; }
    const d = density();
    const lines = [['Date', 'Start', 'End', 'Direction', 'Start weight (' + unit() + ')', 'End weight (' + unit() + ')', 'Change (' + unit() + ')', d > 0 ? 'Litres' : '', 'Note', 'While PC was off'].map(csvTxt).join(',')];
    list.slice().reverse().forEach((m) => lines.push([csvTxt(m.end.slice(0, 10)), csvTxt(m.start.replace('T', ' ')), csvTxt(m.end.replace('T', ' ')), csvTxt(m.delta >= 0 ? 'IN' : 'OUT'),
      csvNum(m.startWeight), csvNum(m.endWeight), csvNum(m.delta), d > 0 ? csvNum(m.delta / d, 0) : '', csvTxt(m.note), csvTxt(m.whileOff ? 'yes' : '')].join(',')));
    saveFile(`${fileTag()}_movements_${$('mFrom').value}_to_${$('mTo').value}.csv`, '﻿' + lines.join('\r\n'), 'text/csv', false, $('mMsg'), vname() + ' movements');
  };
  $('mPdf').onclick = () => {
    const list = filteredMoves();
    if (!list.length) { $('mMsg').textContent = 'Nothing to print.'; return; }
    const u = unit(), d = density();
    const head = ['Date', 'Start', 'End', 'Dir', 'Note', 'From', 'To', 'Change'].concat(d > 0 ? ['Litres'] : []);
    const units = ['', '', '', '', '', u, u, u].concat(d > 0 ? ['L'] : []);
    let inn = 0, out = 0;
    const rows = list.slice().reverse().map((m) => {
      if (m.delta >= 0) inn += m.delta; else out -= m.delta;
      return { cells: [shortD(m.end.slice(0, 10)), hm(m.start), hm(m.end), m.delta >= 0 ? 'IN' : 'OUT', ((m.whileOff ? '(PC off) ' : '') + (m.note || '')).slice(0, 45), fmt(m.startWeight), fmt(m.endWeight), signed(m.delta)].concat(d > 0 ? [signed(m.delta / d, 0)] : []) };
    });
    const notes = [{ text: `Total in: ${fmt(inn)} ${u} ${lt(inn)}    Total out: ${fmt(out)} ${u} ${lt(out)}    Movements: ${list.length}`, bold: true }];
    const pdf = window.makePdf(vname() + ' fuel movements', `Period: ${niceD($('mFrom').value)} to ${niceD($('mTo').value)}    ${printed()}`, head, units, rows, null, { leftCols: 5, notes });
    saveFile(`${fileTag()}_movements_${$('mFrom').value}_to_${$('mTo').value}.pdf`, pdfB64(pdf), 'application/pdf', true, $('mMsg'), vname() + ' movements (PDF)');
  };

  // reconciliation
  function rName(ext) { const [a, b] = rRange(); return `${fileTag()}_reconciliation_${key(a)}${rPeriod === 'day' ? '' : '_to_' + key(b)}.${ext}`; }
  $('rCsv').onclick = () => {
    const t = rTotals(); if (!t) { $('rMsg').textContent = 'Nothing to export.'; return; }
    const u = unit(), d = density();
    const L = (v) => (d > 0 && v !== null ? csvNum(v / d, 0) : '');
    const lines = [csvTxt(vname() + ' fuel reconciliation – ' + rLabel()), '',
      ['Date', 'Opening (' + u + ')', 'In (' + u + ')', 'In movements', 'Out (' + u + ')', 'Out movements', 'Closing (' + u + ')', 'Variance (' + u + ')', d > 0 ? 'Variance (L)' : '', 'Note'].map(csvTxt).join(',')];
    rData.rows.forEach((r) => lines.push([csvTxt(r.date), csvNum(r.open), csvNum(r.in), r.nIn, csvNum(r.out), r.nOut, csvNum(r.close), csvNum(r.variance), L(r.variance), csvTxt(r.noReadings ? 'no readings' : '')].join(',')));
    lines.push([csvTxt('Total'), csvNum(t.open), csvNum(t.in), t.nIn, csvNum(t.out), t.nOut, csvNum(t.close), csvNum(t.variance), L(t.variance), ''].join(','));
    if (rPeriod === 'day' && rMoves && rMoves.moves.length) {
      lines.push('', ['Start', 'End', 'Direction', 'Change (' + u + ')', d > 0 ? 'Litres' : '', 'Note'].map(csvTxt).join(','));
      rMoves.moves.slice().reverse().forEach((m) => lines.push([csvTxt(m.start.replace('T', ' ')), csvTxt(m.end.replace('T', ' ')), csvTxt(m.delta >= 0 ? 'IN' : 'OUT'), csvNum(m.delta), L(m.delta), csvTxt(m.note)].join(',')));
    }
    saveFile(rName('csv'), '﻿' + lines.join('\r\n'), 'text/csv', false, $('rMsg'), vname() + ' reconciliation');
  };
  $('rPdf').onclick = () => {
    const t = rTotals(); if (!t) { $('rMsg').textContent = 'Nothing to print.'; return; }
    const u = unit(), d = density();
    const head = ['Date', 'Opening', 'In', 'Out', 'Closing', 'Variance'].concat(d > 0 ? ['Variance'] : []);
    const units = ['', u, u, u, u, u].concat(d > 0 ? ['L'] : []);
    const rows = rData.rows.map((r) => ({ cells: [shortD(r.date) + (r.noReadings ? ' (no readings)' : ''), fmt(r.open), r.in ? fmt(r.in) + ' (' + r.nIn + ')' : '-', r.out ? fmt(r.out) + ' (' + r.nOut + ')' : '-', fmt(r.close), signed(r.variance)].concat(d > 0 ? [signed(litres(r.variance), 0)] : []) }));
    rows.push({ bold: true, cells: ['Total', fmt(t.open), fmt(t.in) + ' (' + t.nIn + ')', fmt(t.out) + ' (' + t.nOut + ')', fmt(t.close), signed(t.variance)].concat(d > 0 ? [signed(litres(t.variance), 0)] : []) });
    const notes = [
      { text: `Opening ${fmt(t.open)} ${u}  + in ${fmt(t.in)}  - out ${fmt(t.out)}  = expected ${fmt(t.expected)} ${u}.   Actual ${fmt(t.close)} ${u}.   Variance ${signed(t.variance)} ${u} ${lt(t.variance, true)}`, bold: true },
      { text: 'Variance = actual closing - (opening + in - out). Weights from the load cells (gross weight).' + (d > 0 ? ' Litres at ' + d + ' kg/L.' : ''), size: 7.5 }
    ];
    if (rPeriod === 'day' && rMoves && rMoves.moves.length) {
      notes.push({ text: 'Movements:', bold: true });
      rMoves.moves.slice().reverse().forEach((m) => notes.push({ text: `${hm(m.start)}-${hm(m.end)}  ${m.delta >= 0 ? 'IN ' : 'OUT'}  ${signed(m.delta)} ${u} ${lt(m.delta, true)}   ${m.note || ''}${m.whileOff ? ' (PC was off)' : ''}` }));
    }
    const pdf = window.makePdf(vname() + ' fuel reconciliation - ' + rLabel(), printed(), head, units, rows, null, { leftCols: 1, notes });
    saveFile(rName('pdf'), pdfB64(pdf), 'application/pdf', true, $('rMsg'), vname() + ' reconciliation (PDF)');
  };
  $('rShare').onclick = async () => {
    const t = rTotals(); if (!t) { $('rMsg').textContent = 'Nothing to share.'; return; }
    const u = unit();
    const text = `${vname()} fuel reconciliation\n${rLabel()}\n\nOpening: ${fmt(t.open)} ${u} ${lt(t.open)}\n+ In: ${fmt(t.in)} ${u} ${lt(t.in)} (${t.nIn})\n- Out: ${fmt(t.out)} ${u} ${lt(t.out)} (${t.nOut})\n= Expected: ${fmt(t.expected)} ${u}\n${t.isToday ? 'Now' : 'Closing'}: ${fmt(t.close)} ${u} ${lt(t.close)}\nVariance: ${signed(t.variance)} ${u} ${lt(t.variance, true)}`;
    try {
      if (isNative && C.Plugins && C.Plugins.Share) await C.Plugins.Share.share({ title: vname() + ' reconciliation', text, dialogTitle: 'Share' });
      else if (navigator.share) await navigator.share({ title: vname() + ' reconciliation', text });
      else { await navigator.clipboard.writeText(text); $('rMsg').textContent = '✔ Copied – paste it into WhatsApp or an email.'; }
    } catch (e) { /* cancelled */ }
  };

  // ---------- tabs ----------
  function showTab(t) {
    tab = t;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    ['live', 'moves', 'recon'].forEach((x) => { $('tab-' + x).hidden = x !== t; });
    if (t === 'live') { renderLive(); loadTrend(); }
    if (t === 'moves') loadMoves();
    if (t === 'recon') loadRecon();
    window.scrollTo(0, 0);
  }
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) showTab(g.dataset.goto); });
  window.addEventListener('resize', () => { if (tab === 'live') drawChart(); });

  // ---------- settings (admin password protected) ----------
  let adminPw = '';
  let focusIpNext = false;
  const showOnly = (ids) => ['gate', 'localBox', 'connBox', 'aboutBox'].forEach((x) => { $(x).hidden = !ids.includes(x); });
  async function openSettings(focusIp) {
    adminPw = '';                       // locks again every time Settings is opened
    focusIpNext = focusIp === true;
    $('inUrl').value = bridgeUrl; $('inDemo').checked = demo;
    $('ver').textContent = window.APP_VERSION || 'dev';
    ['testResult', 'updResult', 'gMsg', 'cfResult', 'cfAdminResult', 'cfTestResult', 'lockNote', 'lockState'].forEach((x) => { $(x).textContent = ''; });
    ['gPw', 'gNew1', 'gNew2', 'cfNewPw', 'cfNewPw2'].forEach((x) => { $(x).value = ''; });
    $('settings').hidden = false;
    if (demo || !bridgeUrl) {
      // first set-up on this phone (or phone demo): only this phone's own settings, nothing on the PC to protect
      showOnly(['localBox', 'aboutBox']);
      return;
    }
    showOnly([]);
    $('lockNote').textContent = 'Checking…';
    let j;
    try { j = await fetchJson(baseUrl(bridgeUrl) + '/api/config', 4000); }
    catch (e) { $('lockNote').textContent = '⚠ Can\'t reach the PC program – check the PC address.'; showOnly(['localBox']); return; }
    $('lockNote').textContent = '';
    $('gLogin').hidden = !j.hasPassword;
    $('gCreate').hidden = j.hasPassword || !j.isPc;
    $('gNone').hidden = j.hasPassword || j.isPc;
    $('gAddr').hidden = !!j.isPc;
    showOnly(['gate']);
    setTimeout(() => { const f = j.hasPassword ? $('gPw') : $('gNew1'); if (!f.closest('[hidden]')) f.focus(); }, 50);
  }
  function closeSettings() { adminPw = ''; $('settings').hidden = true; }
  async function unlockWith(pw) {
    const j = await post('/api/unlock', { password: pw });
    if (!j.ok) return j.message || 'Wrong admin password.';
    adminPw = pw;
    fillConn(j);
    showOnly(['localBox', 'connBox', 'aboutBox']);
    $('demoRow').hidden = false;
    $('lockState').textContent = '🔓 unlocked';
    if (focusIpNext) { focusIpNext = false; setTimeout(() => { $('cfHost').scrollIntoView({ block: 'center' }); $('cfHost').focus(); }, 50); }
    return null;
  }
  $('gUnlock').onclick = async () => {
    const pw = $('gPw').value; if (!pw) { $('gMsg').textContent = 'Type the admin password.'; return; }
    $('gMsg').textContent = 'Checking…';
    try { const why = await unlockWith(pw); $('gMsg').textContent = why ? '✖ ' + why : ''; if (why) { $('gPw').select(); } }
    catch (e) { $('gMsg').textContent = '✖ Could not reach the PC program.'; }
  };
  $('gPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('gUnlock').click(); });
  $('gCreateBtn').onclick = async () => {
    const a = $('gNew1').value, b = $('gNew2').value;
    if (a.length < 4) { $('gMsg').textContent = '✖ Use at least 4 characters.'; return; }
    if (a !== b) { $('gMsg').textContent = '✖ The two passwords are not the same.'; return; }
    $('gMsg').textContent = 'Saving…';
    try {
      const j = await post('/api/admin-password', { newPassword: a });
      if (!j.ok) { $('gMsg').textContent = '✖ ' + j.message; return; }
      const why = await unlockWith(a);
      $('gMsg').textContent = why ? '✖ ' + why : '';
      if (!why) $('cfAdminResult').textContent = '✔ Admin password created. Remember it – you need it to open Settings.';
    } catch (e) { $('gMsg').textContent = '✖ Could not reach the PC program.'; }
  };
  $('gAddr').onclick = () => { $('localBox').hidden = false; $('demoRow').hidden = true; $('inUrl').focus(); };
  $('btnSettings').onclick = () => openSettings(false);
  $('setupBanner').onclick = () => openSettings(true);
  $('btnClose').onclick = closeSettings;
  $('settings').addEventListener('click', (e) => { if (e.target.id === 'settings') closeSettings(); });
  $('btnTest').onclick = async () => {
    const out = $('testResult'); const u = $('inUrl').value.trim();
    if (!u) { out.textContent = 'Enter the address first.'; return; }
    out.textContent = 'Testing…';
    try {
      const j = await fetchJson(baseUrl(u) + '/api/live', 4000);
      out.textContent = j.live && j.live.online ? `✔ Connected – ${j.name}: ${fmt(j.live.gross, j.live.dp)} ${j.live.unit}${j.demo ? ' (PC is in demo mode)' : ''}` : '⚠ PC program found, but it is not getting readings from the scale.';
    } catch (e) { out.textContent = '✖ No answer. Check the address, that the PC program is running and that the phone is on the work network.'; }
  };
  $('btnSave').onclick = () => {
    const wasUrl = bridgeUrl;
    bridgeUrl = $('inUrl').value.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!$('demoRow').hidden) demo = $('inDemo').checked || !bridgeUrl; else demo = !bridgeUrl;
    store.set('url', bridgeUrl); store.set('demo', demo);
    live = null; lastOk = 0; trend = null;
    $('testResult').textContent = '✔ Saved.';
    pollLive().then(() => { renderLive(); loadTrend(); if (bridgeUrl !== wasUrl || !adminPw) setTimeout(() => openSettings(false), 600); });
  };

  // scale connection (stored on the PC)
  function showConnFields() {
    const t = $('cfType').value;
    document.querySelectorAll('.cf-serial').forEach((e) => { e.hidden = t !== 'serial'; });
    document.querySelectorAll('.cf-tcp').forEach((e) => { e.hidden = !(t === 'modbus-tcp' || t === 'tcp-rtu'); });
    document.querySelectorAll('.cf-hw').forEach((e) => { e.hidden = t === 'demo'; });
    if (t === 'serial') $('cfMore').open = true;
  }
  $('cfType').onchange = showConnFields;
  function showVol() {
    const n = (id) => parseFloat(String($(id).value).replace(',', '.'));
    const v = { diameter: n('cfDia'), straight: n('cfStr') || 0, cone: n('cfCone') || 0 };
    if (!(v.diameter > 0) || !(v.straight + v.cone > 0)) { $('cfVol').textContent = ''; return; }
    const L = tankGeo(v).Vt * 1000, d = n('cfDens');
    $('cfVol').textContent = 'Full: ' + fmt(L, 0) + ' L' + (d > 0 ? ' ≈ ' + fmt(L * d, 0) + ' kg' : '') + '. Cone bottom; use cone 0 for a flat bottom.';
  }
  ['cfDia', 'cfStr', 'cfCone', 'cfDens'].forEach((id) => $(id).addEventListener('input', showVol));
  function fillConn(j) {
    const c = j.config || {};
    $('connRunning').textContent = 'Now: ' + (j.running || '') + (j.lineError ? '  ⚠ ' + j.lineError : '');
    $('cfName').value = c.name || 'DS3';
    $('cfType').value = c.type || 'modbus-tcp';
    $('cfHost').value = c.host || '';
    $('cfPort').value = String(c.port || 502);
    $('cfUnit').value = String(c.unitId === undefined ? 1 : c.unitId);
    $('cfSwap').value = c.wordSwap ? '1' : '0';
    const ports = [...new Set([...(j.comPorts || []), c.comPort].filter(Boolean))];
    $('cfCom').innerHTML = ports.map((p) => `<option ${p === c.comPort ? 'selected' : ''}>${esc(p)}</option>`).join('') || '<option value="">No COM ports found</option>';
    $('cfBaud').value = String(c.baud || 38400);
    $('cfParity').value = c.parity || 'Even';
    $('cfBits').value = `${c.dataBits || 8},${c.stopBits || 1}`;
    const dt = c.detect || {};
    $('cfMin').value = dt.minMovement ?? 20; $('cfBand').value = dt.restBand ?? 5; $('cfSettle').value = dt.settleSeconds ?? 30;
    $('cfDens').value = c.density ?? 0.835;
    const vs = Object.assign({}, DEF_VESSEL, c.vessel || {});
    $('cfDia').value = vs.diameter; $('cfStr').value = vs.straight; $('cfCone').value = vs.cone;
    $('cfLow').value = vs.lowPct; $('cfPIn').value = vs.pumpIn; $('cfPOut').value = vs.pumpOut;
    showVol();
    showConnFields();
  }
  async function loadConn() {
    if (!adminPw) return;
    try { const j = await post('/api/unlock', { password: adminPw }); if (j.ok) fillConn(j); } catch (e) { /* PC not reachable */ }
  }
  $('cfSetPw').onclick = async () => {
    const a = $('cfNewPw').value, b = $('cfNewPw2').value, out = $('cfAdminResult');
    if (a.length < 4) { out.textContent = '✖ Use at least 4 characters.'; return; }
    if (a !== b) { out.textContent = '✖ The two passwords are not the same.'; return; }
    try {
      const j = await post('/api/admin-password', { password: adminPw, newPassword: a });
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      if (j.ok) { adminPw = a; $('cfNewPw').value = ''; $('cfNewPw2').value = ''; }
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  };

  function connBody() {
    const bits = $('cfBits').value.split(',');
    const num = (id) => parseFloat(String($(id).value).replace(',', '.'));
    return {
      name: $('cfName').value.trim() || 'DS3', type: $('cfType').value,
      host: $('cfHost').value.trim(), port: parseInt($('cfPort').value, 10) || 502, unitId: parseInt($('cfUnit').value, 10) || 0,
      comPort: $('cfCom').value, baud: +$('cfBaud').value, parity: $('cfParity').value, dataBits: +bits[0], stopBits: +bits[1],
      wordSwap: $('cfSwap').value === '1', density: isNaN(num('cfDens')) ? 0 : num('cfDens'),
      detect: { minMovement: num('cfMin') || 20, restBand: num('cfBand') || 5, settleSeconds: parseInt($('cfSettle').value, 10) || 30 },
      vessel: { diameter: num('cfDia') || 2.5, straight: isNaN(num('cfStr')) ? 5.21 : num('cfStr'), cone: isNaN(num('cfCone')) ? 1 : num('cfCone'),
        pumpIn: isNaN(num('cfPIn')) ? 360 : num('cfPIn'), pumpOut: isNaN(num('cfPOut')) ? 240 : num('cfPOut'), lowPct: isNaN(num('cfLow')) ? 15 : num('cfLow') },
      password: adminPw
    };
  }
  const ipOk = (ip) => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(ip);
  function ipBody() {
    const b = connBody();
    if (b.type === 'demo' || b.type === 'serial') { b.type = 'modbus-tcp'; $('cfType').value = 'modbus-tcp'; showConnFields(); }
    if (!b.unitId) b.unitId = 1;
    return b;
  }
  $('cfTest').onclick = async () => {
    const out = $('cfTestResult'), b = ipBody();
    if (!ipOk(b.host)) { out.textContent = '✖ Type the IP address like 192.168.1.60'; return; }
    out.textContent = 'Trying ' + b.host + '…';
    try {
      const j = await post('/api/test', b);
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  };
  $('cfSaveIp').onclick = async () => {
    const out = $('cfTestResult'), b = ipBody();
    if (!ipOk(b.host)) { out.textContent = '✖ Type the IP address like 192.168.1.60'; return; }
    out.textContent = 'Saving…';
    try {
      const j = await post('/api/config', b);
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      if (j.ok) setTimeout(() => { pollLive().then(() => { renderLive(); loadConn().then(() => { out.textContent = '✔ ' + j.message; }); }); }, 1500);
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  };
  $('cfHost').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('cfSaveIp').click(); });

  $('cfSave').onclick = async () => {
    const out = $('cfResult');
    const body = connBody();
    out.textContent = 'Saving…';
    try {
      const j = await post('/api/config', body);
      out.textContent = (j.ok ? '✔ ' : '✖ ') + j.message;
      if (j.ok) setTimeout(() => { pollLive().then(() => { renderLive(); loadConn().then(() => { out.textContent = '✔ ' + j.message; }); }); }, 1500);
    } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
  };

  // ---------- Update ----------
  function cmpVer(a, b) {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
    return 0;
  }
  $('btnUpdate').onclick = async () => {
    const out = $('updResult');
    if (!isNative && servedByBridge) {
      // on the PC (or a browser pointed at it): update the PC program itself
      out.textContent = 'Checking for updates…';
      try {
        const j = await fetchJson('/api/update', 30000, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ password: adminPw }) });
        if (j.result === 'latest') { out.textContent = 'You have the latest version (' + j.version + ').'; return; }
        if (j.result !== 'updating') { out.textContent = '✖ ' + (j.status || j.result); return; }
        const from = j.version, until = Date.now() + 180000;
        const wait = async () => {
          try {
            const s = await fetchJson('/api/live', 2000);
            if (s.bridge && s.bridge !== from) { out.textContent = '✔ Updated to ' + s.bridge + '. Reloading…'; setTimeout(() => location.reload(), 800); return; }
            out.textContent = s.updateStatus || 'Updating…';
            if (/failed/i.test(s.updateStatus || '')) return;
          } catch (e) { out.textContent = 'Restarting…'; }
          if (Date.now() < until) setTimeout(wait, 1500); else out.textContent = 'Update is taking long – check the DS3 window on the PC.';
        };
        setTimeout(wait, 1500);
      } catch (e) { out.textContent = '✖ Could not reach the PC program.'; }
      return;
    }
    if (!isNative) {
      out.textContent = 'Reloading latest version…';
      try { if ('serviceWorker' in navigator) { const r = await navigator.serviceWorker.getRegistration(); if (r) await r.update(); } } catch (e) {}
      setTimeout(() => location.reload(), 400);
      return;
    }
    out.textContent = 'Checking…';
    try {
      const j = await fetchJson(`https://api.github.com/repos/${REPO}/releases/latest`, 8000);
      const latest = String(j.tag_name || '').replace(/^v/, '');
      if (latest && cmpVer(latest, window.APP_VERSION || '0') <= 0) { out.textContent = 'You have the latest version (' + latest + ').'; return; }
      out.textContent = 'Downloading version ' + latest + '… open the file to install.';
    } catch (e) { out.textContent = 'Opening download…'; }
    window.open(`https://github.com/${REPO}/releases/latest/download/DS3.apk`, '_system');
  };

  // ---------- demo data (phone only, no PC needed) ----------
  const Demo = (() => {
    let seed = 931;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const trendMap = {}, moves = [];
    let w = 14000, id = 1;
    const t0 = today();
    const iso = (d) => `${key(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    function addMove(st, en, w0, w1, note) { moves.push({ id: id++, start: iso(st), end: iso(en), startWeight: +w0.toFixed(1), endWeight: +w1.toFixed(1), delta: +(w1 - w0).toFixed(1), unit: 'kg', whileOff: false, note: note || '' }); }
    const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
    for (let back = 60; back >= 0; back--) {
      const d = addDays(t0, -back), k = key(d), pts = [];
      const ev = [];
      if (d.getDay() !== 0) {
        const n = 2 + Math.floor(rnd() * 4);
        for (let i = 0; i < n; i++) ev.push([360 + Math.floor(rnd() * 660), -(300 + Math.round(rnd() * 15000) / 10)]);
        if (rnd() < 0.3) ev.push([480 + Math.floor(rnd() * 420), 6000 + Math.round(rnd() * 60000) / 10]);
      }
      ev.sort((a, b) => a[0] - b[0]);
      const lim = back === 0 ? nowMin() - 2 : 1440;
      let ei = 0;
      for (let m = 0; m < lim; m += 5) {
        while (ei < ev.length && ev[ei][0] <= m) {
          const [mm, dl] = ev[ei++];
          if (w + dl < 500 || w + dl > 22000) continue;
          const st = new Date(d); st.setMinutes(mm); const en = new Date(st.getTime() + Math.max(3, Math.abs(dl) / 300) * 60000);
          addMove(st, en, w, w + dl, dl > 0 ? 'Delivery' : ''); w += dl;
        }
        w += (rnd() - 0.5) * 0.6;
        pts.push([m, +w.toFixed(1)]);
      }
      trendMap[k] = pts;
    }
    // live simulation
    let sim = w, rate = 0, until = Date.now() + 20000, moveStart = null, moveW = 0;
    function tick() {
      const now = Date.now();
      if (now >= until) {
        if (rate) { addMove(moveStart, new Date(), moveW, sim, ''); rate = 0; moveStart = null; until = now + 40000 + rnd() * 60000; }
        else { const fill = sim < 5000 || (sim < 15000 && rnd() < 0.25); rate = fill ? 4.8 + rnd() * 0.25 : -(3.15 + rnd() * 0.2); until = now + (fill ? 90000 : 40000) + rnd() * 60000; moveStart = new Date(); moveW = sim; }
      }
      sim += rate * LIVE_MS / 1000 + (rnd() - 0.5) * 1.2;
      if (sim > 22500 && rate > 0) until = now;
      const k = key(new Date()), pts = trendMap[k] || (trendMap[k] = []), m = nowMin();
      if (!pts.length || pts[pts.length - 1][0] !== m) pts.push([m, +sim.toFixed(1)]);
    }
    function days(from, to) {
      const rows = [], tk = key(today());
      let carry = null;
      const keys = Object.keys(trendMap).sort();
      keys.forEach((k) => { if (k < from && trendMap[k].length) carry = trendMap[k][trendMap[k].length - 1][1]; });
      for (let d = parseKey(from); key(d) <= to && key(d) <= tk; d = addDays(d, 1)) {
        const k = key(d), pts = trendMap[k] || [];
        const r = { date: k, open: carry !== null ? carry : (pts.length ? pts[0][1] : null), close: pts.length ? pts[pts.length - 1][1] : carry, in: 0, out: 0, nIn: 0, nOut: 0, noReadings: !pts.length };
        if (k === tk) r.close = +sim.toFixed(1);
        moves.forEach((m) => { if (m.end.slice(0, 10) === k) { if (m.delta >= 0) { r.in += m.delta; r.nIn++; } else { r.out -= m.delta; r.nOut++; } } });
        r.variance = r.open === null || r.close === null ? null : r.close - r.open - r.in + r.out;
        rows.push(r); carry = r.close;
      }
      return rows;
    }
    const movesIn = (from, to) => moves.filter((m) => m.end.slice(0, 10) >= from && m.end.slice(0, 10) <= to).sort((a, b) => (a.end < b.end ? 1 : -1));
    return {
      api(path, p) {
        const tk = key(today());
        if (path === '/api/live') {
          tick();
          const g = +sim.toFixed(1);
          return Promise.resolve({
            bridge: null, demo: false, name: 'DS3', density: 0.835, minMovement: 20, connection: 'Demo',
            live: { online: true, unit: 'kg', dp: 1, gross: g, net: g, tare: 0, display: g, stable: rate === 0, zero: false, overflow: false },
            state: rate > 0 ? 'in' : rate < 0 ? 'out' : 'rest', sofar: moveStart ? +(sim - moveW).toFixed(1) : 0, since: moveStart ? iso(moveStart) : '',
            flowPerMin: moveStart && Date.now() - moveStart.getTime() > 10000 ? +(rate * 60).toFixed(1) : null,
            vessel: DEF_VESSEL,
            today: days(tk, tk)[0], recent: movesIn(key(addDays(today(), -7)), tk).slice(0, 5)
          });
        }
        if (path === '/api/moves') return Promise.resolve({ moves: movesIn(p.from, p.to) });
        if (path === '/api/days') return Promise.resolve({ rows: days(p.from, p.to) });
        if (path === '/api/trend') return Promise.resolve({ date: p.date, points: trendMap[p.date] || [] });
        return Promise.reject(new Error('Not in demo'));
      },
      post(path, b) {
        if (path === '/api/note') { const m = moves.find((x) => x.id === b.id); if (m) m.note = b.note; return Promise.resolve({ ok: !!m, message: m ? 'Saved' : 'Not found' }); }
        return Promise.resolve({ ok: false, message: 'Not available in demo mode' });
      }
    };
  })();

  // ---------- start ----------
  buildLed();
  showLed('888888');
  $('ver').textContent = window.APP_VERSION || 'dev';
  setRange('today');
  if ('serviceWorker' in navigator && window.isSecureContext && !isNative) navigator.serviceWorker.register('sw.js').catch(() => {});
  pollLive().then(() => { renderLive(); loadTrend(); });
  setInterval(pollLive, LIVE_MS);
  setInterval(renderLive, 250);
  setInterval(() => { if (tab === 'live' && Date.now() - trendAt > 60000) loadTrend(); }, 5000);
  if (!demo && !bridgeUrl) setTimeout(() => openSettings(false), 900);
})();
