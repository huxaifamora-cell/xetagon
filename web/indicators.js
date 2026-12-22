// Chart indicators, drawn over the candles. Each person's choice is remembered on their device.
const Ind = (() => {
  let on = {};
  try { on = JSON.parse(localStorage.getItem('xtInd')) || {}; } catch { /* no storage */ }
  // candle = [time, open, high, low, close]. A line is one value per candle, null where there is not enough history.
  const C = a => a.map(c => c[4]), H = a => a.map(c => c[2]), L = a => a.map(c => c[3]), mid = a => a.map(c => (c[2] + c[3]) / 2), tp = a => a.map(c => (c[2] + c[3] + c[4]) / 3);
  const map = (v, f) => v.map((x, i) => (x == null ? null : f(x, i)));
  const zip = (x, y, f) => x.map((v, i) => (v == null || y[i] == null ? null : f(v, y[i], i)));
  const roll = (v, n, f) => v.map((_, i) => { if (i < n - 1) return null; const w = v.slice(i - n + 1, i + 1); return w.includes(null) ? null : f(w); });
  const sum = w => w.reduce((t, x) => t + x, 0), avg = w => sum(w) / w.length;
  const sma = (v, n) => roll(v, n, avg), max = (v, n) => roll(v, n, w => Math.max(...w)), min = (v, n) => roll(v, n, w => Math.min(...w));
  const sd = (v, n) => roll(v, n, w => { const m = avg(w); return Math.sqrt(avg(w.map(x => (x - m) ** 2))); });
  const smooth = (v, n, k) => { let e = null; const seed = []; return v.map(x => { if (x == null) return null; if (e != null) e += (x - e) * k; else { seed.push(x); if (seed.length === n) e = avg(seed); } return e; }); };
  const ema = (v, n) => smooth(v, n, 2 / (n + 1)), rma = (v, n) => smooth(v, n, 1 / n);
  const wma = (v, n) => roll(v, n, w => sum(w.map((x, i) => x * (i + 1))) / (n * (n + 1) / 2));
  const shift = (v, n) => v.map((_, i) => (i >= n ? v[i - n] : null));
  const diff = (v, n = 1) => zip(v, shift(v, n), (x, y) => x - y);
  const div = (x, y) => zip(x, y, (p, q) => (q ? p / q : 0));
  const tr = a => a.map((c, i) => (i ? Math.max(c[2] - c[3], Math.abs(c[2] - a[i - 1][4]), Math.abs(c[3] - a[i - 1][4])) : c[2] - c[3]));
  const atr = (a, n) => rma(tr(a), n);
  const rsi = (v, n) => { const d = diff(v); return zip(rma(map(d, x => Math.max(x, 0)), n), rma(map(d, x => Math.max(-x, 0)), n), (u, w) => (w ? 100 - 100 / (1 + u / w) : 100)); };
  const chan = (m, r, k) => [m, zip(m, r, (x, y) => x + k * y), zip(m, r, (x, y) => x - k * y)];
  const range = (a, n) => [max(H(a), n), min(L(a), n)];
  const half = (a, n) => zip(...range(a, n), (h, l) => (h + l) / 2);
  const stoch = (a, n) => { const [h, l] = range(a, n); return a.map((c, i) => (h[i] == null ? null : h[i] === l[i] ? 50 : (c[4] - l[i]) / (h[i] - l[i]) * 100)); };
  const since = (v, n, f) => roll(v, n + 1, w => w.lastIndexOf(f(...w)) / n * 100);
  const dmi = (a, n) => { const up = diff(H(a)), dn = map(diff(L(a)), x => -x), t = atr(a, n);
    const side = (x, y) => map(div(rma(zip(x, y, (p, q) => (p > q && p > 0 ? p : 0)), n), t), v => v * 100);
    const p = side(up, dn), m = side(dn, up); return [rma(zip(p, m, (x, y) => (x + y ? Math.abs(x - y) / (x + y) * 100 : 0)), n), p, m]; };
  const sar = (a, step, top) => { let long = true, s = a[0][3], ep = a[0][2], af = step; return a.map((c, i) => { if (!i) return null; s += af * (ep - s);
    if (long ? c[3] < s : c[2] > s) { long = !long; s = ep; ep = long ? c[2] : c[3]; af = step; }
    else if (long ? c[2] > ep : c[3] < ep) { ep = long ? c[2] : c[3]; af = Math.min(top, af + step); }
    return s; }); };
  const supertrend = (a, n, k) => { const t = atr(a, n), m = mid(a); let u = null, l = null, up = true; return a.map((c, i) => { if (t[i] == null) return null; const nu = m[i] + k * t[i], nl = m[i] - k * t[i], pc = a[i - 1][4];
    u = u == null || nu < u || pc > u ? nu : u; l = l == null || nl > l || pc < l ? nl : l; if (c[4] > u) up = true; else if (c[4] < l) up = false; return up ? l : u; }); };
  const linreg = (v, n) => roll(v, n, w => { const mx = (n - 1) / 2, my = avg(w); let p = 0, q = 0; w.forEach((y, x) => { p += (x - mx) * (y - my); q += (x - mx) ** 2; }); return my + p / q * mx; });
  const fractal = (v, f, n) => v.map((x, i) => (i >= n && i < v.length - n && f(...v.slice(i - n, i + n + 1)) === x ? x : null));

  // name: [lines(candles, ...settings), separate panel?, dots?, "Setting:default,..."]
  const pc = (v, n) => map(div(diff(v, n), shift(v, n)), x => x * 100), osc = (a, f, s) => zip(sma(mid(a), f), sma(mid(a), s), (x, y) => x - y);
  const DEF = {
    'Simple MA 50': [(a, n) => [sma(C(a), n)], 0, 0, 'Period:50'], 'Exponential MA 20': [(a, n) => [ema(C(a), n)], 0, 0, 'Period:20'],
    'Weighted MA 20': [(a, n) => [wma(C(a), n)], 0, 0, 'Period:20'], 'Wilder smoothing 14': [(a, n) => [rma(C(a), n)], 0, 0, 'Period:14'],
    'Triangular MA 20': [(a, n) => [sma(sma(C(a), Math.ceil(n / 2)), Math.floor(n / 2) + 1)], 0, 0, 'Period:20'],
    'Hull MA 20': [(a, n) => [wma(zip(wma(C(a), Math.max(1, n >> 1)), wma(C(a), n), (x, y) => 2 * x - y), Math.round(Math.sqrt(n)))], 0, 0, 'Period:20'],
    'Double EMA 20': [(a, n) => { const e = ema(C(a), n); return [zip(e, ema(e, n), (x, y) => 2 * x - y)]; }, 0, 0, 'Period:20'],
    'Triple EMA 20': [(a, n) => { const e = ema(C(a), n), f = ema(e, n); return [zip(zip(e, f, (x, y) => 3 * (x - y)), ema(f, n), (x, y) => x + y)]; }, 0, 0, 'Period:20'],
    'Linear regression 20': [(a, n) => [linreg(C(a), Math.max(2, n))], 0, 0, 'Period:20'],
    'Bollinger Bands': [(a, n, k) => chan(sma(C(a), n), sd(C(a), n), k), 0, 0, 'Period:20,Deviation:2'],
    'Keltner Channels': [(a, n, t, k) => chan(ema(C(a), n), atr(a, t), k), 0, 0, 'Period:20,ATR period:10,Multiplier:2'],
    'Donchian Channel': [(a, n) => [...range(a, n), half(a, n)], 0, 0, 'Period:20'],
    'Envelopes': [(a, n, q) => { const m = sma(C(a), n); return chan(m, m, q / 100); }, 0, 0, 'Period:20,Percent:0.1'],
    'Ichimoku': [(a, t, k, q) => [half(a, t), half(a, k), shift(zip(half(a, t), half(a, k), (x, y) => (x + y) / 2), k), shift(half(a, q), k)], 0, 0, 'Conversion:9,Base:26,Span B:52'],
    'Alligator': [(a, j, t, l) => [shift(rma(mid(a), j), 8), shift(rma(mid(a), t), 5), shift(rma(mid(a), l), 3)], 0, 0, 'Jaw:13,Teeth:8,Lips:5'],
    'Supertrend': [(a, n, k) => [supertrend(a, n, k)], 0, 0, 'ATR period:10,Multiplier:3'],
    'Parabolic SAR': [(a, st, mx) => [sar(a, st, mx)], 0, 1, 'Step:0.02,Max step:0.2'],
    'Fractals': [(a, n) => [fractal(H(a), Math.max, n), fractal(L(a), Math.min, n)], 0, 1, 'Bars each side:2'],
    'Median price': [a => [mid(a)]], 'Typical price': [a => [tp(a)]], 'Weighted close': [a => [a.map(c => (c[2] + c[3] + 2 * c[4]) / 4)]],
    'RSI 14': [(a, n) => [rsi(C(a), n)], 1, 0, 'Period:14'],
    'MACD': [(a, f, sl, q) => { const m = zip(ema(C(a), f), ema(C(a), sl), (x, y) => x - y), g = ema(m, q); return [m, g, zip(m, g, (x, y) => x - y)]; }, 1, 0, 'Fast:12,Slow:26,Signal:9'],
    'Stochastic': [(a, n, q, d) => { const k = sma(stoch(a, n), q); return [k, sma(k, d)]; }, 1, 0, 'Period:14,Slowing:3,D period:3'],
    'Williams %R': [(a, n) => [map(stoch(a, n), x => x - 100)], 1, 0, 'Period:14'],
    'CCI 20': [(a, n) => { const v = tp(a), m = sma(v, n), d = roll(v, n, w => { const q = avg(w); return avg(w.map(x => Math.abs(x - q))); }); return [v.map((x, i) => (m[i] == null || !d[i] ? null : (x - m[i]) / (.015 * d[i])))]; }, 1, 0, 'Period:20'],
    'ADX / DMI': [dmi, 1, 0, 'Period:14'], 'ATR 14': [(a, n) => [atr(a, n)], 1, 0, 'Period:14'], 'Standard deviation': [(a, n) => [sd(C(a), n)], 1, 0, 'Period:20'],
    'Momentum': [(a, n) => [diff(C(a), n)], 1, 0, 'Period:14'], 'Rate of change': [(a, n) => [pc(C(a), n)], 1, 0, 'Period:14'],
    'Awesome Oscillator': [(a, f, sl) => [osc(a, f, sl)], 1, 0, 'Fast:5,Slow:34'],
    'Accelerator': [(a, f, sl, q) => { const o = osc(a, f, sl); return [zip(o, sma(o, q), (x, y) => x - y)]; }, 1, 0, 'Fast:5,Slow:34,Signal:5'],
    'Aroon': [(a, n) => [since(H(a), n, Math.max), since(L(a), n, Math.min)], 1, 0, 'Period:25'],
    'Detrended price': [(a, n) => [zip(C(a), shift(sma(C(a), n), (n >> 1) + 1), (x, y) => x - y)], 1, 0, 'Period:20'],
    'TRIX': [(a, n) => [pc(ema(ema(ema(C(a), n), n), n), 1)], 1, 0, 'Period:14'],
  };
  // each person's own settings; anything not changed keeps its default
  let set = {};
  try { set = JSON.parse(localStorage.getItem('xtIndSet')) || {}; } catch { /* no storage */ }
  const save = () => { try { localStorage.setItem('xtInd', JSON.stringify(on)); localStorage.setItem('xtIndSet', JSON.stringify(set)); } catch { /* not saved */ } };
  const fields = k => (DEF[k][3] ? DEF[k][3].split(',').map(f => f.split(':')) : []);
  const val = k => fields(k).map(([, d], i) => set[k]?.v?.[i] ?? Number(d));
  const DECIMAL = /Deviation|Multiplier|Percent|step/i;
  const clean = (label, x, d) => (!(x > 0) ? d : DECIMAL.test(label) ? Math.min(x, 100) : Math.min(500, Math.max(1, Math.round(x))));
  const calc = (k, a) => DEF[k][0](a, ...val(k));
  const title = k => k.replace(/ \d+$/, '') + (fields(k).length ? ' (' + val(k).join(', ') + ')' : '');

  const COL = ['#FFB020', '#38BDF8', '#C084FC', '#F472B6'];
  const PANE = 72, panes = () => Object.keys(DEF).filter(k => on[k] && DEF[k][1]);
  const height = () => panes().length * PANE;

  function plot(g, lines, dots, start, count, step, Y, own) {
    lines.forEach((v, n) => {
      g.strokeStyle = g.fillStyle = (n === 0 && own) || COL[n % 4]; g.beginPath(); let pen = false;
      for (let i = 0; i < count; i++) { const y = v[start + i]; if (y == null) continue; const x = i * step + step / 2;
        if (dots) g.fillRect(x - 1.5, Y(y) - 1.5, 3, 3); else if (pen) g.lineTo(x, Y(y)); else g.moveTo(x, Y(y)); pen = true; }
      if (!dots) g.stroke();
    });
  }
  // all = every candle, start = index of the first one on screen. Overlays go over the candles; each oscillator gets its own strip under them.
  function draw(g, all, start, count, step, Y, width, top, bottom) {
    g.save(); g.lineWidth = 1.3; g.setLineDash([]); g.textAlign = 'left'; g.font = '600 11px system-ui';
    g.save(); g.beginPath(); g.rect(0, top, width, bottom - top); g.clip();
    for (const k in DEF) if (on[k] && !DEF[k][1]) plot(g, calc(k, all), DEF[k][2], start, count, step, Y, set[k]?.c);
    g.restore();
    panes().forEach((k, p) => {
      const y0 = bottom + p * PANE, lines = calc(k, all), seen = lines.flatMap(v => v.slice(start, start + count)).filter(x => x != null);
      const lo = Math.min(...seen), sp = Math.max(...seen) - lo || 1;
      g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(0, y0, width, 1);
      if (seen.length) plot(g, lines, 0, start, count, step, v => y0 + PANE - 5 - (v - lo) / sp * (PANE - 22), set[k]?.c);
      const last = lines[0][start + count - 1];
      g.fillStyle = '#A39DBD'; g.fillText(title(k) + (last == null ? '' : '  ' + Number(last.toPrecision(5))), 6, y0 + 13);
    });
    g.restore();
  }

  // the "fx" button at the bottom left of the chart, and its on / off menu
  function button(cv, redraw) {
    const box = cv.parentElement;
    if (!box || !box.classList.contains('chartbox')) return;
    let w = box.querySelector('.indw');
    if (!w) {
      w = document.createElement('div'); w.className = 'indw'; w.style.cssText = 'position:absolute;left:6px;z-index:2';
      const btn = 'min-height:36px;padding:4px 12px;border:1px solid rgba(255,255,255,.14);border-radius:18px;background:rgba(21,19,31,.92);color:#fff;font:600 13px system-ui';
      w.innerHTML = `<div hidden style="position:absolute;bottom:40px;left:0;white-space:nowrap"></div><button type="button" aria-label="Indicators" style="${btn}">fx</button>`;
      const menu = w.firstChild;
      let open = null;   // the indicator whose settings are showing
      const inp = 'width:72px;min-height:32px;margin-left:8px;border:1px solid rgba(255,255,255,.2);border-radius:8px;background:#0B0A12;color:#fff;font:13px system-ui;padding:2px 6px';
      const panel = k => `<div style="padding:8px 12px;margin-bottom:6px;background:#15131F;border-radius:12px;color:#fff;font:13px system-ui">${fields(k).map(([label], i) => `<label style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">${label}<input type="number" inputmode="decimal" step="any" data-i="${i}" value="${val(k)[i]}" style="${inp}"></label>`).join('')}<label style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">Colour<input type="color" data-c value="${set[k]?.c || COL[0]}" style="${inp}"></label><button type="button" data-reset style="${btn}">Reset to default</button></div>`;
      const fill = () => {
        const at = menu.scrollTop;
        menu.innerHTML = Object.keys(DEF).map(k => `<div style="display:flex;gap:4px;margin-bottom:4px"><button type="button" data-k="${k}" aria-pressed="${!!on[k]}" style="flex:1;text-align:left;${btn}">${on[k] ? '&#10003;' : '&#9675;'} ${title(k)}</button><button type="button" data-s="${k}" aria-label="${k} settings" style="${btn}">&#9881;</button></div>` + (open === k ? panel(k) : '')).join('');
        menu.style.maxHeight = Math.max(160, cv.clientHeight - 80) + 'px'; menu.style.overflowY = 'auto'; menu.scrollTop = at;
      };
      w.lastChild.onclick = () => { fill(); menu.hidden = !menu.hidden; };
      menu.onclick = e => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.k) on[b.dataset.k] = !on[b.dataset.k];
        else if (b.dataset.s) open = open === b.dataset.s ? null : b.dataset.s;
        else delete set[open];
        save(); fill(); w._redraw();
      };
      menu.onchange = e => {
        const el = e.target, mine = set[open] || (set[open] = {});
        if ('c' in el.dataset) mine.c = el.value;
        else { const [label, d] = fields(open)[el.dataset.i]; mine.v = val(open); mine.v[el.dataset.i] = clean(label, Number(el.value), Number(d)); }
        save(); fill(); w._redraw();
      };
      box.appendChild(w);
    }
    w._redraw = redraw;
    w.style.top = (cv.offsetTop + cv.clientHeight - 56) + 'px';
  }
  return { draw, button, height };
})();
