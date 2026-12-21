// Slots: how a follower gets access to copy a master.
//
//   Platform --> Authorized Agent --> Master --> Follower
//
// A slot is just a number in this ledger (nothing to see, copy or share). One slot is used for each follower a master activates.
//   - The platform credits an Authorized Agent with slots after the agent pays for a pack (default 50,000 Stars = 2,000 slots).
//   - A master buys slots from an agent with Telegram Stars (default 125 a slot); the slots move from the agent to the master by themselves.
//   - The follower asks to copy a master and pays the access fee in Stars (default 250); they are activated by themselves and one of the master's slots is used up.
//   - Access lasts until the follower unfollows. The slot does not come back, so a follower who returns needs a new one.
// Slots never expire. The payments are made and recognised in payments.js; this file only keeps the ledger.
// Only the owner (ADMIN_IDS) can approve an Authorized Agent (people contact support first) and credit a pack.
// State is small and lives in memory; exportState/importState save it in the Telegram backup file like the rest of copy trading.
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const fail = (reason) => ({ ok: false, reason });
const key = (f, m) => `${f}>${m}`;
export const PRICE_LIMITS = { packStars: 1_000_000, masterStars: 100_000, followerStars: 100_000 };   // the most the owner can set for a pack, a slot sold by an agent, and a follower's access
export const MIN_BULK_SLOTS = 2000;                // an Authorized Agent buys from the platform in bulk only: 2,000 slots or more at a time
export const SLOT_LIMITS = { qtyMax: 1000000, log: 500, name: 30, note: 80 };
const qtyOf = (v) => { const n = Number(v); return Number.isInteger(n) && String(v).trim() !== '' ? n : NaN; };      // whole numbers only

