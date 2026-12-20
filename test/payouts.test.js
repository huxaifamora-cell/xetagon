import test from 'node:test';
import assert from 'node:assert/strict';
import { Payouts, parseTonAddress, friendlyOf, PAYOUT_LIMITS } from '../server/payouts.js';
import { TonPrice } from '../server/tonchain.js';

const quiet = { info() {}, warn() {}, error() {} };
const DAY = 86400000, HASH = (n) => String(n).padStart(2, '0').repeat(32);
const lot = (id, seller, stars, paidAt, kind = 'slots') => ({ id, kind, seller, stars, paidAt, status: 'paid' });
const nanoOf = (stars, rate, starUsd = 0.013) => BigInt(Math.floor((stars * starUsd / rate) * 1e9));

// A pretend payout wallet: it applies a batch once per sequence number, like the real one.
class FakeChain {
  constructor() { this.bal = 100_000_000_000n; this.seq = 0; this.sent = []; this.throws = false; this.appliesWhenItThrows = false; }
  address() { return 'UQpayoutwallet'; }
  rawAddress() { return '0:' + 'ab'.repeat(32); }
  async balance() { return this.bal; }
  async seqno() { return this.seq; }
  async send(seqno, tr) {
    this.sent.push({ seqno, tr });
    const apply = () => { if (seqno === this.seq) { this.seq++; for (const t of tr) this.bal -= BigInt(t.nano) + 10_000_000n; } };
    if (this.throws) { if (this.appliesWhenItThrows) apply(); throw new Error('network down'); }
    apply();
  }
}

function world(opts = {}) {
  const clock = { t: 1_800_000_000_000 }, chain = new FakeChain(), dms = [], alerts = [], state = { rate: 2, saveOk: true };
  const price = { tonUsd: async () => { if (state.rate instanceof Error) throw state.rate; return state.rate; } };
  const p = new Payouts({ now: () => clock.t, chain, price, delayDays: 7, minStars: 500, starUsd: 0.013, dailyMaxStars: 500000, confirmMs: 0, pollMs: 0, log: quiet,
    persist: async () => state.saveOk, notify: (id, t) => dms.push([id, t]), notifyAdmins: (t) => alerts.push(t), ...opts });
  return { p, chain, clock, dms, alerts, state, tick: (ms) => { clock.t += ms; }, wallet: (user, n = user) => { const r = p.setWallet(user, friendlyOf(HASH(n))); assert.equal(r.ok, true); } };
}

test('earnings: 100% of a paid slots or access order goes to the seller, once; a pack earns nobody anything', () => {
  const { p, clock } = world();
  assert.equal(p.credit(lot('a1', 10, 625, clock.t)), true);
  assert.equal(p.credit(lot('a1', 10, 625, clock.t)), false);                                  // the same order is never credited twice
  assert.equal(p.credit(lot('b1', 1, 250, clock.t, 'access')), true);
  assert.equal(p.credit({ id: 'p1', kind: 'pack', seller: 0, stars: 50000, paidAt: clock.t }), false);
  assert.equal(p.credit({ id: 'x', kind: 'slots', seller: 0, stars: 5 }), false);
  assert.deepEqual([p.meView(10).waiting, p.meView(10).ready, p.meView(1).waiting], [625, 0, 250]);
  assert.equal(p.backfill([lot('a1', 10, 625, clock.t), lot('c1', 11, 100, clock.t)]), 1);   // backfill skips what is already credited
});

