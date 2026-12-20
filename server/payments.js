// Telegram Stars payments for the slot chain. Everything happens inside Telegram and nothing is done by hand.
//
//   Agent  --Stars--> platform   a pack (default 50,000 Stars = 2,000 slots)      -> slots are added to the agent
//   Master --Stars--> platform   slots bought from an agent (default 125 a slot)   -> slots move from the agent to the master
//   Follower --Stars--> platform the access fee (default 250 Stars)                -> the follower is activated (one of the master's slots is used)
//
// Flow: the app asks for an order (createOrder), the bot makes a Stars invoice for it (invoice), the person pays inside Telegram, Telegram asks the bot to approve the
// payment (preCheckout: the order must still be open, belong to that person, match the amount and still be deliverable), and then tells the bot it went through
// (paid), which delivers the slots straight away. If a paid order cannot be delivered, the Stars are refunded automatically (refundStars).
// Telegram Stars can only be received by the bot, so every payment lands with the platform; `sellerStars` in the owner's view shows what was collected for each agent and master.
import { randomBytes } from 'node:crypto';

const fail = (reason) => ({ ok: false, reason });
const whole = (v) => { const n = Number(v); return Number.isInteger(n) && String(v).trim() !== '' ? n : NaN; };
export const PAY_LIMITS = { openPerBuyer: 5, packsMax: 10, slotsMax: 100000, charges: 3000, keepDone: 200 };
const STATUSES = ['pending', 'expired', 'paid', 'refunded', 'unfulfilled', 'cancelled', 'closed'];

export class Payments {
  // bot: needs createStarsInvoice, answerPreCheckout and refundStars (telegram.js). enabled=false switches payments off.
  constructor({ now = () => Date.now(), bot, slots, social, enabled = true, packStars = 50000, masterStars = 125, followerStars = 250, orderMs = 30 * 60 * 1000, notify = () => {}, log = console } = {}) {
    Object.assign(this, { now, bot, slots, social, packStars, masterStars, followerStars, orderMs, notify, log });
    this.on = !!enabled;
    this.orders = new Map();         // id -> order
    this.charges = new Set();        // Telegram charge ids already handled (a payment is never delivered twice)
    this.onChange = null;            // called after every saved change (the app schedules a backup)
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  get enabled() { return !!(this.on && this.bot); }
  #name(id) { return id ? this.social.nameOf(id) : 'XETAGON'; }
  #tell(id, text) { try { if (id) this.notify(id, text); } catch { /* a message must never break a request */ } }
  #stars(n) { return `${n.toLocaleString('en-US')} Star${n === 1 ? '' : 's'}`; }

  // ---- reservations: slots set aside for an unpaid order, so two buyers cannot be promised the same slot
  reservedSlots(agent) { let n = 0; for (const o of this.orders.values()) if (o.status === 'pending' && o.kind === 'slots' && o.seller === agent) n += o.qty; return n; }
  reservedAccess(master) { let n = 0; for (const o of this.orders.values()) if (o.status === 'pending' && o.kind === 'access' && o.seller === master) n += 1; return n; }

  // Can this order be delivered right now? Used before Telegram takes the Stars.
  #deliverable(o) {
    if (o.kind === 'pack') return this.slots.isAgent(o.buyer) ? { ok: true } : fail('You are not an Authorized Agent any more.');
    if (o.kind === 'slots') {
      if (!this.slots.isAgent(o.seller)) return fail('That agent is not selling slots any more.');
      if (!this.slots.isMaster(o.buyer)) return fail('Switch the master role on first.');
      const a = this.slots.agentView(o.seller); return a && a.balance >= o.qty ? { ok: true } : fail('This agent no longer has enough slots.');
    }
    const mp = this.social.profiles.get(o.seller);
    if (!mp || !mp.master) return fail('That master is not available.');
    if (this.social.follows.has(`${o.buyer}>${o.seller}`)) return fail('You are already copying this master.');
    return this.slots.balanceOf(o.seller) >= 1 ? { ok: true } : fail('This master has no slots left right now.');
  }

