// Wallet-to-wallet USDT payments (TON) for the slot chain, with no central account.
//
//   Agent --pays--> platform wallet     a pack ($1,000 = 2,000 slots)          -> slots are added to the agent
//   Master --pays--> agent's own wallet  slots at the master price               -> slots move from the agent to the master
//   Follower --pays--> master's own wallet the access fee ($5)                   -> the follower is activated (one slot used)
//
// Each payment goes straight from the buyer's wallet to the seller's wallet. The platform never holds or moves anyone's money: it creates an order with an
// EXACT amount (the price plus a few millionths of a dollar that are unique to the order), reads the chain (ton.js) to see that this exact amount arrived at
// the seller's address, and then updates the slot ledger. An order is kept for a few minutes; a payment that arrives late is still accepted for a day.
// If the payment arrived but the slots or the master's slot are gone, the order is marked "unfulfilled" and the owner and both people are told (no money is held,
// so the seller refunds the buyer directly).
import { randomBytes } from 'node:crypto';
import { parseAddress, friendlyOf, toUnits, fromUnits, MICRO } from './ton.js';

const fail = (reason) => ({ ok: false, reason });
const whole = (v) => { const n = Number(v); return Number.isInteger(n) && String(v).trim() !== '' ? n : NaN; };
export const PAY_LIMITS = { openPerBuyer: 5, packsMax: 10, slotsMax: 100000, tails: 999, seen: 3000, keepDone: 200, name: 30 };
const OPEN = ['pending', 'expired'];                       // can still be matched by an arriving payment (expired only inside the late window)

export class Payments {
  constructor({ now = () => Date.now(), client, slots, social, platformAddress, network = 'mainnet', packUsd = 1000, masterPrice = 2.5, followerFee = 5,
    orderMs = 30 * 60 * 1000, lateMs = 24 * 3600 * 1000, notify = () => {}, log = console, random = Math.random } = {}) {
    Object.assign(this, { now, client, slots, social, network, packUsd, masterPrice, followerFee, orderMs, lateMs, notify, log, random });
    this.platform = parseAddress(platformAddress);
    this.wallets = new Map();        // user id -> { raw, at }: where a person receives USDT
    this.orders = new Map();         // id -> order
    this.seen = new Set();           // transaction hashes already used for an order (never used twice)
    this.onChange = null;            // called after every saved change (the app schedules a backup)
    this.lastError = ''; this.lastPoll = 0; this.polling = false;
    this.waiting = null;             // set while poll() runs so a second call joins it
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  get enabled() { return !!(this.client && this.client.ready && this.platform); }
  get usdtAddress() { const m = this.client && this.client.master; return m ? friendlyOf(m.raw, { bounceable: true }) : ''; }       // the token's master address, shown so people can check it is the real USDT
  friendly(raw) { return friendlyOf(raw, { testnet: this.network === 'testnet' }); }
  #name(id) { return id ? this.social.nameOf(id) : 'XETAGON'; }
  #tell(id, text) { try { if (id) this.notify(id, text); } catch { /* a message must never break a request */ } }

  // ---- wallets: where a person receives USDT (agents and masters need one)
  setWallet(id, text) {
    const a = parseAddress(text);
    if (!a) return fail('That is not a valid TON address. Copy it again from your wallet (it starts with UQ or EQ and has 48 characters).');
    if (a.testOnly && this.network === 'mainnet') return fail('That is a test network address. Use your real TON wallet address.');
    if (this.platform && a.raw === this.platform.raw) return fail('That is the platform address. Use your own wallet.');
    this.wallets.set(id, { raw: a.raw, at: this.now() }); this.#changed();
    return { ok: true, address: this.friendly(a.raw) };
  }
  clearWallet(id) {
    if ([...this.orders.values()].some((o) => o.seller === id && OPEN.includes(o.status))) return fail('Someone is paying you right now. Remove your wallet when those payments are done.');
    if (this.wallets.delete(id)) this.#changed();
    return { ok: true };
  }
  walletOf(id) { const w = this.wallets.get(id); return w ? this.friendly(w.raw) : null; }

  // ---- reservations: slots set aside for an unpaid order, so two buyers cannot be promised the same slot
  reservedSlots(agent) { let n = 0; for (const o of this.orders.values()) if (o.status === 'pending' && o.kind === 'slots' && o.seller === agent) n += o.qty; return n; }
  reservedAccess(master) { let n = 0; for (const o of this.orders.values()) if (o.status === 'pending' && o.kind === 'access' && o.seller === master) n += 1; return n; }

  // A few millionths of a dollar added to the price so every open order has its own exact amount.
  #tail(to, base) {
    const used = new Set(); const t = this.now();
    for (const o of this.orders.values()) if (o.to === to && o.base === base && (o.status === 'pending' || (o.status === 'expired' && t < o.expires + this.lateMs))) used.add(o.tail);
    const start = Math.floor(this.random() * PAY_LIMITS.tails);
    for (let i = 0; i < PAY_LIMITS.tails; i++) { const tail = 1 + ((start + i) % PAY_LIMITS.tails); if (!used.has(tail)) return tail; }
    return 0;
  }