test('addresses: checked without a library; typos, wrong workchain and test network addresses are refused', () => {
  const f = friendlyOf(HASH(7)), r = parseTonAddress(f);
  assert.deepEqual([r.ok, r.raw, r.testnet], [true, '0:' + HASH(7), false]);
  assert.equal(parseTonAddress('0:' + HASH(7)).ok, true);
  assert.equal(parseTonAddress(friendlyOf(HASH(7), { bounceable: true })).raw, '0:' + HASH(7));      // EQ or UQ, the same wallet
  const typo = f.slice(0, 10) + (f[10] === 'A' ? 'B' : 'A') + f.slice(11);
  assert.match(parseTonAddress(typo).reason, /typo/);
  assert.equal(parseTonAddress('-1:' + HASH(7)).ok, false);
  assert.equal(parseTonAddress('hello').ok, false); assert.equal(parseTonAddress('').ok, false); assert.equal(parseTonAddress(undefined).ok, false);
  assert.equal(parseTonAddress(friendlyOf(HASH(7), { testnet: true })).testnet, true);
});

test('wallets: a new address waits 24 hours, the old one is used meanwhile, the payout wallet itself is refused, the person is told', () => {
  const { p, tick, dms } = world();
  assert.match(p.setWallet(1, friendlyOf(HASH(7), { testnet: true })).reason, /test network/);
  assert.match(p.setWallet(1, '0:' + 'ab'.repeat(32)).reason, /payout wallet itself/);
  assert.equal(p.setWallet(1, 'nonsense').ok, false);
  p.setWallet(1, friendlyOf(HASH(7)));
  assert.equal(p.activeWallet(1), null); assert.equal(p.meView(1).next.friendly, friendlyOf(HASH(7)));
  assert.ok(dms.some(([id, t]) => id === 1 && /payout wallet was set/.test(t)));
  tick(PAYOUT_LIMITS.walletCooldownMs + 1);
  assert.equal(p.activeWallet(1).raw, '0:' + HASH(7)); assert.equal(p.meView(1).next, null);
  p.setWallet(1, friendlyOf(HASH(8)));                                                         // a change: the old one still pays for 24 hours
  assert.equal(p.activeWallet(1).raw, '0:' + HASH(7));
  assert.equal(p.setWallet(1, friendlyOf(HASH(7))).same, true);                                // setting the active one again cancels the pending change
  assert.equal(p.meView(1).next, null);
  assert.equal(p.clearWallet(1).ok, true); assert.equal(p.clearWallet(1).ok, false); assert.equal(p.activeWallet(1), null);
});

test('a seller with no wallet is told once, in words, how to be paid', () => {
  const { p, clock, dms, tick } = world();
  p.credit(lot('a1', 10, 100, clock.t)); p.credit(lot('a2', 10, 100, clock.t));
  assert.equal(dms.filter(([id, t]) => id === 10 && /Add your TON wallet/.test(t)).length, 1);
  tick(8 * DAY); p.credit(lot('a3', 10, 100, clock.t));
  assert.equal(dms.filter(([id, t]) => id === 10 && /Add your TON wallet/.test(t)).length, 2);   // not nagged again within a week, but after one
});

