// Automatic TON payouts for agents and masters.
//
//   Master --Stars--> bot     (paid slots order: the agent earned it)           -> agent earns 100% of the Stars
//   Follower --Stars--> bot   (access order: the master earned it)              -> master earns 100% of the Stars
//   Agent --Stars--> bot      (a pack from the platform)                        -> platform income, nobody earns anything
//
// Telegram Stars cannot be sent to other people, so what a seller earned is kept here as a ledger (a "lot" per paid order, no platform fee) and
// paid out in TON from a payout wallet the server controls. Everything after the sale is automatic:
//   1. credit(order)    the paid order becomes a lot that matures after `delayDays` (default 7).
//   2. setWallet(...)   the seller gives their own TON address (checked, and active 24 hours later so a stolen login cannot redirect a payout at once).
//   3. run()            every hour: matured lots of people with an active wallet and at least `minStars` are paid in ONE batched TON transaction.
//                       Stars -> TON uses $0.013 a Star (what Telegram pays you) and the live TON price, read from two sources that must agree.
// The one thing that is still done by a person: you withdraw Stars to TON on Fragment from time to time and send that TON to the payout wallet
// (Telegram requires your own Two-Step Verification password for that, nobody else can do it). The owner page shows the address and what is owed.
//
// Safety, because this moves real money:
//   - the "sending" record is saved to the Telegram backup BEFORE anything is sent; if it cannot be saved nothing is sent;
//   - the wallet's own sequence number makes a payment impossible to apply twice; after a crash the record is reconciled against it;
//   - a daily limit (`dailyMaxStars`), a balance check, a price check and a minimum payout protect against mistakes and abuse.
// Do not use the payout wallet for anything else: its sequence number is how a sent batch is recognised.
import { randomBytes } from 'node:crypto';

const fail = (reason) => ({ ok: false, reason });
export const PAYOUT_LIMITS = { walletCooldownMs: 24 * 3600 * 1000, batchMax: 100, history: 300, credited: 6000, feeNano: 10_000_000n, reserveNano: 50_000_000n, minTransferNano: 10_000_000n,
  alertEveryMs: 12 * 3600 * 1000, noWalletNagMs: 7 * 24 * 3600 * 1000, resendAfterMs: 2 * 60 * 1000 };

// ---- TON addresses, checked here without any library: friendly (base64, with its CRC16) or raw (0:abcd...). Only the main workchain (0) is accepted.
const crc16 = (buf) => { let c = 0; for (const b of buf) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; };
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
export function friendlyOf(hashHex, { testnet = false, bounceable = false } = {}) {
  const b = Buffer.alloc(36); b[0] = (bounceable ? 0x11 : 0x51) | (testnet ? 0x80 : 0); b[1] = 0; Buffer.from(hashHex, 'hex').copy(b, 2);
  b.writeUInt16BE(crc16(b.subarray(0, 34)), 34); return b64url(b);
}
export function parseTonAddress(input) {
  const s = String(input ?? '').trim();
  let hash, testnet = false;
  const raw = /^(-?\d+):([0-9a-fA-F]{64})$/.exec(s);
  if (raw) { if (Number(raw[1]) !== 0) return fail('Use a normal TON wallet address (workchain 0).'); hash = raw[2].toLowerCase(); }
  else if (/^[A-Za-z0-9_+/-]{48}$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (b.length !== 36) return fail('That is not a TON address.');
    if (crc16(b.subarray(0, 34)) !== b.readUInt16BE(34)) return fail('That address has a typo in it (the check failed). Copy it again from your wallet.');
    if (![0x11, 0x51, 0x91, 0xd1].includes(b[0])) return fail('That is not a wallet address.');
    if (b[1] !== 0) return fail('Use a normal TON wallet address (workchain 0).');
    testnet = !!(b[0] & 0x80); hash = b.subarray(2, 34).toString('hex');
  } else return fail('Paste your TON wallet address (it starts with UQ or EQ and is 48 characters long).');
  return { ok: true, raw: `0:${hash}`, hash, testnet };
}

const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const num = (v) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0; };
const ton = (nano) => (Number(nano) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 });

