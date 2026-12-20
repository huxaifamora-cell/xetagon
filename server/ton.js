// TON helpers for wallet-to-wallet USDT payments: address parsing (with the checksum, so a mistyped address is refused) and a small reader of incoming USDT transfers
// from the TON Center v3 index. The platform never holds anyone's money and never signs anything: it only READS the chain to see that a payment arrived.
// No npm dependencies.

export const USDT_MASTER_MAINNET = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';   // the real USDT jetton on TON. Any other master is NOT USDT.
export const USDT_DECIMALS = 6;
export const MICRO = 10 ** USDT_DECIMALS;                                                   // 1 USDT = 1,000,000 base units

const crc16 = (bytes) => { let crc = 0; for (const b of bytes) { crc ^= b << 8; for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; } return crc; };

// "0:abcd..." (raw) or the 48 character friendly form (EQ... / UQ...), checksum checked. Returns { wc, hash, raw, testOnly, bounceable } or null.
export function parseAddress(text) {
  const s = String(text ?? '').trim();
  let m = /^(-?\d{1,3}):([0-9a-fA-F]{64})$/.exec(s);
  if (m) { const wc = Number(m[1]); if (wc !== 0 && wc !== -1) return null; const hash = m[2].toLowerCase(); return { wc, hash, raw: `${wc}:${hash}`, testOnly: false, bounceable: false }; }
  if (!/^[A-Za-z0-9_\-+/]{48}$/.test(s)) return null;
  const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (b.length !== 36) return null;
  const crc = crc16(b.subarray(0, 34)); if (b[34] !== crc >> 8 || b[35] !== (crc & 0xff)) return null;       // a typo changes the checksum
  const tag = b[0] & 0x7f, testOnly = !!(b[0] & 0x80);
  if (tag !== 0x11 && tag !== 0x51) return null;
  const wc = (b[1] << 24) >> 24; if (wc !== 0 && wc !== -1) return null;
  const hash = b.subarray(2, 34).toString('hex');
  return { wc, hash, raw: `${wc}:${hash}`, testOnly, bounceable: tag === 0x11 };
}
// The friendly form people see and paste (UQ... = a wallet that does not bounce).
export function friendlyOf(raw, { bounceable = false, testnet = false } = {}) {
  const a = parseAddress(raw); if (!a) return '';
  const b = Buffer.alloc(36); b[0] = (bounceable ? 0x11 : 0x51) | (testnet ? 0x80 : 0); b[1] = a.wc & 0xff; Buffer.from(a.hash, 'hex').copy(b, 2);
  const crc = crc16(b.subarray(0, 34)); b[34] = crc >> 8; b[35] = crc & 0xff;
  return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
}
export const sameAddress = (a, b) => { const x = parseAddress(a), y = parseAddress(b); return !!(x && y && x.raw === y.raw); };

// "5.000123" or 5.000123 -> 5000123 base units (whole numbers only inside the system)
export const toUnits = (usd) => Math.round(Number(usd) * MICRO);
export const fromUnits = (units) => { const n = Math.round(Number(units)), w = Math.floor(n / MICRO), f = String(n % MICRO).padStart(USDT_DECIMALS, '0').replace(/0+$/, ''); return f ? `${w}.${f}` : String(w); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Reads incoming USDT transfers to one owner address from TON Center v3 (GET /api/v3/jetton/transfers).
// Only the real USDT master is asked for, aborted transactions are dropped, and every address is compared in raw form.
export class TonClient {
  constructor({ network = 'mainnet', apiKey = '', master = USDT_MASTER_MAINNET, baseUrl = '', fetchImpl = (...a) => fetch(...a), log = console, timeoutMs = 10000 } = {}) {
    Object.assign(this, { network, apiKey, fetchImpl, log, timeoutMs });
    this.master = parseAddress(master);
    this.base = (baseUrl || (network === 'testnet' ? 'https://testnet.toncenter.com' : 'https://toncenter.com')).replace(/\/+$/, '');
    this.last = 0;
  }
  get ready() { return !!this.master; }
  // Without an API key TON Center allows about 1 request a second.
  async #pace() { if (this.apiKey) return; const wait = 1100 - (Date.now() - this.last); if (wait > 0) await sleep(wait); this.last = Date.now(); }
  // -> [{ hash, lt, at (seconds), amount (base units), from, to }] newest first
  async incoming(owner, sinceSec = 0, { pages = 4 } = {}) {
    const o = parseAddress(owner); if (!o || !this.master) return [];
    const out = [];
    for (let page = 0; page < pages; page++) {
      await this.#pace();
      const q = new URLSearchParams({ owner_address: o.raw, direction: 'in', jetton_master: this.master.raw, start_utime: String(Math.max(0, Math.floor(sinceSec))), limit: '100', offset: String(page * 100), sort: 'desc' });
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), this.timeoutMs);
      let r;
      try { r = await this.fetchImpl(`${this.base}/api/v3/jetton/transfers?${q}`, { headers: { Accept: 'application/json', ...(this.apiKey ? { 'X-API-Key': this.apiKey } : {}) }, signal: ctl.signal }); }
      finally { clearTimeout(t); }
      if (!r.ok) throw new Error(`TON index answered ${r.status}`);
      const body = await r.json(), list = Array.isArray(body && body.jetton_transfers) ? body.jetton_transfers : [];
      for (const x of list) {
        if (!x || x.transaction_aborted) continue;
        const to = parseAddress(x.destination), from = parseAddress(x.source), jm = parseAddress(x.jetton_master), amount = Number(x.amount);
        if (!to || to.raw !== o.raw || !jm || jm.raw !== this.master.raw) continue;              // only this owner, only the real USDT
        if (!Number.isSafeInteger(amount) || amount <= 0 || typeof x.transaction_hash !== 'string') continue;
        out.push({ hash: x.transaction_hash, lt: String(x.transaction_lt || ''), at: Number(x.transaction_now) || 0, amount, from: from ? from.raw : '', to: to.raw });
      }
      if (list.length < 100) break;
    }
    return out;
  }
}