test('a payout: matured, wallet active, enough Stars: one batch in TON at $0.013 a Star, then nothing more to pay', async () => {
  const { p, chain, clock, tick, wallet, dms } = world();
  wallet(10); p.credit(lot('a1', 10, 1000, clock.t));
  tick(PAYOUT_LIMITS.walletCooldownMs + 1);
  assert.equal((await p.run()).note, 'Nothing to pay right now.');                              // not mature yet
  tick(7 * DAY);
  const r = await p.run();
  assert.deepEqual([r.ok, r.paid, chain.sent.length], [true, 1, 1]);
  const { seqno, tr } = chain.sent[0];
  assert.equal(seqno, 0); assert.equal(tr.length, 1);
  assert.equal(tr[0].address, '0:' + HASH(10)); assert.equal(BigInt(tr[0].nano), nanoOf(1000, 2)); assert.match(tr[0].comment, /^XETAGON payout [0-9a-f]{10}$/);
  assert.ok(Math.abs(Number(tr[0].nano) / 1e9 - 6.5) < 1e-6);                                  // 1,000 Stars = $13 = 6.5 TON at $2
  const v = p.meView(10); assert.deepEqual([v.ready, v.waiting, v.paidStars, v.paidCount, v.recent[0].status], [0, 0, 1000, 1, 'sent']);
  assert.ok(dms.some(([id, t]) => id === 10 && /Payout sent: 1,000 Stars/.test(t)));
  assert.equal((await p.run()).note, 'Nothing to pay right now.'); assert.equal(chain.sent.length, 1);   // never paid twice
  const adm = p.adminView(); assert.deepEqual([adm.earnedStars, adm.paidStars, adm.owedStars, adm.starUsd], [1000, 1000, 0, 0.013]);
  p.credit(lot('a9', 11, 400, clock.t)); assert.deepEqual([p.adminView().earnedStars, p.adminView().owedStars], [1400, 400]);
  const q = new Payouts({ now: () => clock.t, log: quiet }); q.importState(JSON.parse(JSON.stringify(p.exportState())));
  assert.deepEqual([q.adminView().earnedStars, q.adminView().paidStars, q.adminView().owedStars], [1400, 1000, 400]);
  const legacy = JSON.parse(JSON.stringify(p.exportState())); delete legacy.earned;                       // a backup from before the total existed is rebuilt from what it holds
  const l2 = new Payouts({ now: () => clock.t, log: quiet }); l2.importState(legacy); assert.equal(l2.adminView().earnedStars, 1400);
});

test('the minimum: small earnings wait and add up; everyone due goes in one transaction', async () => {
  const { p, chain, clock, tick, wallet } = world();
  wallet(10); wallet(11); wallet(12);
  p.credit(lot('a1', 10, 300, clock.t)); p.credit(lot('a2', 11, 600, clock.t)); p.credit(lot('a3', 12, 5000, clock.t));
  tick(8 * DAY);
  await p.run();                                                                               // 10 has 300 (below 500): waits
  assert.equal(chain.sent.length, 1); assert.deepEqual(chain.sent[0].tr.map((t) => t.address).sort(), ['0:' + HASH(11), '0:' + HASH(12)]);
  assert.equal(p.meView(10).ready, 300);
  p.credit(lot('a4', 10, 300, clock.t)); tick(8 * DAY); await p.run();                        // 300 + 300 = 600: now paid
  assert.equal(chain.sent.length, 2); assert.equal(p.meView(10).paidStars, 600);
});

test('more sellers than one transaction can carry: several batches in the same run, each seller paid once (a v4r2 wallet carries 4)', async () => {
  const { p, chain, clock, tick, wallet } = world();
  chain.maxMessages = 2;
  for (const u of [10, 11, 12, 13, 14]) { wallet(u); p.credit(lot('o' + u, u, 1000, clock.t + u)); }
  tick(8 * DAY);
  const r = await p.run();
  assert.deepEqual([r.paid, chain.sent.map((x) => x.tr.length), chain.sent.map((x) => x.seqno)], [5, [2, 2, 1], [0, 1, 2]]);
  const to = chain.sent.flatMap((x) => x.tr.map((t) => t.address)); assert.equal(new Set(to).size, 5);
  assert.equal(p.batches.length, 3); assert.ok(p.batches.every((b) => b.status === 'sent'));
  assert.equal((await p.run()).note, 'Nothing to pay right now.');
});

test('the daily limit: the rest is paid in the next 24 hours by itself', async () => {
  const { p, chain, clock, tick, wallet, alerts } = world({ dailyMaxStars: 1500 });
  wallet(10); wallet(11); p.credit(lot('a1', 10, 1000, clock.t)); p.credit(lot('a2', 11, 1000, clock.t + 1000));
  tick(8 * DAY);
  await p.run();
  assert.equal(chain.sent[0].tr.length, 1); assert.equal(chain.sent[0].tr[0].address, '0:' + HASH(10));   // oldest first
  assert.ok(alerts.some((a) => /daily payout limit/.test(a)));
  assert.equal((await p.run()).note, 'Daily limit reached; the rest follows.');
  tick(DAY + 1); await p.run();
  assert.equal(chain.sent.length, 2); assert.equal(chain.sent[1].tr[0].address, '0:' + HASH(11));
});