export class Payouts {
  // chain: { address(), balance(), seqno(), send(seqno, transfers) } (tonchain.js). price: { tonUsd() }. persist(): saves the state to the backup and resolves true only when it is safely saved.
  constructor({ now = () => Date.now(), delayDays = 7, minStars = 500, starUsd = 0.013, dailyMaxStars = 500000, network = 'mainnet', chain = null, price = null, persist = async () => true,
    notify = () => {}, notifyAdmins = () => {}, nameOf = (id) => String(id), confirmMs = 45000, pollMs = 3000, log = console } = {}) {
    Object.assign(this, { now, delayDays, minStars, starUsd, dailyMaxStars, network, chain, price, persist, notify, notifyAdmins, nameOf, confirmMs, pollMs, log });
    this.wallets = new Map();      // user -> { cur: {raw, friendly, at} | null, next: {raw, friendly, at, activeAt} | null }
    this.lots = new Map();         // order id -> { id, user, stars, at, matureAt, kind }: earned and not paid yet
    this.credited = new Set();     // order ids already credited (an order is credited once)
    this.batches = [];             // payout batches, newest last: { id, at, status: sending|sent, seqno, rate, tries, items: [{ user, stars, nano, address, lots }], sentAt }
    this.earned = 0;               // Stars credited to sellers, all time
    this.paid = new Map();         // user -> { stars, nano, count }
    this.alerted = new Map();      // alert key -> when (alerts are not repeated within 12 hours)
    this.nagged = new Map();       // user -> when they were last told to add a wallet
    this.status = { at: 0, note: 'Has not run yet.', balance: null, rate: 0, address: '' };
    this.onChange = null;
    this.running = false;
    this.paused = false;           // set by the owner (owner page): nothing new is sent; a batch already sent is still confirmed
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  #tell(id, text) { try { if (id) this.notify(id, text); } catch { /* a message must never break a request */ } }
  #alert(key, text) {
    const t = this.now(); if (t - (this.alerted.get(key) || 0) < PAYOUT_LIMITS.alertEveryMs) return;
    this.alerted.set(key, t); try { this.notifyAdmins(text); } catch { /* ignore */ }
  }
  get enabled() { return !!(this.chain && this.price); }
  get stars() { return (n) => `${Number(n).toLocaleString('en-US')} Star${n === 1 ? '' : 's'}`; }

  // ---- earnings
  // A paid order of kind slots (the agent earned it) or access (the master earned it). 100% of the Stars, no fee. Credited once per order.
  credit(o) {
    if (!o || !['slots', 'access'].includes(o.kind) || !Number.isInteger(o.seller) || o.seller <= 0 || !(o.stars > 0)) return false;
    if (this.credited.has(o.id)) return false;
    const at = o.paidAt || this.now();
    this.lots.set(o.id, { id: o.id, user: o.seller, stars: o.stars, at, matureAt: at + this.delayDays * 86400000, kind: o.kind });
    this.earned += o.stars; this.credited.add(o.id); if (this.credited.size > PAYOUT_LIMITS.credited) this.credited = new Set([...this.credited].slice(-PAYOUT_LIMITS.credited));
    this.#changed();
    if (!this.activeWallet(o.seller) && !(this.wallets.get(o.seller) || {}).next && this.now() - (this.nagged.get(o.seller) || 0) > PAYOUT_LIMITS.noWalletNagMs) {
      this.nagged.set(o.seller, this.now());
      this.#tell(o.seller, `You earned ${this.stars(o.stars)} (all of it is yours). Add your TON wallet in the app (Copy, Slots, My earnings) and it is paid to you automatically.`);
    }
    return true;
  }
  // One-time: credit every paid sale the payments list still remembers (switch on with PAYOUT_BACKFILL=1). Already credited orders are skipped.
  backfill(orders) { let n = 0; for (const o of orders || []) if (o.status === 'paid' && this.credit(o)) n++; return n; }

