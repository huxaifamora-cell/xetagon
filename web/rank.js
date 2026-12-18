// Belt ranks, earned by verified LIVE account balance. A belt is never taken away.
// Keep the names equal to server/ranks.js and the amounts equal to server/balancerank.js.
const BELTS = ['White Belt', 'Yellow Belt', 'Orange Belt', 'Green Belt', 'Blue Belt', 'Purple Belt', 'Brown Belt', 'Black Belt 1', 'Black Belt 2', 'Black Belt 3', 'Black Belt 4', 'Black Belt 5', 'Black Belt 6', 'Black Belt 7', 'Black Belt 8', 'Black Belt 9', 'Black Belt 10'];
const BELT_USD = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 20000, 35000, 50000, 100000, 250000, 500000, 1000000, 5000000, 10000000];
const BELT_COL = ['#FFFFFF', '#FFD400', '#FF8A00', '#00C853', '#1E6BFF', '#8E44EC', '#8B5A2B'];
let rkSub = null, rkSent = '';
const rkBackH = () => setTab('home');
const belt = (n, w = 56) => { const c = BELT_COL[n - 1] || '#111', dan = Math.max(0, n - 7);   // black belts carry one gold stripe per dan
  let s = ''; for (let k = 0; k < dan; k++) s += `<rect x="${98 - k * 4}" y="11" width="2.5" height="14" fill="#E3C16A"/>`;
  return `<svg viewBox="0 0 120 36" width="${w * 2}" aria-hidden="true"><g fill="${c}" stroke="#777" stroke-width=".8"><rect x="2" y="11" width="116" height="14"/><path d="M52 25l-12 10h11l9-10zM68 25l12 10H69l-9-10z"/><rect x="50" y="8" width="20" height="20" rx="3"/></g>${s}</svg>`; };
async function rk() { let r = {}; try { r = await api('/api/rank/floor'); } catch { /* not linked or offline */ } return { n: Math.floor(Number(r.xp) || 0), usd: r.usd }; }
function rkHeader(n) {
  const el = document.getElementById('hrank'); if (el) el.innerHTML = n ? `${belt(n, 24)}<b class="hr">${BELTS[n - 1]}</b>` : '';
  const key = String(n); if (key !== rkSent) { rkSent = key; api('/api/rank', { method: 'POST', body: JSON.stringify({ r: n, b: null }) }).catch(() => {}); }
}
async function rkCheckIn() { rkHeader((await rk()).n); }
async function renderRank() {
  if (tg) { tg.BackButton.offClick(rkBackH); tg.BackButton.onClick(rkBackH); tg.BackButton.show(); }   // Telegram's Back leaves Rank for Home
  const { n, usd } = await rk(); if (tab !== 'rank') return; rkHeader(n);
  const money = v => '$' + Number(v).toLocaleString('en-US'), next = BELT_USD[n];
  const pct = next && usd != null ? Math.min(100, Math.max(0, usd / next * 100)) : 0;
  view.innerHTML = `<div class="card" style="text-align:center">${n ? belt(n, 90) : ''}<h3>${n ? BELTS[n - 1] : 'No belt yet'}</h3>
    <p class="small">${usd == null ? 'Link a live account to verify your balance.' : 'Live balance: ' + money(usd)}</p>
    ${next ? `<div style="background:var(--inner);height:8px"><div style="background:var(--up);height:8px;width:${pct}%"></div></div><p class="small">${BELTS[n]} at ${money(next)}</p>` : '<p class="small">You hold the highest belt.</p>'}</div>`
    + BELTS.map((b, k) => `<div class="card" style="display:flex;align-items:center;gap:12px;opacity:${k < n ? 1 : .55}">${belt(k + 1, 34)}<b style="flex:1">${b}</b><span class="mono">${money(BELT_USD[k])}</span></div>`).join('');
}
// Parts of the app still call these; there are no drills or exams any more.
const syncFloor = () => rkCheckIn();   // after linking an account, re-check the belt now
const rkAlertOpen = () => {}, rkGuideHook = () => {}, rkGuideBar = () => '', renderQuizMenu = () => {}, alertBadges = () => '';