test('not enough TON in the payout wallet: the owner is told once, nothing is sent, and it pays by itself after the top-up', async () => {
  const { p, chain, clock, tick, wallet, alerts } = world();
  chain.bal = 1_000_000_000n;                                                                  // 1 TON
  wallet(10); p.credit(lot('a1', 10, 5000, clock.t)); tick(8 * DAY);                           // 5,000 Stars = 32.5 TON
  assert.equal((await p.run()).note, 'Waiting for the payout wallet to be topped up.');
  await p.run(); await p.run();
  assert.equal(chain.sent.length, 0); assert.equal(alerts.filter((a) => /needs about/.test(a)).length, 1);    // one message, not one per hour
  assert.ok(alerts[0].includes('UQpayoutwallet'));
  chain.bal = 50_000_000_000n; await p.run();
  assert.equal(chain.sent.length, 1); assert.equal(p.meView(10).paidStars, 5000);
});

test('the price cannot be read safely: nothing is paid, the owner is told, payouts resume by themselves', async () => {
  const { p, chain, clock, tick, wallet, alerts, state } = world();
  wallet(10); p.credit(lot('a1', 10, 1000, clock.t)); tick(8 * DAY);
  state.rate = new Error('the price sources disagree');
  assert.equal((await p.run()).ok, false); assert.equal(chain.sent.length, 0); assert.ok(alerts.some((a) => /price/.test(a)));
  state.rate = 4; await p.run();
  assert.equal(chain.sent.length, 1); assert.equal(BigInt(chain.sent[0].tr[0].nano), nanoOf(1000, 4));   // paid at the price of that moment
});

test('if the state cannot be saved first, nothing is sent and nothing is lost', async () => {
  const { p, chain, clock, tick, wallet, state, alerts } = world();
  wallet(10); p.credit(lot('a1', 10, 1000, clock.t)); tick(8 * DAY);
  state.saveOk = false;
  assert.equal((await p.run()).ok, false); assert.equal(chain.sent.length, 0);
  assert.equal(p.batches.length, 0); assert.equal(p.meView(10).ready, 1000); assert.ok(alerts.some((a) => /could not be written/.test(a)));
  state.saveOk = true; await p.run();
  assert.equal(chain.sent.length, 1);
});

test('crash safety: a batch that was sent but not confirmed is recognised from the wallet and never sent twice', async () => {
  const { p, chain, clock, tick, wallet } = world();
  wallet(10); p.credit(lot('a1', 10, 1000, clock.t)); tick(8 * DAY);
  chain.throws = true; chain.appliesWhenItThrows = true;                                       // the wallet took it, but the answer never came back
  assert.equal((await p.run()).ok, false);
  assert.equal(p.batches[0].status, 'sending'); assert.equal(chain.sent.length, 1); assert.equal(chain.seq, 1);
  chain.throws = false; tick(3 * 60 * 1000);
  await p.run();
  assert.equal(p.batches[0].status, 'sent'); assert.equal(chain.sent.length, 1);               // not sent again
  assert.equal(p.meView(10).paidStars, 1000);
});

test('crash safety: a batch the wallet never took is sent again as the very same batch, and paid once', async () => {
  const { p, chain, clock, tick, wallet } = world();
  wallet(10); p.credit(lot('a1', 10, 1000, clock.t)); tick(8 * DAY);
  chain.throws = true;                                                                         // the network was down: nothing happened
  await p.run();
  assert.equal(p.batches[0].status, 'sending'); assert.equal(chain.seq, 0);
  assert.equal((await p.run()).note, 'Waiting for the last batch to land.');                   // too early to try again
  chain.throws = false; tick(3 * 60 * 1000); await p.run();
  assert.equal(p.batches[0].status, 'sent'); assert.equal(chain.sent.length, 2);
  assert.deepEqual(chain.sent[0], chain.sent[1]);                                              // the same seqno and the same transfers
  assert.equal(chain.seq, 1); assert.equal(p.meView(10).paidStars, 1000); assert.equal(p.batches.length, 1);
  assert.equal((await p.run()).note, 'Nothing to pay right now.');
});

