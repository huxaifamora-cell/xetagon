// The two outside things the payouts need: the payout wallet on the TON network, and the TON price.
// The TON libraries (@ton/ton, @ton/core, @ton/crypto) are loaded only when payouts are switched on, so the rest of the app runs without them.

// ---- the payout wallet
// mnemonic: the 24 words of a wallet made for payouts only (npm run payout-wallet makes one). version: v5r1 (default) or v4r2.
export async function createChain({ mnemonic, version = 'v5r1', endpoint, apiKey = '', network = 'mainnet' } = {}) {
  let T, K, C;
  try { [T, K, C] = await Promise.all([import('@ton/ton'), import('@ton/core'), import('@ton/crypto')]); }
  catch { throw new Error('The TON libraries are not installed. Run npm install.'); }
  const words = String(mnemonic || '').trim().split(/\s+/).filter(Boolean);
  if (words.length !== 24 || !(await C.mnemonicValidate(words))) throw new Error('PAYOUT_MNEMONIC must be the 24 words of a TON wallet.');
  const kp = await C.mnemonicToPrivateKey(words);
  const testnet = network === 'testnet';
  const wallet = version === 'v4r2' ? T.WalletContractV4.create({ workchain: 0, publicKey: kp.publicKey })
    : T.WalletContractV5R1.create({ workchain: 0, publicKey: kp.publicKey, ...(testnet ? { walletId: { networkGlobalId: -3 } } : {}) });
  const client = new T.TonClient({ endpoint: endpoint || (testnet ? 'https://testnet.toncenter.com/api/v2/jsonRPC' : 'https://toncenter.com/api/v2/jsonRPC'), ...(apiKey ? { apiKey } : {}) });
  const contract = client.open(wallet);
  return {
    version,
    maxMessages: version === 'v4r2' ? 4 : 100,          // how many payouts one transaction can carry (a v4r2 wallet: 4, v5r1: 255, 100 is used)
    address: () => wallet.address.toString({ urlSafe: true, bounceable: false, testOnly: testnet }),
    rawAddress: () => wallet.address.toRawString(),
    balance: async () => BigInt(await client.getBalance(wallet.address)),
    seqno: async () => Number(await contract.getSeqno()),
    // One signed message with many transfers. The same seqno can only ever be applied once by the wallet, so sending the same batch twice is harmless.
    send: async (seqno, transfers) => contract.sendTransfer({
      seqno, secretKey: kp.secretKey, sendMode: K.SendMode.PAY_GAS_SEPARATELY | K.SendMode.IGNORE_ERRORS,
      messages: transfers.map((t) => K.internal({ to: K.Address.parse(t.address), value: BigInt(t.nano), bounce: false, body: t.comment ? K.comment(t.comment) : undefined })),
    }),
  };
}

// ---- the TON price in US dollars
// Two public sources are read; if both answer they must agree within 5%, and the price may not jump more than 30% within an hour. A fixed price can be set instead (TON_USD_PRICE).
export const PRICE_SOURCES = [
  { name: 'coingecko', url: 'https://api.coingecko.com/api/v3/simple/price?ids=the-open-network&vs_currencies=usd', pick: (j) => j && j['the-open-network'] && j['the-open-network'].usd },
  { name: 'binance', url: 'https://api.binance.com/api/v3/ticker/price?symbol=TONUSDT', pick: (j) => j && j.price },
];
export class TonPrice {
  constructor({ fixed = 0, sources = PRICE_SOURCES, fetchFn = (...a) => fetch(...a), now = () => Date.now(), maxGap = 0.05, maxJump = 0.3, cacheMs = 5 * 60 * 1000 } = {}) {
    Object.assign(this, { fixed: Number(fixed) > 0 ? Number(fixed) : 0, sources, fetchFn, now, maxGap, maxJump, cacheMs }); this.cache = null; this.last = null;
  }
  async #read(s) {
    const r = await this.fetchFn(s.url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`${s.name} answered ${r.status}`);
    const v = Number(s.pick(await r.json()));
    if (!Number.isFinite(v) || v < 0.05 || v > 500) throw new Error(`${s.name} gave an unusable price`);
    return v;
  }
  async tonUsd() {
    if (this.fixed) return this.fixed;
    const t = this.now(); if (this.cache && t - this.cache.at < this.cacheMs) return this.cache.v;
    const got = (await Promise.allSettled(this.sources.map((s) => this.#read(s)))).filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (!got.length) throw new Error('no price source answered');
    if (got.length > 1 && (Math.max(...got) - Math.min(...got)) / Math.min(...got) > this.maxGap) throw new Error('the price sources disagree');
    const v = got.reduce((a, b) => a + b, 0) / got.length;
    if (this.last && t - this.last.at < 3600000 && Math.abs(v - this.last.v) / this.last.v > this.maxJump) throw new Error('the price moved more than 30% in an hour');
    this.cache = { v, at: t }; this.last = { v, at: t }; return v;
  }
}
