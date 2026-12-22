// Admins: people the owner trusts with part of the owner's work (Copy, Settings, Admin).
//
// The owner is whoever is in ADMIN_IDS in Render. The owner can do everything and is the only one who can add or remove admins or change what they may do.
// Every other admin is saved here with a list of privileges, and may do only what is switched on for them. The list is saved in the Telegram backup like the rest.
const fail = (reason) => ({ ok: false, reason });

// key, label, hint, sensitive (money or live trading effect: the owner is asked to confirm before switching it on)
export const PRIVILEGES = [
  { key: 'engine', label: 'Copy engine status', hint: 'See how the copy engine is doing: masters, followers, lag and problems. View only.' },
  { key: 'agents', label: 'Authorized Agents', hint: 'Approve and remove Authorized Agents.' },
  { key: 'gift', label: 'Gift slots', hint: 'Give agents and masters slots for free.' },
  { key: 'credit', label: 'Add and correct slots by hand', hint: 'Add packs or exact slots and fix balances. Only works while payments are off.', sensitive: true },
  { key: 'prices', label: 'Slot prices', hint: 'Change what an agent, a master and a follower pay for slots.', sensitive: true },
  { key: 'payments', label: 'Payments', hint: 'See Stars payments and the refunds that need attention. View only.' },
  { key: 'payouts', label: 'Payouts and earnings', hint: 'See what is owed to agents and masters, the payout wallet and your platform earnings. View only.', sensitive: true },
  { key: 'settings', label: 'Owner settings', hint: 'Change the switches and rules on the owner settings page, including the emergency switches.', sensitive: true },
];
export const PRIVILEGE_KEYS = PRIVILEGES.map((p) => p.key);
export const MAX_ADMINS = 20;

export class AdminRoster {
  constructor({ isOwner = () => false, now = () => Date.now() } = {}) {
    this.isOwner = isOwner; this.now = now;
    this.admins = new Map();        // id -> { id, perms: [keys], by, at, changedAt }
    this.history = [];              // newest last: { at, by, id, kind: 'add' | 'change' | 'remove', perms }
    this.onChange = null;
  }
  #changed() { try { this.onChange && this.onChange(); } catch { /* saving must never break a request */ } }
  #log(e) { this.history.push({ at: this.now(), ...e }); if (this.history.length > 100) this.history.splice(0, this.history.length - 100); }
  #clean(perms) { return [...new Set((Array.isArray(perms) ? perms : []).map(String))].filter((k) => PRIVILEGE_KEYS.includes(k)); }

  // What a person may do: the owner everything, an admin only what is on for them, anyone else nothing.
  permsOf(id) { if (this.isOwner(id)) return [...PRIVILEGE_KEYS]; const a = this.admins.get(id); return a ? [...a.perms] : []; }
  has(id, key) { if (this.isOwner(id)) return true; const a = this.admins.get(id); return !!a && a.perms.includes(key); }
  isStaff(id) { return this.isOwner(id) || (this.admins.has(id) && this.admins.get(id).perms.length > 0); }

  // Add an admin, or change what an existing one may do (the same call: the list you send is the new list).
  set(id, perms, by) {
    if (!Number.isInteger(id) || id <= 0) return fail('Enter the Telegram id of the person (a number).');
    if (this.isOwner(id)) return fail('That is the owner. The owner can already do everything.');
    const list = this.#clean(perms);
    if (!list.length) return fail('Switch on at least one privilege, or remove the admin instead.');
    const had = this.admins.get(id);
    if (!had && this.admins.size >= MAX_ADMINS) return fail(`You can have up to ${MAX_ADMINS} admins.`);
    this.admins.set(id, { id, perms: list, by: had ? had.by : by, at: had ? had.at : this.now(), changedAt: this.now() });
    this.#log({ by, id, kind: had ? 'change' : 'add', perms: list }); this.#changed();
    return { ok: true, added: !had, perms: list };
  }
  remove(id, by) {
    if (!this.admins.has(id)) return fail('That person is not an admin.');
    this.admins.delete(id); this.#log({ by, id, kind: 'remove', perms: [] }); this.#changed();
    return { ok: true };
  }
  list() { return [...this.admins.values()].map((a) => ({ id: a.id, perms: [...a.perms], by: a.by, at: a.at, changedAt: a.changedAt })).sort((x, y) => x.at - y.at); }

  exportState() { return { admins: this.list(), history: this.history }; }
  importState(s) {
    this.admins.clear(); this.history = [];
    if (!s || typeof s !== 'object') return 0;
    for (const a of Array.isArray(s.admins) ? s.admins : []) {
      const id = Number(a && a.id), perms = this.#clean(a && a.perms);
      if (Number.isInteger(id) && id > 0 && perms.length) this.admins.set(id, { id, perms, by: Number(a.by) || 0, at: Number(a.at) || 0, changedAt: Number(a.changedAt) || Number(a.at) || 0 });
    }
    for (const h of Array.isArray(s.history) ? s.history : []) {
      if (h && Number.isInteger(Number(h.id)) && ['add', 'change', 'remove'].includes(h.kind)) this.history.push({ at: Number(h.at) || 0, by: Number(h.by) || 0, id: Number(h.id), kind: h.kind, perms: this.#clean(h.perms) });
    }
    this.history = this.history.slice(-100);
    return this.admins.size;
  }
}