  // kind: 'pack' (an agent buys slots from the platform), 'slots' (a master buys from an agent), 'access' (a follower pays for a master)
  createOrder({ kind, buyer, agent, master, qty } = {}) {
    if (!this.enabled) return fail('Payments are not switched on.');
    this.sweep();
    const t = this.now(), mine = [...this.orders.values()].filter((o) => o.buyer === buyer && o.status === 'pending');
    let seller = 0, stars, q = 1;
    if (kind === 'pack') {
      if (!this.slots.isAgent(buyer)) return fail('Only an Authorized Agent can buy a pack.');
      q = whole(qty === undefined ? 1 : qty); if (!(q >= 1 && q <= PAY_LIMITS.packsMax)) return fail(`Buy between 1 and ${PAY_LIMITS.packsMax} packs at a time.`);
      stars = q * this.packStars;
    } else if (kind === 'slots') {
      const a = whole(agent);
      if (!Number.isInteger(a) || !this.slots.isAgent(a)) return fail('That person is not an Authorized Agent.');
      if (a === buyer) return fail('You cannot buy slots from yourself.');
      if (!this.slots.isMaster(buyer)) return fail('Switch the master role on first.');
      q = whole(qty); if (!(q >= 1 && q <= PAY_LIMITS.slotsMax)) return fail('Enter how many slots to buy.');
      const avail = this.slots.agentView(a).balance - this.reservedSlots(a);
      if (q > avail) return fail(`This agent can sell ${Math.max(0, avail)} slot${avail === 1 ? '' : 's'} right now.`);
      seller = a; stars = q * this.masterStars;
    } else if (kind === 'access') {
      const m = whole(master), mp = this.social.profiles.get(m);
      if (!Number.isInteger(m) || !mp || !mp.master) return fail('That master is not available.');
      if (m === buyer) return fail('You cannot copy yourself.');
      if (this.social.follows.has(`${buyer}>${m}`)) return fail('You are already copying this master.');
      if (this.slots.balanceOf(m) - this.reservedAccess(m) < 1) return fail('This master has no slots left right now. Try again later.');
      seller = m; stars = this.followerStars;
    } else return fail('Unknown payment.');
    const dup = mine.find((o) => o.kind === kind && o.seller === seller && o.qty === q && o.stars === stars);
    if (dup) return { ok: true, order: dup, already: true };                                         // asking again shows the same open order
    if (mine.length >= PAY_LIMITS.openPerBuyer) return fail('You have too many unpaid payments open. Pay or cancel one first.');
    const id = randomBytes(5).toString('hex');
    const o = { id, kind, buyer, seller, stars, qty: q, created: t, expires: t + this.orderMs, status: 'pending', note: '', chargeId: '', paidAt: 0, link: '' };
    this.orders.set(id, o); this.#changed();
    return { ok: true, order: o };
  }
  // Makes the Stars invoice for an order (once). The mini app opens the link with Telegram.WebApp.openInvoice.
  async invoice(o) {
    if (o.link) return { ok: true, link: o.link };
    const what = o.kind === 'pack' ? `${o.qty * this.slots.packSlots} slots (${o.qty} pack${o.qty === 1 ? '' : 's'})` : o.kind === 'slots' ? `${o.qty} slot${o.qty === 1 ? '' : 's'} from ${this.#name(o.seller)}` : `Copy access: ${this.#name(o.seller)}`;
    try {
      o.link = await this.bot.createStarsInvoice({ title: o.kind === 'access' ? 'Copy access' : 'XETAGON slots', description: `${what}. ${this.#stars(o.stars)}.`, payload: o.id, stars: o.stars });
      this.#changed(); return { ok: true, link: o.link };
    } catch (e) { this.log.warn?.('stars invoice failed:', String(e.message || e).slice(0, 160)); return fail('Could not open the payment. Try again in a moment.'); }
  }
  cancel(id, who) {
    const o = this.orders.get(id); if (!o || o.buyer !== who) return fail('That payment is not yours.');
    if (o.status !== 'pending') return fail('That payment is not waiting any more.');
    o.status = 'cancelled'; this.#changed(); return { ok: true };
  }
  // Orders past their time stop reserving slots and can no longer be paid.
  sweep() {
    const t = this.now(); let c = false;
    for (const o of this.orders.values()) if (o.status === 'pending' && t >= o.expires) { o.status = 'expired'; c = true; }
    const done = [...this.orders.values()].filter((o) => o.status !== 'pending' && o.status !== 'unfulfilled').sort((a, b) => b.created - a.created);
    for (const o of done.slice(PAY_LIMITS.keepDone)) { this.orders.delete(o.id); c = true; }
    if (c) this.#changed();
  }

  // ---- Telegram asks whether it may take the Stars (it waits about 10 seconds). Answer ok only for a real, open, deliverable order of that person.
  preCheckout(q) {
    this.sweep();
    const o = q && this.orders.get(String(q.invoice_payload || ''));
    if (!this.enabled) return fail('Payments are switched off.');
    if (!q || q.currency !== 'XTR' || !o || !q.from || o.buyer !== q.from.id) return fail('This payment was not found. Start it again from the app.');
    if (o.status !== 'pending') return fail(o.status === 'paid' ? 'This payment is already done.' : 'This payment is not open any more. Start it again from the app.');
    if (q.total_amount !== o.stars) return fail('The amount does not match. Start the payment again.');
    return this.#deliverable(o);
  }

