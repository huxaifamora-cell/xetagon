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
    'Simple MA 50': [(a, n) => [sma(C(a), n)], 0, 0, 'Periods:50'], 'Exponential MA 20': [(a, n) => [ema(C(a), n)], 0, 0, 'Periods:20'],
    'Weighted MA 20': [(a, n) => [wma(C(a), n)], 0, 0, 'Periods:20'], 'Wilder smoothing 14': [(a, n) => [rma(C(a), n)], 0, 0, 'Periods:14'],
    'Triangular MA 20': [(a, n) => [sma(sma(C(a), Math.ceil(n / 2)), Math.floor(n / 2) + 1)], 0, 0, 'Periods:20'],
    'Hull MA 20': [(a, n) => [wma(zip(wma(C(a), Math.max(1, n >> 1)), wma(C(a), n), (x, y) => 2 * x - y), Math.round(Math.sqrt(n)))], 0, 0, 'Periods:20'],
    'Double EMA 20': [(a, n) => { const e = ema(C(a), n); return [zip(e, ema(e, n), (x, y) => 2 * x - y)]; }, 0, 0, 'Periods:20'],
    'Triple EMA 20': [(a, n) => { const e = ema(C(a), n), f = ema(e, n); return [zip(zip(e, f, (x, y) => 3 * (x - y)), ema(f, n), (x, y) => x + y)]; }, 0, 0, 'Periods:20'],
    'Linear regression 20': [(a, n) => [linreg(C(a), Math.max(2, n))], 0, 0, 'Periods:20'],
    'Bollinger Bands': [(a, n, k) => chan(sma(C(a), n), sd(C(a), n), k), 0, 0, 'Periods:20,Standard deviations:2'],
    'Keltner Channels': [(a, n, t, k) => chan(ema(C(a), n), atr(a, t), k), 0, 0, 'Periods:20,ATR periods:10,Multiplier:2'],
    'Donchian Channel': [(a, n) => [...range(a, n), half(a, n)], 0, 0, 'Periods:20'],
    'Envelopes': [(a, n, q) => { const m = sma(C(a), n); return chan(m, m, q / 100); }, 0, 0, 'Periods:20,Percent:0.1'],
    'Ichimoku': [(a, t, k, q) => [half(a, t), half(a, k), shift(zip(half(a, t), half(a, k), (x, y) => (x + y) / 2), k), shift(half(a, q), k)], 0, 0, 'Conversion:9,Base:26,Span B:52'],
    'Alligator': [(a, j, t, l) => [shift(rma(mid(a), j), 8), shift(rma(mid(a), t), 5), shift(rma(mid(a), l), 3)], 0, 0, 'Jaw:13,Teeth:8,Lips:5'],
    'Supertrend': [(a, n, k) => [supertrend(a, n, k)], 0, 0, 'ATR periods:10,Multiplier:3'],
    'Parabolic SAR': [(a, st, mx) => [sar(a, st, mx)], 0, 1, 'Min AF:0.02,Max AF:0.2'],
    'Fractals': [(a, n) => [fractal(H(a), Math.max, n), fractal(L(a), Math.min, n)], 0, 1, 'Bars each side:2'],
    'Median price': [a => [mid(a)]], 'Typical price': [a => [tp(a)]], 'Weighted close': [a => [a.map(c => (c[2] + c[3] + 2 * c[4]) / 4)]],
    'RSI 14': [(a, n) => [rsi(C(a), n)], 1, 0, 'Periods:14'],
    'MACD': [(a, f, sl, q) => { const m = zip(ema(C(a), f), ema(C(a), sl), (x, y) => x - y), g = ema(m, q); return [m, g, zip(m, g, (x, y) => x - y)]; }, 1, 0, 'Short cycle:12,Long cycle:26,Signal periods:9'],
    'Stochastic': [(a, n, q, d) => { const k = sma(stoch(a, n), q); return [k, sma(k, d)]; }, 1, 0, '%K periods:14,%K slowing:3,%D periods:3'],
    'Williams %R': [(a, n) => [map(stoch(a, n), x => x - 100)], 1, 0, 'Periods:14'],
    'CCI 20': [(a, n) => { const v = tp(a), m = sma(v, n), d = roll(v, n, w => { const q = avg(w); return avg(w.map(x => Math.abs(x - q))); }); return [v.map((x, i) => (m[i] == null || !d[i] ? null : (x - m[i]) / (.015 * d[i])))]; }, 1, 0, 'Periods:20'],
    'ADX / DMI': [dmi, 1, 0, 'Periods:14'], 'ATR 14': [(a, n) => [atr(a, n)], 1, 0, 'Periods:14'], 'Standard deviation': [(a, n) => [sd(C(a), n)], 1, 0, 'Periods:20'],
    'Momentum': [(a, n) => [diff(C(a), n)], 1, 0, 'Periods:14'], 'Rate of change': [(a, n) => [pc(C(a), n)], 1, 0, 'Periods:14'],
    'Awesome Oscillator': [(a, f, sl) => [osc(a, f, sl)], 1, 0, 'Short cycle:5,Long cycle:34'],
    'Accelerator': [(a, f, sl, q) => { const o = osc(a, f, sl); return [zip(o, sma(o, q), (x, y) => x - y)]; }, 1, 0, 'Short cycle:5,Long cycle:34,Signal periods:5'],
    'Aroon': [(a, n) => [since(H(a), n, Math.max), since(L(a), n, Math.min)], 1, 0, 'Periods:25'],
    'Detrended price': [(a, n) => [zip(C(a), shift(sma(C(a), n), (n >> 1) + 1), (x, y) => x - y)], 1, 0, 'Periods:20'],
    'TRIX': [(a, n) => [pc(ema(ema(ema(C(a), n), n), n), 1)], 1, 0, 'Periods:14'],
  };
  // each person's own settings; anything not changed keeps its default
  let set = {};
  try { set = JSON.parse(localStorage.getItem('xtIndSet')) || {}; } catch { /* no storage */ }
  const save = () => { try { localStorage.setItem('xtInd', JSON.stringify(on)); localStorage.setItem('xtIndSet', JSON.stringify(set)); } catch { /* not saved */ } };
  const fields = k => (DEF[k][3] ? DEF[k][3].split(',').map(f => f.split(':')) : []);
  const val = k => fields(k).map(([, d], i) => set[k]?.v?.[i] ?? Number(d));
  const DECIMAL = /deviation|Multiplier|Percent| AF/i;
  const clean = (label, x, d) => (!(x > 0) ? d : DECIMAL.test(label) ? Math.min(x, 100) : Math.min(500, Math.max(1, Math.round(x))));
  const calc = (k, a) => DEF[k][0](a, ...val(k));
  const name = k => k.replace(/ \d+$/, '');
  const title = k => name(k) + (fields(k).length ? ' (' + val(k).join(', ') + ')' : '');

  const BANDS = ['Bollinger Bands', 'Keltner Channels', 'Donchian Channel', 'Envelopes'];   // one colour for all their lines
  const COL = ['#FFB020', '#38BDF8', '#C084FC', '#F472B6'];
  const PANE = 72, panes = () => Object.keys(DEF).filter(k => on[k] && DEF[k][1]);
  const height = () => panes().length * PANE;

  function plot(g, lines, dots, start, count, step, Y, own, one) {
    lines.forEach((v, n) => {
      g.strokeStyle = g.fillStyle = one ? own || COL[0] : (n === 0 && own) || COL[n % 4]; g.beginPath(); let pen = false;
      for (let i = 0; i < count; i++) { const y = v[start + i]; if (y == null) continue; const x = i * step + step / 2;
        if (dots) g.fillRect(x - 1.5, Y(y) - 1.5, 3, 3); else if (pen) g.lineTo(x, Y(y)); else g.moveTo(x, Y(y)); pen = true; }
      if (!dots) g.stroke();
    });
  }
  // all = every candle, start = index of the first one on screen. Overlays go over the candles; each oscillator gets its own strip under them.
  function draw(g, all, start, count, step, Y, width, top, bottom) {
    g.save(); g.lineWidth = 1.3; g.setLineDash([]); g.textAlign = 'left'; g.font = '600 11px system-ui';
    g.save(); g.beginPath(); g.rect(0, top, width, bottom - top); g.clip();
    for (const k in DEF) if (on[k] && !DEF[k][1]) plot(g, calc(k, all), DEF[k][2], start, count, step, Y, set[k]?.c, BANDS.includes(k));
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

  // the "Indicators" button, the list by type, and the settings window for one indicator
  const BTN = 'min-height:40px;padding:6px 14px;border:1px solid rgba(255,255,255,.16);border-radius:10px;background:#1D1A2B;color:#fff;font:600 14px system-ui';
  const MAIN = BTN + ';background:#00A84F;border-color:#00A84F';
  const OSC = ['RSI 14', 'MACD', 'Stochastic', 'Williams %R', 'CCI 20', 'Momentum', 'Rate of change', 'Awesome Oscillator', 'Accelerator', 'Detrended price', 'TRIX'];
  const VOLA = ['Bollinger Bands', 'Keltner Channels', 'Donchian Channel', 'Envelopes', 'ATR 14', 'Standard deviation'];
  const OTHER = ['Ichimoku', 'Alligator', 'Fractals', 'Median price', 'Typical price', 'Weighted close'];
  const GROUPS = [['Trend', Object.keys(DEF).filter(k => ![...OSC, ...VOLA, ...OTHER].includes(k))], ['Oscillators', OSC], ['Volatility', VOLA], ['Other', OTHER]];

  let sheet = null;
  const close = () => { if (sheet) sheet.remove(); sheet = null; };
  function open(html, onClick) {
    close();
    sheet = document.createElement('div');
    sheet.style.cssText = 'position:fixed;inset:0;z-index:50;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.55)';
    sheet.innerHTML = `<div style="width:100%;max-width:440px;max-height:80%;overflow-y:auto;box-sizing:border-box;padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px));border-radius:16px 16px 0 0;background:#12101C;color:#fff;font:14px system-ui;text-align:left">${html}</div>`;
    sheet.onclick = e => { if (e.target === sheet) return close(); const b = e.target.closest('button'); if (b) onClick(b); };
    document.body.appendChild(sheet);
  }
  const head = t => `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><b style="font-size:17px">${t}</b><button type="button" data-x aria-label="Close" style="${BTN}">&#10005;</button></div>`;

  function list(redraw) {
    open(head('Indicators') + GROUPS.map(([g, keys]) => `<p style="margin:14px 0 6px;color:#A39DBD;font-weight:600">${g}</p>` + keys.map(k => `<button type="button" data-k="${k}" style="display:flex;justify-content:space-between;width:100%;margin-bottom:6px;${BTN}"><span>${name(k)}</span><span style="color:#34D399">${on[k] ? '&#10003; Added' : ''}</span></button>`).join('')).join(''),
      b => ('x' in b.dataset ? close() : settings(b.dataset.k, redraw)));
  }

  function settings(k, redraw) {
    const row = (label, input) => `<label style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">${label}${input}</label>`;
    const box = 'width:110px;height:40px;box-sizing:border-box;padding:4px 10px;border:1px solid rgba(255,255,255,.2);border-radius:10px;background:#0B0A12;color:#fff;font:15px system-ui';
    const form = (values, color) => {
      open(head(name(k)) + fields(k).map(([label], i) => row(label, `<input type="number" inputmode="decimal" step="any" data-i="${i}" value="${values[i]}" style="${box}">`)).join('')
        + row('Colour', `<input type="color" data-c value="${color}" style="${box}">`)
        + `<div style="display:flex;gap:8px;margin-top:6px"><button type="button" data-ok style="flex:1;${MAIN}">${on[k] ? 'Apply' : 'Add'}</button>${on[k] ? `<button type="button" data-rm style="${BTN}">Remove</button>` : ''}</div>`
        + `<button type="button" data-reset style="width:100%;margin-top:8px;${BTN}">Reset to default</button>`,
      b => {
        if ('x' in b.dataset) return list(redraw);
        if ('reset' in b.dataset) return form(fields(k).map(f => Number(f[1])), COL[0]);
        if ('ok' in b.dataset) {
          const v = fields(k).map(([label, d], i) => clean(label, Number(sheet.querySelector(`[data-i="${i}"]`).value), Number(d)));
          const c = sheet.querySelector('[data-c]').value;
          set[k] = { v, c: c.toUpperCase() === COL[0] ? undefined : c }; on[k] = true;
        } else on[k] = false;
        save(); close(); redraw();
      });
    };
    form(val(k), set[k]?.c || COL[0]);
  }

  function button(cv, redraw) {
    const box = cv.parentElement;
    if (!box || !box.classList.contains('chartbox')) return;
    const row = box.querySelector('.cpills');   // the top row: symbol, timeframe, then this button
    let w = box.querySelector('.indw');
    if (!w) {
      w = document.createElement('button'); w.type = 'button'; w.className = row ? 'cpill indw' : 'indw'; w.textContent = '\u0192x'; w.setAttribute('aria-label', 'Indicators'); w.title = 'Indicators';
      w.style.cssText = row ? 'flex:none' : 'position:absolute;right:48px;top:6px;z-index:2;' + BTN;
      w.onclick = () => list(w._redraw);
      (row || box).appendChild(w);
    }
    w._redraw = redraw;
  }
  return { draw, button, height };
})();