test('saved state: wallets, earnings, a batch still being sent and totals survive a restart', async () => {
  const a = world(); a.wallet(10); a.p.credit(lot('a1', 10, 1000, a.clock.t)); a.p.credit(lot('a2', 11, 200, a.clock.t)); a.p.setWallet(11, friendlyOf(HASH(11)));
  a.tick(8 * DAY); a.chain.throws = true; await a.p.run();                                    // 10 is in a batch that is still "sending"; 11 has less than the minimum and waits
  const saved = JSON.parse(JSON.stringify(a.p.exportState()));
  const b = world(); b.chain.seq = 0; b.clock.t = a.clock.t;
  assert.ok(b.p.importState(saved) > 0);
  assert.equal(b.p.batches[0].status, 'sending'); assert.equal(b.p.meView(11).ready, 200); assert.equal(b.p.activeWallet(11).raw, '0:' + HASH(11));
  assert.equal(b.p.importState({ lots: [{ id: 'bad', user: 'x' }], wallets: [{ user: 1, cur: { raw: 'nonsense' } }], batches: [{ id: 'z', status: 'weird', items: [] }] }), 0);
  assert.equal(b.p.importState(null), 0);
  b.tick(3 * 60 * 1000); await b.p.run();                                                      // the new process sends the same batch again and it is paid once
  assert.equal(b.p.batches[0].status, 'sent'); assert.equal(b.p.meView(10).paidStars, 1000);
});

test('without a payout wallet (sending off) earnings are still recorded and the views say so', async () => {
  const p = new Payouts({ now: () => 1_800_000_000_000, log: quiet });
  assert.equal(p.enabled, false); assert.equal((await p.run()).note, 'Payouts are not switched on.');
  p.credit(lot('a1', 10, 250, 1_800_000_000_000)); const v = p.meView(10);
  assert.deepEqual([v.enabled, v.waiting, v.readyNano], [false, 250, '']);
  assert.equal(p.adminView().enabled, false);
});

test('safe to withdraw: the bot\'s Stars minus what sellers are owed (less what the payout wallet already covers) minus refunds still to be made', async () => {
  const { p, chain, clock, wallet } = world();                                                 // $2 a TON, $0.013 a Star
  wallet(10); p.credit(lot('a1', 10, 4000, clock.t)); p.credit(lot('a2', 11, 1000, clock.t));   // 5,000 Stars owed
  assert.deepEqual(await p.withdrawView(null), { known: false });                              // the balance could not be read: no number is made up
  chain.bal = 0n; await p.run();
  let w = await p.withdrawView(60000, 100);                                                    // empty payout wallet: all 5,000 must still be converted and sent there
  assert.deepEqual([w.known, w.owedStars, w.walletStars, w.topUpStars, w.keepStars, w.safeStars], [true, 5000, 0, 5000, 5100, 54900]);
  assert.ok(Math.abs(Number(w.topUpNano) / 1e9 - 32.5) < 1e-6);                               // 5,000 Stars = $65 = 32.5 TON
  chain.bal = 20_000_000_000n; await p.run();                                                  // 20 TON in the wallet (minus the 0.05 kept for fees) is worth about 3,069 Stars
  w = await p.withdrawView(60000, 100);
  assert.deepEqual([w.walletStars, w.topUpStars, w.keepStars, w.safeStars], [3069, 1931, 2031, 57969]);
  chain.bal = 1_000_000_000_000n; await p.run();                                               // the wallet covers everyone: only refunds must stay
  w = await p.withdrawView(60000, 100); assert.deepEqual([w.topUpStars, w.keepStars, w.safeStars], [0, 100, 59900]);
  w = await p.withdrawView(50, 100); assert.equal(w.safeStars, 0);                             // never negative
  const off = new Payouts({ now: () => clock.t, log: quiet }); off.credit(lot('z', 10, 700, clock.t));   // sending not set up: the wallet counts for nothing
  w = await off.withdrawView(2000); assert.deepEqual([w.walletStars, w.topUpStars, w.safeStars], [0, 700, 1300]);
});