  // ---- Telegram says the Stars were taken (message.successful_payment). Deliver now; if that cannot be done, give the Stars back.
  async paid(sp, from) {
    if (!sp || sp.currency !== 'XTR' || !sp.telegram_payment_charge_id) return { ok: false };
    const chargeId = String(sp.telegram_payment_charge_id).slice(0, 120);
    if (this.charges.has(chargeId)) return { ok: true, duplicate: true };                           // the same update arriving twice
    this.charges.add(chargeId); if (this.charges.size > PAY_LIMITS.charges) this.charges = new Set([...this.charges].slice(-PAY_LIMITS.charges));
    const o = this.orders.get(String(sp.invoice_payload || ''));
    if (!o || o.buyer !== from || o.stars !== sp.total_amount || !['pending', 'expired'].includes(o.status)) {
      // Not an open order of this person (or paid twice): nothing to deliver, so the Stars go straight back.
      const back = await this.#refund(from, chargeId);
      this.#tell(from, back ? `This payment (${this.#stars(Number(sp.total_amount) || 0)}) could not be matched to an open order, so the Stars were refunded to you.` : 'A payment could not be matched to an open order. Please contact support with the time of the payment.');
      this.#changed(); return { ok: false, refunded: back };
    }
    o.chargeId = chargeId; o.paidAt = this.now();
    const r = this.#apply(o);
    if (r.ok) { o.status = 'paid'; o.note = r.note || ''; this.#delivered(o); }
    else await this.#undelivered(o, String(r.reason || 'Could not finish.'));
    this.#changed(); return { ok: r.ok };
  }
  #delivered(o) {
    const s = this.#stars(o.stars);
    if (o.kind === 'pack') this.#tell(o.buyer, `Payment received: ${s}. ${o.qty * this.slots.packSlots} slots were added to your agent desk.`);
    else if (o.kind === 'slots') { this.#tell(o.buyer, `Payment received: ${s}. ${o.qty} slot${o.qty === 1 ? '' : 's'} added to your account.`); this.#tell(o.seller, `${this.#name(o.buyer)} bought ${o.qty} slot${o.qty === 1 ? '' : 's'} from you (${s}). The slots were sent.`); }
    else { this.#tell(o.buyer, `Payment received: ${s}. You can now copy ${this.#name(o.seller)}. Open the Copy tab (Following) to choose your copy settings.`); const left = this.slots.balanceOf(o.seller); this.#tell(o.seller, `${this.#name(o.buyer)} paid for access (${s}) and was activated. You have ${left} slot${left === 1 ? '' : 's'} left.`); }
  }
  // Paid but not deliverable (a slot ran out in the last seconds): refund by itself; only if that also fails does the order wait for the owner.
  async #undelivered(o, reason) {
    o.note = reason.slice(0, 160);
    if (await this.#refund(o.buyer, o.chargeId)) { o.status = 'refunded'; this.#tell(o.buyer, `Your payment of ${this.#stars(o.stars)} could not be completed: ${o.note} The Stars were refunded to you.`); return; }
    o.status = 'unfulfilled';
    this.#tell(o.buyer, `Your payment of ${this.#stars(o.stars)} arrived, but it could not be completed: ${o.note} It will be fixed or refunded; contact support if you do not hear back.`);
  }
  async #refund(userId, chargeId) {
    try { await this.bot.refundStars(userId, chargeId); return true; }
    catch (e) { this.log.warn?.('stars refund failed:', String(e.message || e).slice(0, 160)); return false; }
  }
  #apply(o) {
    if (o.kind === 'pack') return this.slots.creditPack(o.buyer, { packs: o.qty, by: 0, note: `Stars ${o.chargeId.slice(0, 8)}` });
    if (o.kind === 'slots') return this.slots.sell(o.seller, o.buyer, o.qty);
    const f = o.buyer, m = o.seller, k = `${f}>${m}`;
    if (this.social.follows.has(k)) return { ok: true, note: 'Already had access.' };
    if (!this.social.requests.has(k)) {
      const r = this.social.follow(f, m); if (!r.ok) return r;
      if (!r.pending) return { ok: true };                                                         // slots are off for this follower: following started at once
    }
    return this.social.approve(m, f);                                                              // uses one of the master's slots
  }
  // The owner fixes an order that was paid but could not be delivered or refunded: retry it, refund it, or close it.
  async resolve(id, action) {
    const o = this.orders.get(id); if (!o) return fail('That payment was not found.');
    if (o.status !== 'unfulfilled') return fail('Only an unfulfilled payment can be changed.');
    if (action === 'dismiss') { o.status = 'closed'; o.note = 'Closed by the owner.'; this.#changed(); return { ok: true }; }
    if (action === 'refund') {
      if (!(await this.#refund(o.buyer, o.chargeId))) return fail('Telegram would not refund it. Try again, or refund it from the bot\'s Stars page.');
      o.status = 'refunded'; o.note = 'Refunded by the owner.'; this.#tell(o.buyer, `Your payment of ${this.#stars(o.stars)} was refunded.`); this.#changed(); return { ok: true };
    }
    if (action !== 'retry') return fail('Choose retry, refund or close.');
    const r = this.#apply(o);
    if (r.ok) { o.status = 'paid'; o.note = 'Completed by the owner.'; this.#tell(o.buyer, 'Your payment was completed.'); this.#changed(); return { ok: true }; }
    o.note = String(r.reason || '').slice(0, 160); this.#changed(); return fail(r.reason || 'Still could not finish.');
  }

  // ---- views
  view(o) {
    return { id: o.id, kind: o.kind, status: o.status, qty: o.qty, stars: o.stars, created: o.created, expires: o.expires, left: o.status === 'pending' ? Math.max(0, Math.floor((o.expires - this.now()) / 1000)) : 0,
      link: o.status === 'pending' ? o.link : '', note: o.note, paidAt: o.paidAt, buyer: o.buyer, seller: o.seller, buyerName: this.#name(o.buyer), toName: o.seller ? this.#name(o.seller) : 'XETAGON' };
  }
  get(id, who, admin = false) { const o = this.orders.get(id); return o && (admin || o.buyer === who || o.seller === who) ? o : null; }
  listFor(who, n = 15) {
    const mine = [...this.orders.values()].filter((o) => o.buyer === who || (o.seller === who && o.status === 'paid')).sort((a, b) => b.created - a.created).slice(0, n);
    return mine.map((o) => ({ ...this.view(o), you: o.buyer === who ? 'buyer' : 'seller' }));
  }
  adminView() {
    const all = [...this.orders.values()], c = (s) => all.filter((o) => o.status === s).length;
    const row = (o) => ({ ...this.view(o), sellerName: o.seller ? this.#name(o.seller) : 'XETAGON' });
    const by = new Map(); let total = 0;
    for (const o of all) if (o.status === 'paid') { total += o.stars; if (o.seller) { const x = by.get(o.seller) || { id: o.seller, name: this.#name(o.seller), stars: 0, orders: 0 }; x.stars += o.stars; x.orders++; by.set(o.seller, x); } }
    return { enabled: this.enabled, pending: c('pending'), expired: c('expired'), paid: c('paid'), refunded: c('refunded'), unfulfilled: c('unfulfilled'), totalStars: total,
      sellerStars: [...by.values()].sort((a, b) => b.stars - a.stars),
      attention: all.filter((o) => o.status === 'unfulfilled').map(row), recent: all.filter((o) => o.status !== 'unfulfilled').sort((a, b) => b.created - a.created).slice(0, 10).map(row) };
  }

  // ---- saving (Telegram backup file). Old USDT records in a backup have no Stars amount and are left out.
  exportState() { return { orders: [...this.orders.values()].map(({ link, ...o }) => o), charges: [...this.charges].slice(-PAY_LIMITS.charges) }; }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    let n = 0; const num = (v) => { const x = Number(v); return Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0; };
    for (const o of Array.isArray(s.orders) ? s.orders : []) {
      if (!o || typeof o.id !== 'string' || !/^[0-9a-f]{10}$/.test(o.id) || !['pack', 'slots', 'access'].includes(o.kind) || !Number.isInteger(o.buyer) || !Number.isInteger(o.stars) || o.stars <= 0) continue;
      this.orders.set(o.id, { id: o.id, kind: o.kind, buyer: o.buyer, seller: Number.isInteger(o.seller) ? o.seller : 0, stars: o.stars, qty: Math.max(1, num(o.qty)), created: num(o.created), expires: num(o.expires),
        status: STATUSES.includes(o.status) ? o.status : 'closed', note: String(o.note || '').slice(0, 160), chargeId: typeof o.chargeId === 'string' ? o.chargeId.slice(0, 120) : '', paidAt: num(o.paidAt), link: '' }); n++;
    }
    for (const h of Array.isArray(s.charges) ? s.charges : []) if (typeof h === 'string' && h.length <= 120) this.charges.add(h);
    return n;
  }
}