  // ---- wallets
  setWallet(user, address) {
    const p = parseTonAddress(address); if (!p.ok) return p;
    if ((this.network === 'testnet') !== p.testnet) return fail(this.network === 'testnet' ? 'This server pays on the TON test network: use a test address.' : 'That is a test network address. Use your normal TON wallet address.');
    if (this.chain && this.chain.rawAddress && p.raw === this.chain.rawAddress()) return fail('That is the payout wallet itself. Use your own wallet.');
    const w = this.wallets.get(user) || { cur: null, next: null }, t = this.now();
    if (w.cur && w.cur.raw === p.raw) { w.next = null; this.wallets.set(user, w); this.#changed(); return { ok: true, same: true }; }
    const friendly = friendlyOf(p.hash, { testnet: p.testnet });
    w.next = { raw: p.raw, friendly, at: t, activeAt: t + PAYOUT_LIMITS.walletCooldownMs }; this.wallets.set(user, w); this.#changed();
    this.#tell(user, `Your payout wallet was set to ${short(friendly)}. Payouts go to it from ${new Date(w.next.activeAt).toUTCString()}${w.cur ? `; until then they still go to ${short(w.cur.friendly)}` : ''}. If this was not you, remove it in the app and contact support.`);
    return { ok: true, activeAt: w.next.activeAt };
  }
  clearWallet(user) {
    if (!this.wallets.delete(user)) return fail('You have no payout wallet saved.');
    this.#changed(); this.#tell(user, 'Your payout wallet was removed. Payouts wait until you add one again.'); return { ok: true };
  }
  // The wallet payouts go to right now: the saved one, or the new one once its 24 hours have passed.
  activeWallet(user) {
    const w = this.wallets.get(user); if (!w) return null;
    if (w.next && this.now() >= w.next.activeAt) { w.cur = { raw: w.next.raw, friendly: w.next.friendly, at: w.next.at }; w.next = null; this.#changed(); }
    return w.cur;
  }

  // ---- what is owed
  #sums(user) {
    let ready = 0, waiting = 0, next = 0; const t = this.now();
    for (const l of this.lots.values()) if (l.user === user) { if (l.matureAt <= t) ready += l.stars; else { waiting += l.stars; next = next ? Math.min(next, l.matureAt) : l.matureAt; } }
    return { ready, waiting, next };
  }
  #due() {
    const t = this.now(), by = new Map();
    for (const l of [...this.lots.values()].sort((a, b) => a.matureAt - b.matureAt)) if (l.matureAt <= t) { const x = by.get(l.user) || { user: l.user, stars: 0, lots: [], oldest: l.matureAt }; x.stars += l.stars; x.lots.push(l); by.set(l.user, x); }
    return [...by.values()].filter((x) => x.stars >= this.minStars && this.activeWallet(x.user)).sort((a, b) => a.oldest - b.oldest);
  }
  #sent24h() { const t = this.now() - 86400000; let n = 0; for (const b of this.batches) if (b.at >= t) for (const i of b.items) n += i.stars; return n; }