  // kind: 'pack' (an agent buys slots from the platform), 'slots' (a master buys from an agent), 'access' (a follower pays a master)
  createOrder({ kind, buyer, agent, master, qty } = {}) {
    if (!this.enabled) return fail('Payments are not switched on.');
    this.sweep();
    const t = this.now(), mine = [...this.orders.values()].filter((o) => o.buyer === buyer && o.status === 'pending');
    let to, seller = 0, base, q = 1;
    if (kind === 'pack') {
      if (!this.slots.isAgent(buyer)) return fail('Only an Authorized Agent can buy a pack.');
      q = whole(qty === undefined ? 1 : qty); if (!(q >= 1 && q <= PAY_LIMITS.packsMax)) return fail(`Buy between 1 and ${PAY_LIMITS.packsMax} packs at a time.`);
      to = this.platform.raw; base = q * toUnits(this.packUsd);
    } else if (kind === 'slots') {
      const a = whole(agent);
      if (!Number.isInteger(a) || !this.slots.isAgent(a)) return fail('That person is not an Authorized Agent.');
      if (a === buyer) return fail('You cannot buy slots from yourself.');
      if (!this.slots.isMaster(buyer)) return fail('Switch the master role on first.');
      q = whole(qty); if (!(q >= 1 && q <= PAY_LIMITS.slotsMax)) return fail('Enter how many slots to buy.');
      const w = this.wallets.get(a); if (!w) return fail('This agent has not added a wallet yet, so they cannot take payments.');
      const avail = this.slots.agentView(a).balance - this.reservedSlots(a);
      if (q > avail) return fail(`This agent can sell ${Math.max(0, avail)} slot${avail === 1 ? '' : 's'} right now.`);
      to = w.raw; seller = a; base = q * toUnits(this.masterPrice);
    } else if (kind === 'access') {
      const m = whole(master), mp = this.social.profiles.get(m);
      if (!Number.isInteger(m) || !mp || !mp.master) return fail('That master is not available.');
      if (m === buyer) return fail('You cannot copy yourself.');
      if (this.social.follows.has(`${buyer}>${m}`)) return fail('You are already copying this master.');
      const w = this.wallets.get(m); if (!w) return fail('This master has not added a wallet yet, so they cannot take payments.');
      if (this.slots.balanceOf(m) - this.reservedAccess(m) < 1) return fail('This master has no slots left right now. Try again later.');
      to = w.raw; seller = m; base = toUnits(this.followerFee);
    } else return fail('Unknown payment.');
    const dup = mine.find((o) => o.kind === kind && o.seller === seller && o.qty === q && o.base === base && o.to === to);
    if (dup) return { ok: true, order: dup, already: true };                                         // asking again shows the same open order
    if (mine.length >= PAY_LIMITS.openPerBuyer) return fail('You have too many unpaid payments open. Pay or cancel one first.');
    const tail = this.#tail(to, base); if (!tail) return fail('Too many payments are waiting for this recipient. Try again in a few minutes.');
    const id = randomBytes(5).toString('hex');
    const o = { id, kind, buyer, seller, to, base, tail, units: base + tail, qty: q, created: t, expires: t + this.orderMs, status: 'pending', note: '', tx: '', paidAt: 0 };
    this.orders.set(id, o); this.#changed();
    return { ok: true, order: o };
  }
  cancel(id, who) {
    const o = this.orders.get(id); if (!o || o.buyer !== who) return fail('That payment is not yours.');
    if (o.status !== 'pending') return fail('That payment is not waiting any more.');
    o.status = 'cancelled'; this.#changed(); return { ok: true };
  }
  // Orders past their time stop reserving slots; they can still be paid for a while (the late window).
  sweep() {
    const t = this.now(); let c = false;
    for (const o of this.orders.values()) {
      if (o.status === 'pending' && t >= o.expires) { o.status = 'expired'; c = true; }
      if (o.status === 'expired' && t >= o.expires + this.lateMs) { o.status = 'closed'; c = true; }
    }
    const done = [...this.orders.values()].filter((o) => !OPEN.includes(o.status) && o.status !== 'unfulfilled').sort((a, b) => b.created - a.created);
    for (const o of done.slice(PAY_LIMITS.keepDone)) { this.orders.delete(o.id); c = true; }
    if (c) this.#changed();
  }