export class SlotLedger {
  // exempt(id): people who never need a slot to follow (the owner's own copy account). isMaster(id): has the master role on.
  constructor({ now = () => Date.now(), enforced = true, exempt = () => false, isMaster = () => true, packSlots = 2000, packStars = 50000, masterStars = 125, followerStars = 250 } = {}) {
    packSlots = Math.max(MIN_BULK_SLOTS, Math.floor(Number(packSlots)) || MIN_BULK_SLOTS);   // a pack is never smaller than the bulk minimum
    Object.assign(this, { now, enforced: !!enforced, exempt, isMaster, packSlots, packStars, masterStars, followerStars });
    this.agents = new Map();      // id -> { active, since, name, username, balance, bought, packs, sold }
    this.masters = new Map();     // id -> { balance, bought, used }
    this.activations = new Map(); // "follower>master" -> { follower, master, at }: access in force (removed when the follower unfollows)
    this.log = [];                // newest last: { at, kind, from, to, qty, by, note }
    this.onChange = null;         // called after every saved change (the app schedules a backup)
    this.autoPay = false;         // true when payments run in the app: followers pay with Telegram Stars and are activated automatically
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  #add(e) { this.log.push({ at: this.now(), ...e }); if (this.log.length > SLOT_LIMITS.log) this.log.splice(0, this.log.length - SLOT_LIMITS.log); }
  #master(id) { let m = this.masters.get(id); if (!m) { m = { balance: 0, bought: 0, used: 0 }; this.masters.set(id, m); } return m; }

  // The prices the owner sets on the owner page (the Render settings are only the starting values). They apply to NEW orders; an open order keeps the price it was made with.
  prices() { return { packStars: this.packStars, packSlots: this.packSlots, masterStars: this.masterStars, followerStars: this.followerStars, platformPrice: this.platformPrice }; }
  setPrices({ packStars, masterStars, followerStars } = {}, by = 0) {
    const v = { packStars, masterStars, followerStars }, names = { packStars: 'The pack price', masterStars: 'The price of a slot for a master', followerStars: 'The follower access fee' };
    for (const k of Object.keys(v)) {
      const x = Number(v[k]);
      if (!Number.isInteger(x) || x < 1) return fail(`${names[k]} must be a whole number of Stars, 1 or more.`);
      if (x > PRICE_LIMITS[k]) return fail(`${names[k]} cannot be more than ${PRICE_LIMITS[k].toLocaleString('en-US')} Stars.`);
      v[k] = x;
    }
    const was = this.prices();
    if (v.packStars === was.packStars && v.masterStars === was.masterStars && v.followerStars === was.followerStars) return { ok: true, same: true, prices: was };
    Object.assign(this, v);
    this.#add({ kind: 'prices', by, qty: 0, note: `pack ${was.packStars} to ${v.packStars}, slot ${was.masterStars} to ${v.masterStars}, access ${was.followerStars} to ${v.followerStars} Stars` });
    this.#changed(); return { ok: true, prices: this.prices() };
  }

  // What the platform charges an agent for one slot, in Stars (pack price divided by pack size, 25 with the defaults).
  get platformPrice() { return this.packSlots > 0 ? this.packStars / this.packSlots : 0; }

  // ---- who needs a slot
  // Does this follower need a master's activation (one slot) to copy this master? Not when slots are off or the follower is exempt.
  required(f) { return this.enforced && !this.exempt(f); }
  balanceOf(m) { const x = this.masters.get(m); return x ? x.balance : 0; }
  canActivate(m) { return this.balanceOf(m) > 0 ? { ok: true } : fail('You have no slots left. Buy slots from an Authorized Agent first.'); }
  // A master activated a follower: one slot is used up for good.
  consume(m, f) {
    const x = this.#master(m);
    if (x.balance < 1) return fail('You have no slots left. Buy slots from an Authorized Agent first.');
    x.balance -= 1; x.used += 1;
    this.activations.set(key(f, m), { follower: f, master: m, at: this.now() });
    this.#add({ kind: 'activate', from: m, to: f, qty: 1 });
    this.#changed();
    return { ok: true, balance: x.balance };
  }
  // The follower unfollowed: the access ends. The slot stays used.
  released(f, m) { if (this.activations.delete(key(f, m))) this.#changed(); }
  activated(f, m) { return this.activations.has(key(f, m)); }

  // ---- Authorized Agents (approved by the owner after the person contacts support)
  isAgent(id) { const a = this.agents.get(id); return !!(a && a.active); }
  approveAgent(id, by, { name = '', username = '' } = {}) {
    if (!Number.isInteger(id) || id <= 0) return fail('Enter a Telegram id (a number).');
    let a = this.agents.get(id);
    if (a && a.active) return { ok: true, already: true };
    if (!a) { a = { active: true, since: this.now(), name: '', username: '', balance: 0, bought: 0, packs: 0, sold: 0 }; this.agents.set(id, a); }
    a.active = true; if (clean(name, SLOT_LIMITS.name)) a.name = clean(name, SLOT_LIMITS.name); if (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(String(username))) a.username = String(username);
    this.#add({ kind: 'agent', to: id, qty: 1, by, note: 'approved' }); this.#changed();
    return { ok: true };
  }
  // Switching an agent off stops sales; their balance and history are kept.
  removeAgent(id, by) {
    const a = this.agents.get(id); if (!a || !a.active) return fail('That person is not an Authorized Agent.');
    a.active = false; this.#add({ kind: 'agent', to: id, qty: 0, by, note: 'removed' }); this.#changed(); return { ok: true };
  }
  // Keeps an agent's shown name and Telegram username current when they open the app.
  touchAgent(id, { name, username } = {}) {
    const a = this.agents.get(id); if (!a) return;
    let c = false;
    if (clean(name, SLOT_LIMITS.name) && a.name !== clean(name, SLOT_LIMITS.name)) { a.name = clean(name, SLOT_LIMITS.name); c = true; }
    if (/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(String(username || '')) && a.username !== username) { a.username = username; c = true; }
    if (c) this.#changed();
  }
  // The owner credits an agent after the agent paid for a pack: packs (whole packs) or slots (an exact number).
  creditPack(id, { packs, slots, by, note = '' } = {}) {
    const a = this.agents.get(id); if (!a || !a.active) return fail('Approve that person as an Authorized Agent first.');
    const hasSlots = slots !== undefined && slots !== null && slots !== '', hasPacks = packs !== undefined && packs !== null && packs !== '';
    const n = hasSlots ? qtyOf(slots) : qtyOf(packs) * this.packSlots;
    if (!Number.isInteger(n) || n < 1 || n > SLOT_LIMITS.qtyMax) return fail(`Enter a number of packs or slots between 1 and ${SLOT_LIMITS.qtyMax}.`);
    a.balance += n; a.bought += n; if (hasPacks) a.packs += qtyOf(packs);
    this.#add({ kind: 'pack', to: id, qty: n, by, note: clean(note, SLOT_LIMITS.note) }); this.#changed();
    return { ok: true, balance: a.balance, credited: n };
  }
  // The owner gives an agent slots for free (a gift or a promotion). It works whether payments are on or off, only adds to the
  // balance, and is logged as a gift. It is not a purchase: "bought" and "packs" stay as they are, and it is not counted as sales.
  gift(id, qty, by, note = '') {
    const a = this.agents.get(id); if (!a || !a.active) return fail('Approve that person as an Authorized Agent first.');
    const n = qtyOf(qty); if (!Number.isInteger(n) || n < 1 || n > SLOT_LIMITS.qtyMax) return fail(`Enter a number of slots between 1 and ${SLOT_LIMITS.qtyMax}.`);
    a.balance += n; this.#add({ kind: 'gift', to: id, qty: n, by, note: clean(note, SLOT_LIMITS.note) }); this.#changed();
    return { ok: true, balance: a.balance, gifted: n };
  }
  // The owner gives a master slots for free, the same way. The person must have the master role on. Only the balance goes up:
  // "bought" stays as it is, so a gift is never counted as a purchase.
  giftMaster(id, qty, by, note = '') {
    if (!Number.isInteger(id) || !this.isMaster(id)) return fail('That person has not switched the master role on.');
    const n = qtyOf(qty); if (!Number.isInteger(n) || n < 1 || n > SLOT_LIMITS.qtyMax) return fail(`Enter a number of slots between 1 and ${SLOT_LIMITS.qtyMax}.`);
    const m = this.#master(id); m.balance += n;
    this.#add({ kind: 'gift', to: id, qty: n, by, note: clean(note, SLOT_LIMITS.note) }); this.#changed();
    return { ok: true, balance: m.balance, gifted: n };
  }
  // The owner corrects an agent's balance (a mistake, a refund). Negative takes slots away; it never goes below zero.
  adjust(id, delta, by, note = '') {
    const a = this.agents.get(id); if (!a) return fail('That person is not an Authorized Agent.');
    const d = qtyOf(delta); if (!Number.isInteger(d) || d === 0 || Math.abs(d) > SLOT_LIMITS.qtyMax) return fail('Enter a number other than 0.');
    if (a.balance + d < 0) return fail(`The agent only has ${a.balance} slots.`);
    a.balance += d; this.#add({ kind: 'adjust', to: id, qty: d, by, note: clean(note, SLOT_LIMITS.note) }); this.#changed();
    return { ok: true, balance: a.balance };
  }
  // An agent moves slots to a master (the master pays the agent).
  sell(agentId, masterId, qty) {
    const a = this.agents.get(agentId); if (!a || !a.active) return fail('Only an Authorized Agent can sell slots.');
    if (!Number.isInteger(masterId) || !this.isMaster(masterId)) return fail('That person has not switched the master role on.');
    const n = qtyOf(qty); if (!Number.isInteger(n) || n < 1 || n > SLOT_LIMITS.qtyMax) return fail('Enter how many slots to sell.');
    if (n > a.balance) return fail(`You only have ${a.balance} slot${a.balance === 1 ? '' : 's'}.`);
    const m = this.#master(masterId);
    a.balance -= n; a.sold += n; m.balance += n; m.bought += n;
    this.#add({ kind: 'sale', from: agentId, to: masterId, qty: n }); this.#changed();
    return { ok: true, balance: a.balance, masterBalance: m.balance };
  }

  // ---- reading
  directory() { return [...this.agents].filter(([, a]) => a.active).map(([id, a]) => ({ id, name: a.name || 'Agent', username: a.username || '', since: a.since })).sort((x, y) => x.since - y.since); }
  agentView(id) {
    const a = this.agents.get(id); if (!a || !a.active) return null;
    return { balance: a.balance, bought: a.bought, packs: a.packs, sold: a.sold, since: a.since, recent: this.recent(id, 12) };
  }
  masterView(id) { const m = this.masters.get(id) || { balance: 0, bought: 0, used: 0 }; return { balance: m.balance, bought: m.bought, used: m.used, active: [...this.activations.values()].filter((x) => x.master === id).length }; }
  recent(id, n = 12) { return this.log.filter((e) => e.from === id || e.to === id).slice(-n).reverse(); }
  // For the owner: every agent, and where the slots are.
  overview() {
    let inAgents = 0, inMasters = 0, used = 0, bought = 0;
    for (const a of this.agents.values()) { inAgents += a.balance; bought += a.bought; }
    for (const m of this.masters.values()) { inMasters += m.balance; used += m.used; }
    return { enforced: this.enforced, packStars: this.packStars, packSlots: this.packSlots, bought, inAgents, inMasters, used, activeAccess: this.activations.size,
      agents: [...this.agents].map(([id, a]) => ({ id, active: a.active, name: a.name, username: a.username, balance: a.balance, bought: a.bought, packs: a.packs, sold: a.sold, since: a.since })).sort((x, y) => y.bought - x.bought),
      recent: this.log.slice(-15).reverse() };
  }

  // ---- saving (Telegram backup file)
  exportState() {
    return { agents: [...this.agents].map(([id, a]) => ({ id, ...a })), masters: [...this.masters].map(([id, m]) => ({ id, ...m })),
      activations: [...this.activations.values()], log: this.log, prices: { packStars: this.packStars, masterStars: this.masterStars, followerStars: this.followerStars } };
  }
  importState(s) {
    if (!s || typeof s !== 'object') return 0;
    const n0 = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : 0; };
    let n = 0;
    const pr = s.prices;                                  // prices the owner set on the owner page win over the starting values from the Render settings
    if (pr && typeof pr === 'object' && Object.keys(PRICE_LIMITS).every((k) => Number.isInteger(pr[k]) && pr[k] >= 1 && pr[k] <= PRICE_LIMITS[k])) Object.assign(this, { packStars: pr.packStars, masterStars: pr.masterStars, followerStars: pr.followerStars });
    for (const v of Array.isArray(s.agents) ? s.agents : []) {
      const id = Number(v && v.id); if (!Number.isInteger(id) || id <= 0) continue;
      this.agents.set(id, { active: v.active !== false, since: Number(v.since) || this.now(), name: clean(v.name, SLOT_LIMITS.name), username: /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(String(v.username || '')) ? String(v.username) : '',
        balance: n0(v.balance), bought: n0(v.bought), packs: n0(v.packs), sold: n0(v.sold) }); n++;
    }
    for (const v of Array.isArray(s.masters) ? s.masters : []) {
      const id = Number(v && v.id); if (!Number.isInteger(id)) continue;
      this.masters.set(id, { balance: n0(v.balance), bought: n0(v.bought), used: n0(v.used) }); n++;
    }
    for (const v of Array.isArray(s.activations) ? s.activations : []) {
      const f = Number(v && v.follower), m = Number(v && v.master); if (Number.isInteger(f) && Number.isInteger(m)) this.activations.set(key(f, m), { follower: f, master: m, at: Number(v.at) || this.now() });
    }
    for (const e of Array.isArray(s.log) ? s.log : []) {
      if (!e || typeof e.kind !== 'string') continue;
      this.log.push({ at: Number(e.at) || 0, kind: clean(e.kind, 12), from: Number.isInteger(e.from) ? e.from : undefined, to: Number.isInteger(e.to) ? e.to : undefined, qty: Number.isFinite(Number(e.qty)) ? Number(e.qty) : 0, by: Number.isInteger(e.by) ? e.by : undefined, note: clean(e.note, SLOT_LIMITS.note) });
    }
    if (this.log.length > SLOT_LIMITS.log) this.log.splice(0, this.log.length - SLOT_LIMITS.log);
    return n;
  }
}