  // ---- the payout run (every hour). Returns a short result; also kept in this.status for the owner page.
  async run() {
    if (this.running) return { ok: false, note: 'Already running.' };
    this.running = true;
    try {
      let r = await this.#run();
      // More people due than one transaction can carry: keep going, one batch after the other, until everyone is paid (at most 20 batches in one run).
      for (let i = 0; i < 19 && r.paid; i++) { const more = await this.#run(); if (!more.paid) break; r = { ok: true, paid: r.paid + more.paid, note: `Paid ${r.paid + more.paid} sellers.` }; }
      this.status.at = this.now(); this.status.note = r.note; return r;
    }
    catch (e) { this.status.at = this.now(); this.status.note = `Stopped: ${String(e.message || e).slice(0, 120)}`; this.log.warn?.('payout run failed:', String(e.message || e).slice(0, 200)); return { ok: false, note: this.status.note }; }
    finally { this.running = false; }
  }
  async #run() {
    if (!this.enabled) return { ok: false, note: 'Payouts are not switched on.' };
    this.status.address = this.chain.address();
    const seq = await this.chain.seqno(), bal = await this.chain.balance(); this.status.balance = bal;
    // 1. A batch that was being sent when the server stopped (or whose confirmation was missed): confirm it from the wallet, or send the very same batch again.
    for (const b of this.batches.filter((x) => x.status === 'sending')) {
      if (seq > b.seqno) { this.#markSent(b); await this.persist(); continue; }
      if (this.now() - b.at < PAYOUT_LIMITS.resendAfterMs) return { ok: true, note: 'Waiting for the last batch to land.' };
      b.tries = (b.tries || 0) + 1;
      try { await this.chain.send(b.seqno, b.items.map((i) => ({ address: i.address, nano: i.nano, comment: `XETAGON payout ${b.id}` }))); } catch (e) { this.log.warn?.('payout resend failed:', String(e.message || e).slice(0, 160)); }
      if (await this.#landed(b)) { this.#markSent(b); await this.persist(); } else { b.at = this.now(); this.#changed(); return { ok: true, note: 'Sent the last batch again, waiting for it to land.' }; }
    }
    if (this.batches.some((x) => x.status === 'sending')) return { ok: true, note: 'Waiting for the last batch to land.' };
    if (this.paused) return { ok: true, note: 'Paused by the owner.' };
    // 2. Who is due.
    const due = this.#due();
    if (!due.length) return { ok: true, note: 'Nothing to pay right now.' };
    // 3. The rate. Two sources must agree (tonchain.js); if they do not, nothing is paid this hour.
    let rate; try { rate = await this.price.tonUsd(); } catch (e) { this.#alert('price', `Payouts are paused: the TON price could not be read safely (${String(e.message || e).slice(0, 100)}). They resume by themselves when it can.`); return { ok: false, note: 'The TON price could not be read safely.' }; }
    this.status.rate = rate;
    // 4. Pick who fits: the wallet balance, the daily limit, the batch size.
    let budget = bal - PAYOUT_LIMITS.reserveNano, capLeft = this.dailyMaxStars - this.#sent24h(); const items = []; let short = false, capped = false, needed = 0n;
    for (const d of due) {
      if (items.length >= Math.min(PAYOUT_LIMITS.batchMax, this.chain.maxMessages || PAYOUT_LIMITS.batchMax)) break;
      const nano = BigInt(Math.floor((d.stars * this.starUsd / rate) * 1e9)), cost = nano + PAYOUT_LIMITS.feeNano;
      if (nano < PAYOUT_LIMITS.minTransferNano) continue;
      if (d.stars > capLeft) { capped = true; continue; }
      if (cost > budget) { short = true; needed += cost; continue; }
      budget -= cost; capLeft -= d.stars; items.push({ user: d.user, stars: d.stars, nano: nano.toString(), address: this.activeWallet(d.user).raw, lots: d.lots.map((l) => l.id), _lots: d.lots });
    }
    if (short) this.#alert('balance', `The payout wallet needs about ${ton(needed + PAYOUT_LIMITS.reserveNano)} more TON to pay everyone who is due. Withdraw Stars to TON on Fragment and send it to ${this.chain.address()}. Payouts go out by themselves once it arrives.`);
    if (capped) this.#alert('cap', `The daily payout limit (${this.stars(this.dailyMaxStars)}) was reached. The rest is paid by itself in the next 24 hours.`);
    if (!items.length) return { ok: true, note: short ? 'Waiting for the payout wallet to be topped up.' : capped ? 'Daily limit reached; the rest follows.' : 'Nothing to pay right now.' };
    // 5. Save the "sending" record FIRST. If it cannot be saved, nothing is sent.
    const b = { id: randomBytes(5).toString('hex'), at: this.now(), status: 'sending', seqno: seq, rate, tries: 0, sentAt: 0, items: items.map(({ _lots, ...i }) => i) };
    for (const i of items) for (const l of i._lots) this.lots.delete(l.id);
    this.batches.push(b); this.#changed();
    if (!(await this.persist())) {
      this.batches.pop(); for (const i of items) for (const l of i._lots) this.lots.set(l.id, l);
      this.#alert('save', 'Payouts are paused: the saved state could not be written to the Telegram backup. Check STATE_CHAT_ID. They resume by themselves.');
      return { ok: false, note: 'The state could not be saved, so nothing was sent.' };
    }
    // 6. Send one batched transaction, then wait for the wallet to take it.
    try { await this.chain.send(seq, b.items.map((i) => ({ address: i.address, nano: i.nano, comment: `XETAGON payout ${b.id}` }))); }
    catch (e) { this.log.warn?.('payout send failed:', String(e.message || e).slice(0, 160)); return { ok: false, note: 'The send failed; it is checked and repeated next hour.' }; }
    if (await this.#landed(b)) { this.#markSent(b); await this.persist(); return { ok: true, note: `Paid ${b.items.length} seller${b.items.length === 1 ? '' : 's'}.`, paid: b.items.length }; }
    return { ok: true, note: 'Sent, waiting for the wallet to confirm.' };
  }
  async #landed(b) {
    const until = this.now() + this.confirmMs;
    for (let first = true; first || this.now() < until; first = false) {
      try { if ((await this.chain.seqno()) > b.seqno) return true; } catch { /* try again */ }
      if (this.pollMs <= 0) break;
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
    return false;
  }
  #markSent(b) {
    b.status = 'sent'; b.sentAt = this.now();
    for (const i of b.items) {
      const p = this.paid.get(i.user) || { stars: 0, nano: '0', count: 0 }; p.stars += i.stars; p.nano = (BigInt(p.nano) + BigInt(i.nano)).toString(); p.count++; this.paid.set(i.user, p);
      this.#tell(i.user, `Payout sent: ${this.stars(i.stars)} as ${ton(i.nano)} TON to your wallet ${short((this.wallets.get(i.user) || {}).cur?.friendly || '')}.`);
    }
    if (this.batches.length > PAYOUT_LIMITS.history) this.batches.splice(0, this.batches.length - PAYOUT_LIMITS.history);
    this.#changed();
  }

  // ---- views
  meView(user) {
    const s = this.#sums(user), w = this.wallets.get(user), cur = this.activeWallet(user), p = this.paid.get(user) || { stars: 0, nano: '0', count: 0 };
    const rate = this.status.rate || 0, est = (stars) => (rate > 0 ? Math.floor((stars * this.starUsd / rate) * 1e9).toString() : '');
    return { enabled: this.enabled, minStars: this.minStars, delayDays: this.delayDays, ready: s.ready, waiting: s.waiting, nextAt: s.next, readyNano: est(s.ready), waitingNano: est(s.waiting),
      wallet: cur ? { friendly: cur.friendly } : null, next: w && w.next ? { friendly: w.next.friendly, activeAt: w.next.activeAt } : null,
      paidStars: p.stars, paidNano: p.nano, paidCount: p.count,
      recent: this.batches.filter((b) => b.items.some((i) => i.user === user)).slice(-8).reverse().map((b) => { const i = b.items.find((x) => x.user === user); return { at: b.sentAt || b.at, status: b.status, stars: i.stars, nano: i.nano }; }) };
  }
  adminView() {
    let ready = 0, waiting = 0, noWallet = new Set(); const t = this.now();
    for (const l of this.lots.values()) { if (l.matureAt <= t) ready += l.stars; else waiting += l.stars; if (!this.activeWallet(l.user)) noWallet.add(l.user); }
    const rate = this.status.rate || 0, est = (stars) => (rate > 0 ? Math.floor((stars * this.starUsd / rate) * 1e9).toString() : '');
    let paidStars = 0; for (const p of this.paid.values()) paidStars += p.stars;
    let inBatches = 0; for (const b of this.batches) if (b.status === 'sending') for (const i of b.items) inBatches += i.stars;
    return { enabled: this.enabled, paused: !!this.paused, network: this.network, starUsd: this.starUsd, earnedStars: this.earned, paidStars, owedStars: ready + waiting + inBatches, address: this.status.address || '', balanceNano: this.status.balance == null ? '' : String(this.status.balance), rate, ready, waiting, readyNano: est(ready), waitingNano: est(waiting),
      sellersWithoutWallet: noWallet.size, sending: this.batches.filter((b) => b.status === 'sending').length, sent24h: this.#sent24h(), dailyMaxStars: this.dailyMaxStars, minStars: this.minStars, delayDays: this.delayDays,
      lastRun: { at: this.status.at, note: this.status.note }, recent: this.batches.slice(-8).reverse().map((b) => ({ id: b.id, at: b.sentAt || b.at, status: b.status, sellers: b.items.length, stars: b.items.reduce((n, i) => n + i.stars, 0), nano: b.items.reduce((n, i) => n + BigInt(i.nano), 0n).toString(), tries: b.tries || 0 })) };
  }

  // How many of the bot's Stars are really the owner's to take. The sellers are owed `owedStars`; the payout wallet already holds part of that as TON (its value in Stars is counted), the rest
  // has to stay in Stars until it is converted and sent there. Refunds still to be made also stay. botStars comes from Telegram (getMyStarBalance); null means it could not be read.
  // Telegram only lets you withdraw Stars older than 21 days, so this is the most you could take, never more: its own withdraw screen shows what is withdrawable today.
  async withdrawView(botStars, refundStars = 0) {
    if (botStars === null || botStars === undefined) return { known: false };
    let owed = 0, t = this.now();
    for (const l of this.lots.values()) owed += l.stars;
    for (const b of this.batches) if (b.status === 'sending') for (const i of b.items) owed += i.stars;
    let rate = this.status.rate || 0;
    if (this.price) { try { rate = await this.price.tonUsd(); } catch { /* the last known rate, or none */ } }
    const usable = this.status.balance == null ? 0n : (BigInt(this.status.balance) > PAYOUT_LIMITS.reserveNano ? BigInt(this.status.balance) - PAYOUT_LIMITS.reserveNano : 0n);
    const walletStars = rate > 0 ? Math.floor((Number(usable) / 1e9) * rate / this.starUsd) : 0;      // what the TON in the payout wallet is worth, in Stars
    const topUpStars = Math.max(0, owed - walletStars);                                              // still to be converted and sent to the wallet
    const keepStars = topUpStars + refundStars;
    return { known: true, botStars, owedStars: owed, refundStars, walletStars, topUpStars, topUpNano: rate > 0 ? Math.floor((topUpStars * this.starUsd / rate) * 1e9).toString() : '',
      keepStars, safeStars: Math.max(0, botStars - keepStars), rate, at: t };
  }

  // ---- saving (Telegram backup file)
  exportState() {
    return { wallets: [...this.wallets].map(([user, w]) => ({ user, cur: w.cur, next: w.next })), lots: [...this.lots.values()], credited: [...this.credited].slice(-PAYOUT_LIMITS.credited), batches: this.batches,
      paid: [...this.paid].map(([user, p]) => ({ user, ...p })), earned: this.earned };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0; const wal = (w) => (w && typeof w.raw === 'string' && /^0:[0-9a-f]{64}$/.test(w.raw) ? { raw: w.raw, friendly: String(w.friendly || '').slice(0, 60), at: num(w.at), ...(w.activeAt !== undefined ? { activeAt: num(w.activeAt) } : {}) } : null);
    for (const v of Array.isArray(s.wallets) ? s.wallets : []) { if (!Number.isInteger(v && v.user)) continue; const cur = wal(v.cur), next = wal(v.next); if (cur || next) { this.wallets.set(v.user, { cur, next }); n++; } }
    for (const l of Array.isArray(s.lots) ? s.lots : []) { if (l && typeof l.id === 'string' && Number.isInteger(l.user) && Number.isInteger(l.stars) && l.stars > 0) { this.lots.set(l.id, { id: l.id, user: l.user, stars: l.stars, at: num(l.at), matureAt: num(l.matureAt), kind: String(l.kind || '').slice(0, 10) }); n++; } }
    for (const id of Array.isArray(s.credited) ? s.credited : []) if (typeof id === 'string' && id.length <= 40) this.credited.add(id);
    for (const b of Array.isArray(s.batches) ? s.batches : []) {
      if (!b || typeof b.id !== 'string' || !['sending', 'sent'].includes(b.status) || !Array.isArray(b.items)) continue;
      const items = b.items.filter((i) => i && Number.isInteger(i.user) && Number.isInteger(i.stars) && /^\d+$/.test(String(i.nano)) && typeof i.address === 'string').map((i) => ({ user: i.user, stars: i.stars, nano: String(i.nano), address: i.address, lots: Array.isArray(i.lots) ? i.lots.map(String) : [] }));
      this.batches.push({ id: b.id, at: num(b.at), status: b.status, seqno: num(b.seqno), rate: Number(b.rate) || 0, tries: num(b.tries), sentAt: num(b.sentAt), items }); n++;
    }
    for (const p of Array.isArray(s.paid) ? s.paid : []) if (Number.isInteger(p && p.user)) this.paid.set(p.user, { stars: num(p.stars), nano: /^\d+$/.test(String(p.nano)) ? String(p.nano) : '0', count: num(p.count) });
    if (s.earned !== undefined) this.earned = num(s.earned);
    else { this.earned = 0; for (const l of this.lots.values()) this.earned += l.stars; for (const p of this.paid.values()) this.earned += p.stars; for (const b of this.batches) if (b.status === 'sending') for (const i of b.items) this.earned += i.stars; }
    return n;
  }
}