test('price: two sources must agree, one is enough if the other is down, a wild jump or no answer pays nothing', async () => {
  const ans = (v) => ({ ok: true, json: async () => v });
  const src = [{ name: 'a', url: 'A', pick: (j) => j.p }, { name: 'b', url: 'B', pick: (j) => j.p }];
  const mk = (map, clock = { t: 0 }) => new TonPrice({ sources: src, now: () => clock.t, cacheMs: 0, fetchFn: async (u) => { const r = map[u]; if (r instanceof Error) throw r; return r; } });
  assert.equal(await mk({ A: ans({ p: 2 }), B: ans({ p: 2.04 }) }).tonUsd(), 2.02);
  await assert.rejects(mk({ A: ans({ p: 2 }), B: ans({ p: 2.5 }) }).tonUsd(), /disagree/);
  assert.equal(await mk({ A: new Error('down'), B: ans({ p: 3 }) }).tonUsd(), 3);
  await assert.rejects(mk({ A: new Error('down'), B: { ok: false, status: 500 } }).tonUsd(), /no price source/);
  await assert.rejects(mk({ A: ans({ p: 'x' }), B: ans({ p: -1 }) }).tonUsd(), /no price source/);
  assert.equal(await new TonPrice({ fixed: 1.5 }).tonUsd(), 1.5);
  const clock = { t: 0 }, map = { A: ans({ p: 2 }), B: ans({ p: 2 }) }, pr = mk(map, clock);
  await pr.tonUsd(); map.A = ans({ p: 4 }); map.B = ans({ p: 4 }); clock.t = 60000;
  await assert.rejects(pr.tonUsd(), /moved more than 30%/);
  clock.t = 2 * 3600 * 1000; assert.equal(await pr.tonUsd(), 4);                               // an hour later the new price is accepted
});

test('the TON libraries: the address is the same wallet the library derives, and addresses agree with them', async (t) => {
  let T, K, C; try { [T, K, C] = await Promise.all([import('@ton/ton'), import('@ton/core'), import('@ton/crypto')]); } catch { return t.skip('run npm install to test with the TON libraries'); }
  const { createChain } = await import('../server/tonchain.js');
  const words = await C.mnemonicNew(24), kp = await C.mnemonicToPrivateKey(words);
  for (const [version, W] of [['v5r1', T.WalletContractV5R1], ['v4r2', T.WalletContractV4]]) {
    const chain = await createChain({ mnemonic: words.join(' '), version });
    const w = W.create({ workchain: 0, publicKey: kp.publicKey });
    assert.equal(chain.address(), w.address.toString({ urlSafe: true, bounceable: false })); assert.equal(chain.rawAddress(), w.address.toRawString());
    const mine = parseTonAddress(chain.address()); assert.equal(mine.raw, chain.rawAddress());       // our checker reads the library's address the same way
    assert.equal(parseTonAddress(w.address.toString({ bounceable: true })).raw, chain.rawAddress());
    assert.equal(friendlyOf(mine.hash), chain.address());                                          // and writes it the same way
  }
  await assert.rejects(createChain({ mnemonic: 'not twenty four words' }), /24 words/);
  assert.equal(K.Address.parse(friendlyOf(HASH(5))).toRawString(), '0:' + HASH(5));
});
