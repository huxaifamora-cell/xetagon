// Settings the owner changes on the owner page instead of in Render (Copy, Settings, Owner settings).
//
// What is here: business rules and switches that are safe to change while the app runs. What is NOT here, on purpose: secrets (BOT_TOKEN, PAYOUT_MNEMONIC, the cTrader and Deriv keys,
// TON_API_KEY), startup settings (PORT, WEBAPP_URL, DB_PATH, STATE_CHAT_ID, KEEP_ALIVE, POLL_COMMANDS), and settings that depend on others (PAYOUT_WALLET, TON_NETWORK). Those stay in Render.
//
// How it works: every setting starts at the value from Render (the "default"). The owner can override it here; the override is saved in the Telegram backup, applied at once (no restart) and
// kept in a history. "Reset" goes back to the value in Render. Settings that move money or place trades ask for a confirmation (`sensitive`).
const fail = (reason) => ({ ok: false, reason });

export const GROUPS = [
  { id: 'switch', title: 'Emergency switches' },
  { id: 'payout', title: 'Payout rules' },
  { id: 'slots', title: 'Slot rules' },
  { id: 'links', title: 'Links' },
  { id: 'alerts', title: 'Alerts and trading rules' },
];

const T_ME = /^https:\/\/t\.me\/[^\s"'<>]+$/, HTTPS = /^https:\/\/[^\s"'<>]+$/, USER = /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/;
const onOff = { onLabel: 'On', offLabel: 'Off' };

// key, group, type (bool | enum | int | num | url | support), label, hint; read(cfg) = the value from Render; write(cfg, v) = how it is put back into cfg (default: cfg[key] = v).
export const DEFS = [
  { key: 'paymentsPaused', group: 'switch', type: 'bool', sensitive: true, label: 'Pause new Stars payments', onLabel: 'Paused', offLabel: 'Open', read: () => false, write: () => {},
    hint: 'Paused: nobody can start a new payment (agents, masters, followers). Payments already open are still delivered or refunded.' },
  { key: 'payoutsPaused', group: 'switch', type: 'bool', sensitive: true, label: 'Pause TON payouts', onLabel: 'Paused', offLabel: 'Running', read: () => false, write: () => {},
    hint: 'Paused: no TON is sent to agents and masters. Earnings keep adding up and are paid once you switch this off. A batch already sent is still confirmed.' },
  { key: 'copyEngine', group: 'switch', type: 'enum', sensitive: true, label: 'Copy trading', options: [['off', 'Off'], ['demo', 'Demo only'], ['live', 'Live too']], read: (c) => c.copyEngine || 'off',
    hint: 'Off: nothing is copied. Demo: copies are placed on demo accounts only. Live: real accounts too.' },
  { key: 'stationMode', group: 'switch', type: 'enum', sensitive: true, label: 'Trading from the Cockpit', options: [['off', 'Off'], ['demo', 'Demo only'], ['live', 'Live too']], read: (c) => c.stationMode || 'demo',
    hint: 'Off: no orders from the app. Demo: demo accounts only. Live: real accounts too.' },

  { key: 'payoutDelayDays', group: 'payout', type: 'int', min: 0, max: 90, sensitive: true, unit: 'days', label: 'Days before a sale is paid out', read: (c) => (Number.isInteger(c.payoutDelayDays) ? c.payoutDelayDays : 7),
    hint: 'Applies to sales made from now on; sales already waiting keep their date.' },
  { key: 'payoutMinStars', group: 'payout', type: 'int', min: 1, max: 1_000_000, sensitive: true, unit: 'Stars', label: 'Smallest payout', read: (c) => c.payoutMinStars || 500,
    hint: 'Nobody is paid less than this at a time; smaller earnings wait and add up.' },
  { key: 'payoutDailyMaxStars', group: 'payout', type: 'int', min: 1, max: 100_000_000, sensitive: true, unit: 'Stars', label: 'Most paid out in 24 hours', read: (c) => c.payoutDailyMaxStars || 500000,
    hint: 'A safety limit. If it is reached, the rest is paid by itself in the next 24 hours.' },
  { key: 'starUsd', group: 'payout', type: 'num', min: 0.001, max: 1, sensitive: true, unit: 'dollars', label: 'What Telegram pays you for one Star', read: (c) => c.starUsd || 0.013,
    hint: 'Used to turn Stars into TON for payouts. Telegram pays about 0.013.' },
  { key: 'tonUsdFixed', group: 'payout', type: 'num', min: 0, max: 10000, zeroOff: true, sensitive: true, unit: 'dollars', label: 'Fixed TON price (0 = read it live)', read: (c) => c.tonUsdFixed || 0,
    hint: 'Leave at 0 to read the TON price live from two sources that must agree. A fixed price must be kept up to date by you.' },

  { key: 'slotsEnforced', group: 'slots', type: 'bool', sensitive: true, label: 'Followers need a slot', onLabel: 'Required', offLabel: 'Not required', read: (c) => c.slotsEnforced === true,
    hint: 'Not required: anyone can follow a master for free. People already following keep copying either way.' },
  { key: 'payOrderMinutes', group: 'slots', type: 'int', min: 5, max: 1440, unit: 'minutes', label: 'How long an unpaid order stays open', read: (c) => c.payOrderMinutes || 30,
    hint: 'After this the order closes by itself and its slots are released.' },
  { key: 'slotPackSlots', group: 'slots', type: 'int', min: 2000, max: 1_000_000, sensitive: true, unit: 'slots', label: 'Slots in one pack', read: (c) => c.slotPackSlots || 2000,
    hint: 'Never below 2,000. Pack orders already open keep the size they were made with. Check the pack price in Slot prices after changing this.' },

  { key: 'groupUrl', group: 'links', type: 'url', pattern: T_ME, allowEmpty: true, label: 'Telegram group link', read: (c) => c.groupUrl || '', placeholder: 'https://t.me/your_group', hint: 'Empty hides it.' },
  { key: 'channelUrl', group: 'links', type: 'url', pattern: T_ME, allowEmpty: true, label: 'Telegram channel link', read: (c) => c.channelUrl || '', placeholder: 'https://t.me/your_channel', hint: 'Empty hides it.' },
  { key: 'socialFacebookUrl', group: 'links', type: 'url', pattern: HTTPS, allowEmpty: true, label: 'Facebook link', read: (c) => c.socialFacebookUrl || '', placeholder: 'https://www.facebook.com/your_page', hint: 'Empty hides the icon.' },
  { key: 'socialXUrl', group: 'links', type: 'url', pattern: HTTPS, allowEmpty: true, label: 'X link', read: (c) => c.socialXUrl || '', placeholder: 'https://x.com/your_handle', hint: 'Empty hides the icon.' },
  { key: 'socialTiktokUrl', group: 'links', type: 'url', pattern: HTTPS, allowEmpty: true, label: 'TikTok link', read: (c) => c.socialTiktokUrl || '', placeholder: 'https://www.tiktok.com/@your_handle', hint: 'Empty hides the icon.' },
  { key: 'socialYoutubeUrl', group: 'links', type: 'url', pattern: HTTPS, allowEmpty: true, label: 'YouTube link', read: (c) => c.socialYoutubeUrl || '', placeholder: 'https://www.youtube.com/@your_channel', hint: 'Empty hides the icon.' },
  { key: 'miniAppLink', group: 'links', type: 'url', pattern: T_ME, allowEmpty: true, label: 'Mini app link', read: (c) => c.miniAppLink || '', placeholder: 'https://t.me/your_bot/app', trim: true,
    hint: 'The link from BotFather /newapp, so alert buttons open the mini app inside groups and channels.' },
  { key: 'supportUrl', group: 'links', type: 'support', label: 'Support link or username', read: (c) => c.supportUrl || '', placeholder: '@your_support or https://t.me/...',
    hint: 'Where people go to ask for Authorized Agent approval. Use Reset to go back to the Render value.' },

  { key: 'dmAlerts', group: 'alerts', type: 'bool', ...onOff, label: 'Alerts as private messages', read: (c) => c.dmAlerts !== false,
    hint: 'Off: alerts go only to the alert groups and channels.' },
  { key: 'nonSmcAlerts', group: 'alerts', type: 'bool', ...onOff, label: 'Also send the bot\'s own (non-SMC) alerts', read: (c) => c.smcOnly === false, write: (c, v) => { c.smcOnly = !v; },
    hint: 'Off (default): SMC alerts only. On: the bot\'s own alerts are stored and sent too.' },
  { key: 'copyDemoFirst', group: 'alerts', type: 'int', min: 0, max: 100, unit: 'copies', label: 'Demo copies needed before going live', read: (c) => (Number.isInteger(Number(c.copyDemoFirst)) && c.copyDemoFirst !== '' && c.copyDemoFirst !== undefined && c.copyDemoFirst !== null ? Number(c.copyDemoFirst) : 3),
    hint: 'Closed copies a person needs on a demo account before a follow can be switched to live. 0 = no rule.' },
];
const BY_KEY = new Map(DEFS.map((d) => [d.key, d]));

// Checks one value and returns it in its final form.
export function parseSetting(d, raw) {
  if (d.type === 'bool') {
    const s = String(raw).trim().toLowerCase();
    if (raw === true || ['true', '1', 'on', 'yes'].includes(s)) return { ok: true, value: true };
    if (raw === false || ['false', '0', 'off', 'no'].includes(s)) return { ok: true, value: false };
    return fail(`${d.label}: choose one of the two options.`);
  }
  if (d.type === 'enum') {
    const s = String(raw).trim().toLowerCase();
    return d.options.some(([k]) => k === s) ? { ok: true, value: s } : fail(`${d.label}: choose one of the options.`);
  }
  if (d.type === 'int' || d.type === 'num') {
    if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean') return fail(`${d.label}: enter a number.`);
    const x = Number(raw);
    if (!Number.isFinite(x)) return fail(`${d.label}: enter a number.`);
    if (d.type === 'int' && !Number.isInteger(x)) return fail(`${d.label}: enter a whole number.`);
    if (d.zeroOff && x === 0) return { ok: true, value: 0 };
    if (x < d.min || x > d.max) return fail(`${d.label}: enter a number from ${d.min.toLocaleString('en-US')} to ${d.max.toLocaleString('en-US')}.`);
    return { ok: true, value: x };
  }
  if (d.type === 'url') {
    let s = String(raw ?? '').trim(); if (d.trim) s = s.replace(/\/+$/, '');
    if (s === '') return d.allowEmpty ? { ok: true, value: '' } : fail(`${d.label}: enter the link.`);
    return d.pattern.test(s) ? { ok: true, value: s } : fail(`${d.label}: use a full https link${d.pattern === T_ME ? ' that starts with https://t.me/' : ''}.`);
  }
  if (d.type === 'support') {
    const s = String(raw ?? '').trim(), u = USER.exec(s);
    if (HTTPS.test(s)) return { ok: true, value: s };
    if (u) return { ok: true, value: `https://t.me/${u[1]}` };
    return fail(`${d.label}: enter a Telegram username (like @name) or a full https link.`);
  }
  return fail('Unknown setting.');
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export class Settings {
  // cfg: the live config object (the settings are written back into it, so the rest of the code sees them at once). hooks: { key: (value, old) => ... } for what has to be told to a running part.
  constructor({ cfg, hooks = {}, now = () => Date.now(), log = console } = {}) {
    Object.assign(this, { cfg, hooks, now, log });
    this.defaults = new Map(DEFS.map((d) => [d.key, d.read(cfg)]));    // the values from Render, read once at start
    this.over = new Map();                                              // key -> the owner's value
    this.history = [];                                                  // newest last: { at, by, key, text }
    this.onChange = null;
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  value(key) { return this.over.has(key) ? this.over.get(key) : this.defaults.get(key); }
  #show(d, v) {
    if (d.type === 'bool') return v ? (d.onLabel || 'On') : (d.offLabel || 'Off');
    if (d.type === 'enum') return (d.options.find(([k]) => k === v) || [v, v])[1];
    if (d.type === 'url' || d.type === 'support') return v === '' ? 'none' : v;
    if (d.zeroOff && v === 0) return 'read live';
    return `${v.toLocaleString('en-US')}${d.unit ? ' ' + d.unit : ''}`;
  }
  #apply(d, v, old) {
    try { (d.write || ((c, x) => { c[d.key] = x; }))(this.cfg, v); } catch (e) { this.log.warn?.('setting could not be written:', d.key, e.message); }
    try { this.hooks[d.key] && this.hooks[d.key](v, old); } catch (e) { this.log.warn?.('setting could not be applied:', d.key, String(e.message || e).slice(0, 120)); }
  }
  // confirm: required for the settings that move money or place trades (the page asks first).
  set(key, raw, { by = 0, confirm = false } = {}) {
    const d = BY_KEY.get(key); if (!d) return fail('Unknown setting.');
    const p = parseSetting(d, raw); if (!p.ok) return p;
    const old = this.value(key); if (same(old, p.value)) return { ok: true, same: true, value: old };
    if (d.sensitive && confirm !== true) return fail('This setting moves money or trades. Confirm the change.');
    if (same(p.value, this.defaults.get(key))) this.over.delete(key); else this.over.set(key, p.value);
    this.#apply(d, p.value, old);
    this.#log(by, key, `${d.label}: ${this.#show(d, old)} to ${this.#show(d, p.value)}`);
    this.#changed(); return { ok: true, value: p.value };
  }
  // Back to the value from Render.
  reset(key, { by = 0, confirm = false } = {}) {
    const d = BY_KEY.get(key); if (!d) return fail('Unknown setting.');
    if (!this.over.has(key)) return { ok: true, same: true, value: this.value(key) };
    if (d.sensitive && confirm !== true) return fail('This setting moves money or trades. Confirm the change.');
    const old = this.over.get(key), v = this.defaults.get(key); this.over.delete(key);
    this.#apply(d, v, old);
    this.#log(by, key, `${d.label}: ${this.#show(d, old)} back to the Render value, ${this.#show(d, v)}`);
    this.#changed(); return { ok: true, value: v };
  }
  #log(by, key, text) { this.history.push({ at: this.now(), by, key, text }); if (this.history.length > 100) this.history.splice(0, this.history.length - 100); }
  // After a restart: put every saved override back into the running app.
  applyAll() { let n = 0; for (const [key, v] of this.over) { this.#apply(BY_KEY.get(key), v, this.defaults.get(key)); n++; } return n; }

  view() {
    return { groups: GROUPS.map((g) => ({ id: g.id, title: g.title, items: DEFS.filter((d) => d.group === g.id).map((d) => ({
      key: d.key, label: d.label, hint: d.hint || '', type: d.type, options: d.options || null, onLabel: d.onLabel || '', offLabel: d.offLabel || '', unit: d.unit || '', min: d.min, max: d.max,
      placeholder: d.placeholder || '', sensitive: !!d.sensitive, value: this.value(d.key), default: this.defaults.get(d.key), overridden: this.over.has(d.key),
      shown: this.#show(d, this.value(d.key)), defaultShown: this.#show(d, this.defaults.get(d.key)) })) })),
    history: this.history.slice(-20).reverse() };
  }

  // ---- saving (Telegram backup file)
  exportState() { return { over: [...this.over].map(([key, value]) => ({ key, value })), history: this.history }; }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0;
    for (const o of Array.isArray(s.over) ? s.over : []) {
      const d = o && BY_KEY.get(o.key); if (!d) continue;
      const p = parseSetting(d, o.value); if (!p.ok || same(p.value, this.defaults.get(d.key))) continue;
      this.over.set(d.key, p.value); n++;
    }
    for (const h of Array.isArray(s.history) ? s.history : []) {
      if (h && typeof h.text === 'string' && BY_KEY.has(h.key)) this.history.push({ at: Number(h.at) || 0, by: Number.isInteger(h.by) ? h.by : 0, key: h.key, text: h.text.slice(0, 200) });
    }
    if (this.history.length > 100) this.history.splice(0, this.history.length - 100);
    return n;
  }
}
