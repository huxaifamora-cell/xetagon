// Belt ranks, earned by verified LIVE account balance. A belt is never taken away.
// Keep the names equal to server/ranks.js and the amounts equal to server/balancerank.js.
const BELTS = ['White Belt', 'Yellow Belt', 'Orange Belt', 'Green Belt', 'Blue Belt', 'Purple Belt', 'Brown Belt', 'Black Belt 1', 'Black Belt 2', 'Black Belt 3', 'Black Belt 4', 'Black Belt 5', 'Black Belt 6', 'Black Belt 7', 'Black Belt 8', 'Black Belt 9', 'Black Belt 10'];
const BELT_USD = [50, 100, 250, 500, 1000, 2500, 5000, 10000, 20000, 35000, 50000, 100000, 250000, 500000, 1000000, 5000000, 10000000];
const BELT_COL = ['#FFFFFF', '#FFD400', '#FF8A00', '#00C853', '#1E6BFF', '#8E44EC', '#8B5A2B'];
let rkSub = null, rkSent = '';
const rkBackH = () => setTab('home');
// The belt is the katana ninja (web/ninja.png, used as a mask) filled with the belt colour. Black belts are black with a light edge and a gold Roman numeral (I-X) for the dan.
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];   // dan number shown on the black belt ninja
const beltTxt = n => n > 7 ? '#E6E6E6' : n ? BELT_COL[n - 1] : '#8A8F98';   // label colour that matches the ninja (black belts: pale, black text would vanish on the dark page)
const belt = (n, w = 56) => { const c = n ? BELT_COL[n - 1] || '#111' : '#8A8F98', dan = Math.max(0, n - 7), sz = Math.round(w * 1.6);
  return `<span class="ninja${n > 7 ? ' blk' : ''}" style="--c:${c};width:${sz}px;height:${sz}px" aria-hidden="true"><b></b>${dan ? `<u style="font-size:${Math.max(7, Math.round(sz * .17))}px">${ROMAN[dan - 1]}</u>` : ''}</span>`; };
// Shareable ninja pictures (1080x1080 PNG, one per belt) live in web/ranks/, made for posting on social media.
const RK_FILES = ['white-belt', 'yellow-belt', 'orange-belt', 'green-belt', 'blue-belt', 'purple-belt', 'brown-belt', 'black-belt-1', 'black-belt-2', 'black-belt-3', 'black-belt-4', 'black-belt-5', 'black-belt-6', 'black-belt-7', 'black-belt-8', 'black-belt-9', 'black-belt-10'];
const rkPng = k => `belt-${String(k + 1).padStart(2, '0')}-${RK_FILES[k]}.png`;
// Telegram's in-app browser ignores plain download links on many phones, so use its own download dialog when it has one.
function rkDownload(file) {
  const url = location.origin + '/static/ranks/' + file;
  if (tg && tg.downloadFile && tg.isVersionAtLeast && tg.isVersionAtLeast('8.0')) tg.downloadFile({ url, file_name: file });
  else if (tg && tg.openLink) tg.openLink(url);
  else { const a = document.createElement('a'); a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove(); }
}
async function rk() { let r = {}; try { r = await api('/api/rank/floor'); } catch { /* not linked or offline */ } return { n: Math.floor(Number(r.xp) || 0), usd: r.usd }; }
const rkEsc = t => String(t).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
// the person's Telegram username (username when they have no first name), shown after the ninja in the belt colour
const rkName = () => { const u = tg && tg.initDataUnsafe && tg.initDataUnsafe.user; return u ? (u.first_name || u.username || '') : ''; };
function rkHeader(n) {
  const el = document.getElementById('hrank'); if (el) el.innerHTML = `${belt(n, 24)}${n ? `<b class="hr" style="color:${beltTxt(n)}">${BELTS[n - 1]}</b>` : ''}${rkName() ? `<b class="hn" style="color:${beltTxt(n)}">${rkEsc(rkName())}</b>` : ''}`;
  const key = String(n); if (key !== rkSent) { rkSent = key; api('/api/rank', { method: 'POST', body: JSON.stringify({ r: n, b: null }) }).catch(() => {}); }
}
async function rkCheckIn() { rkHeader((await rk()).n); }
async function renderRank() {
  if (tg) { tg.BackButton.offClick(rkBackH); tg.BackButton.onClick(rkBackH); tg.BackButton.show(); }   // Telegram's Back leaves Rank for Home
  const { n, usd } = await rk(); if (tab !== 'rank') return; rkHeader(n);
  const money = v => '$' + Number(v).toLocaleString('en-US'), next = BELT_USD[n];
  const pct = next && usd != null ? Math.min(100, Math.max(0, usd / next * 100)) : 0;
  view.innerHTML = `<div class="card" style="text-align:center">${belt(n, 90)}<h3 style="color:${beltTxt(n)}">${n ? BELTS[n - 1] : 'No belt yet'}</h3>
    <p class="small">Link your real-money trading account. The more money in it, the higher your belt (starts at $50). Once you get a belt, you keep it.</p>
    <p class="small">${usd == null ? 'Link a live account to verify your balance.' : 'Live balance: ' + money(usd)}</p>
    ${next ? `<div style="background:var(--inner);height:8px"><div style="background:${beltTxt(n + 1)};height:8px;width:${pct}%"></div></div><p class="small">${BELTS[n]} at ${money(next)}</p>` : '<p class="small">You hold the highest belt.</p>'}</div>`
    + BELTS.map((b, k) => `<div class="card" data-req="${k}" tabindex="0" aria-expanded="false" style="display:flex;flex-wrap:wrap;align-items:center;gap:12px;cursor:pointer">${belt(k + 1, 34)}<b style="flex:1;color:${beltTxt(k + 1)}">${b}</b><span class="mono" style="color:${beltTxt(k + 1)}">${money(BELT_USD[k])}</span><button class="btn" data-dl="${k}" aria-label="Download ${b} picture" style="min-height:38px;padding:6px 12px">PNG</button><p class="small" hidden style="flex-basis:100%;margin:0">${k < n ? 'You already have this belt.' : `Have ${money(BELT_USD[k])} or more in your linked real-money trading account to get this belt.`}</p></div>`).join('');
  const dlAll = document.createElement('div'); dlAll.className = 'card'; dlAll.style.textAlign = 'center';
  dlAll.innerHTML = '<p class="small">Download the ninja pictures to post on your social media.</p><button class="btn" data-dlall="1">Download all ranks (ZIP)</button>';
  view.firstElementChild.after(dlAll);
  // Tap a belt to show or hide what it takes; the PNG button only downloads.
  view.querySelectorAll('[data-req]').forEach(c => {
    const toggle = e => { if (e.target.closest('button')) return; const p = c.querySelector('p'); p.hidden = !p.hidden; c.setAttribute('aria-expanded', String(!p.hidden)); };
    c.onclick = toggle;
    c.onkeydown = e => { if (e.key === 'Enter') toggle(e); };
  });
  view.querySelectorAll('[data-dl]').forEach(b => b.onclick = () => rkDownload(rkPng(Number(b.dataset.dl))));
  view.querySelector('[data-dlall]').onclick = () => rkDownload('xetagon-ninja-ranks.zip');
}
// Parts of the app still call these; there are no drills or exams any more.
const syncFloor = () => rkCheckIn();   // after linking an account, re-check the belt now
const rkAlertOpen = () => {}, rkGuideHook = () => {}, rkGuideBar = () => '', renderQuizMenu = () => {}, alertBadges = () => '';