  // ---- reading the chain
  // Looks at every address with an open order, finds transfers of the exact amount, and applies them. Returns how many orders were paid.
  async poll() {
    if (!this.enabled) return 0;
    if (this.waiting) return this.waiting;
    this.waiting = (async () => {
      try {
        this.sweep();
        const live = [...this.orders.values()].filter((o) => OPEN.includes(o.status));
        if (!live.length) return 0;
        const by = new Map(); for (const o of live) { if (!by.has(o.to)) by.set(o.to, []); by.get(o.to).push(o); }
        let paid = 0; this.lastError = '';
        for (const [to, list] of by) {
          let tx; try { tx = await this.client.incoming(to, Math.floor(Math.min(...list.map((o) => o.created)) / 1000) - 120); }
          catch (e) { this.lastError = String(e.message || e).slice(0, 120); this.log.warn?.('payment check failed:', this.lastError); continue; }
          for (const x of [...tx].sort((a, b) => a.at - b.at)) {
            if (this.seen.has(x.hash)) continue;
            const o = list.find((c) => OPEN.includes(c.status) && c.units === x.amount && x.at * 1000 >= c.created - 60000);
            if (!o) continue;
            this.seen.add(x.hash); this.#settle(o, x); paid++;
          }
        }
        this.lastPoll = this.now();
        if (this.seen.size > PAY_LIMITS.seen) this.seen = new Set([...this.seen].slice(-PAY_LIMITS.seen));
        return paid;
      } finally { this.waiting = null; }
    })();
    return this.waiting;
  }
  // The exact amount arrived: do what the order is for.
  #settle(o, x) {
    o.tx = x.hash; o.paidAt = this.now(); o.from = x.from || '';
    const r = this.#apply(o);
    const amt = fromUnits(o.units);
    if (r.ok) {
      o.status = 'paid'; o.note = r.note || '';
      if (o.kind === 'pack') this.#tell(o.buyer, `Payment received: ${amt} USDT. ${o.qty * this.slots.packSlots} slots were added to your agent desk.`);
      else if (o.kind === 'slots') { this.#tell(o.buyer, `Payment received: ${amt} USDT. ${o.qty} slot${o.qty === 1 ? '' : 's'} added to your account.`); this.#tell(o.seller, `${this.#name(o.buyer)} paid you ${amt} USDT for ${o.qty} slot${o.qty === 1 ? '' : 's'}. The slots were sent.`); }
      else { this.#tell(o.buyer, `Payment received: ${amt} USDT. You can now copy ${this.#name(o.seller)}. Open the Copy tab (Following) to choose your copy settings.`); this.#tell(o.seller, `${this.#name(o.buyer)} paid you ${amt} USDT and was activated. You have ${this.slots.balanceOf(o.seller)} slot${this.slots.balanceOf(o.seller) === 1 ? '' : 's'} left.`); }
    } else {
      o.status = 'unfulfilled'; o.note = String(r.reason || 'Could not finish.').slice(0, 160);
      this.#tell(o.buyer, `Your payment of ${amt} USDT arrived, but it could not be completed: ${o.note} Ask the person you paid for a refund, or contact support.`);
      if (o.seller) this.#tell(o.seller, `${this.#name(o.buyer)} paid you ${amt} USDT but it could not be completed: ${o.note} Please refund them directly or contact support.`);
    }
    this.#changed();
  }
  #apply(o) {
    if (o.kind === 'pack') return this.slots.creditPack(o.buyer, { packs: o.qty, by: 0, note: `USDT ${o.tx.slice(0, 8)}` });
    if (o.kind === 'slots') return this.slots.sell(o.seller, o.buyer, o.qty);
    const f = o.buyer, m = o.seller, k = `${f}>${m}`;
    if (this.social.follows.has(k)) return { ok: true, note: 'Already had access.' };
    if (!this.social.requests.has(k)) {
      const r = this.social.follow(f, m); if (!r.ok) return r;
      if (!r.pending) return { ok: true };                                                         // slots are off for this follower: following started at once
    }
    return this.social.approve(m, f);                                                              // uses one of the master's slots
  }
  // The owner retries an unfulfilled order (for example after adding slots) or closes it.
  resolve(id, action) {
    const o = this.orders.get(id); if (!o) return fail('That payment was not found.');
    if (o.status !== 'unfulfilled') return fail('Only an unfulfilled payment can be changed.');
    if (action === 'dismiss') { o.status = 'closed'; o.note = 'Closed by the owner.'; this.#changed(); return { ok: true }; }
    if (action !== 'retry') return fail('Choose retry or dismiss.');
    const r = this.#apply(o);
    if (r.ok) { o.status = 'paid'; o.note = 'Completed by the owner.'; this.#tell(o.buyer, 'Your payment was completed.'); this.#changed(); return { ok: true }; }
    o.note = String(r.reason || '').slice(0, 160); this.#changed(); return fail(r.reason || 'Still could not finish.');
  }

  // ---- views
  view(o) {
    const to = this.friendly(o.to), m = this.usdtAddress;
    const q = `jetton=${encodeURIComponent(m)}&amount=${o.units}&text=${encodeURIComponent(o.id)}`;
    return { id: o.id, kind: o.kind, status: o.status, qty: o.qty, units: o.units, amount: fromUnits(o.units), to, toName: o.seller ? this.#name(o.seller) : 'XETAGON',
      usdt: m, network: this.network, created: o.created, expires: o.expires, left: o.status === 'pending' ? Math.max(0, Math.floor((o.expires - this.now()) / 1000)) : 0,
      lateHours: Math.round(this.lateMs / 3600000), link: `ton://transfer/${to}?${q}`, web: `https://app.tonkeeper.com/transfer/${to}?${q}`, note: o.note, tx: o.tx, paidAt: o.paidAt,
      buyer: o.buyer, seller: o.seller, buyerName: this.#name(o.buyer) };
  }
  get(id, who, admin = false) { const o = this.orders.get(id); return o && (admin || o.buyer === who || o.seller === who) ? o : null; }
  listFor(who, n = 15) {
    const mine = [...this.orders.values()].filter((o) => o.buyer === who || (o.seller === who && o.status !== 'cancelled')).sort((a, b) => b.created - a.created).slice(0, n);
    return mine.map((o) => ({ ...this.view(o), you: o.buyer === who ? 'buyer' : 'seller' }));
  }
  adminView() {
    const all = [...this.orders.values()], c = (s) => all.filter((o) => o.status === s).length;
    const row = (o) => ({ ...this.view(o), sellerName: o.seller ? this.#name(o.seller) : 'XETAGON' });
    return { enabled: this.enabled, network: this.network, platform: this.platform ? this.friendly(this.platform.raw) : '', pending: c('pending'), expired: c('expired'), paid: c('paid'), unfulfilled: c('unfulfilled'),
      lastPoll: this.lastPoll, lastError: this.lastError, attention: all.filter((o) => o.status === 'unfulfilled').map(row), recent: all.filter((o) => o.status !== 'unfulfilled').sort((a, b) => b.created - a.created).slice(0, 10).map(row) };
  }

  // ---- saving (Telegram backup file)
  exportState() { return { wallets: [...this.wallets].map(([id, w]) => ({ id, raw: w.raw, at: w.at })), orders: [...this.orders.values()], seen: [...this.seen].slice(-PAY_LIMITS.seen) }; }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0; const num = (v) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0; };
    for (const w of Array.isArray(s.wallets) ? s.wallets : []) { const id = Number(w && w.id), a = parseAddress(w && w.raw); if (Number.isInteger(id) && a) { this.wallets.set(id, { raw: a.raw, at: num(w.at) }); n++; } }
    for (const o of Array.isArray(s.orders) ? s.orders : []) {
      const to = parseAddress(o && o.to);
      if (!o || typeof o.id !== 'string' || !/^[0-9a-f]{10}$/.test(o.id) || !['pack', 'slots', 'access'].includes(o.kind) || !to || !Number.isInteger(o.buyer) || !Number.isInteger(o.units) || o.units <= 0) continue;
      const st = ['pending', 'expired', 'paid', 'unfulfilled', 'cancelled', 'closed'].includes(o.status) ? o.status : 'closed';
      this.orders.set(o.id, { id: o.id, kind: o.kind, buyer: o.buyer, seller: Number.isInteger(o.seller) ? o.seller : 0, to: to.raw, base: num(o.base), tail: num(o.tail), units: o.units, qty: Math.max(1, num(o.qty)),
        created: num(o.created), expires: num(o.expires), status: st, note: String(o.note || '').slice(0, 160), tx: typeof o.tx === 'string' ? o.tx.slice(0, 80) : '', paidAt: num(o.paidAt), from: typeof o.from === 'string' ? o.from.slice(0, 80) : '' }); n++;
    }
    for (const h of Array.isArray(s.seen) ? s.seen : []) if (typeof h === 'string' && h.length <= 80) this.seen.add(h);
    return n;
  }
}
export { MICRO };
