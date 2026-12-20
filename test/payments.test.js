import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { SlotLedger } from '../server/slots.js';
import { CopySocial } from '../server/copysocial.js';
import { Payments, PAY_LIMITS } from '../server/payments.js';
import { TonClient, parseAddress, friendlyOf, sameAddress, toUnits, fromUnits, USDT_MASTER_MAINNET } from '../server/ton.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const quiet = { info() {}, warn() {}, error() {} };
const addr = (hex) => friendlyOf('0:' + hex.repeat(32));
const PLATFORM = addr('11'), AGENT = addr('22'), MASTER = addr('33');

// users: 9 owner (exempt), 10 agent, 1 master, 2 and 3 followers
function world({ agentSlots = 100, masterSlots = 0 } = {}) {
  let t = 1_700_000_000_000; const clock = { now: () => t, tick: (ms) => { t += ms; } };
  const s = new CopySocial();
  const slots = new SlotLedger({ enforced: true, exempt: (id) => id === 9, isMaster: (id) => !!(s.profiles.get(id) && s.profiles.get(id).master) });
  slots.autoPay = true; s.slots = slots;
  for (const [id, n] of [[1, 'Mia'], [2, 'Bob'], [3, 'Cara'], [9, 'Owner'], [10, 'Agent']]) s.touch(id, n);
  s.activate(1, 'master', { headline: 'gold' }); for (const id of [2, 3]) s.activate(id, 'follower');
  slots.approveAgent(10, 9, { name: 'Agent' }); if (agentSlots) slots.creditPack(10, { slots: agentSlots });
  if (masterSlots) { slots.creditPack(10, { slots: masterSlots }); slots.sell(10, 1, masterSlots); }
  const chain = [];                                           // the fake chain: transfers that "arrived"
  const client = { ready: true, master: parseAddress(USDT_MASTER_MAINNET), calls: 0,
    async incoming(owner, since) { client.calls++; if (client.down) throw new Error('index down'); return chain.filter((x) => x.to === parseAddress(owner).raw && x.at >= since).map((x) => ({ ...x })); } };
  const sent = [];
  const pay = new Payments({ now: clock.now, client, slots, social: s, platformAddress: PLATFORM, packUsd: 1000, masterPrice: 2.5, followerFee: 5, notify: (id, text) => sent.push([id, text]), log: quiet, random: () => 0 });
  const arrive = (to, units, extra = {}) => { const x = { hash: 'tx' + chain.length + 'x'.repeat(10), lt: '1', at: Math.floor(clock.now() / 1000), amount: units, from: parseAddress(addr('99')).raw, to: parseAddress(to).raw, ...extra }; chain.push(x); return x; };
  return { s, slots, pay, clock, chain, client, sent, arrive };
}

test('addresses: checksum catches typos; raw and friendly forms are the same address; amounts are whole base units', () => {
  const raw = '0:' + '22'.repeat(32), f = friendlyOf(raw);
  assert.ok(sameAddress(raw, f) && sameAddress(f, raw.toUpperCase()));
  assert.equal(parseAddress(f.slice(0, 10) + (f[10] === 'A' ? 'B' : 'A') + f.slice(11)), null);
  assert.deepEqual([parseAddress(''), parseAddress('hello'), parseAddress(null), parseAddress('5:' + 'a'.repeat(64))], [null, null, null, null]);
  assert.deepEqual([toUnits(5), toUnits(2.5), toUnits('1000'), fromUnits(5000123), fromUnits(5000000), fromUnits(2500000), fromUnits(1000)], [5000000, 2500000, 1000000000, '5.000123', '5', '2.5', '0.001']);
});

test('wallet: a valid address is saved, typos and the platform address are refused, and it cannot go while someone is paying', () => {
  const { pay } = world();
  const bad = f => assert.equal(pay.setWallet(1, f).ok, false);
  bad('nonsense'); bad(PLATFORM); bad(friendlyOf('0:' + '44'.repeat(32), { testnet: true }));
  const r = pay.setWallet(10, AGENT); assert.deepEqual([r.ok, pay.walletOf(10)], [true, AGENT]);
  pay.setWallet(1, MASTER);
  assert.ok(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 1 }).ok);
  assert.match(pay.clearWallet(10).reason, /paying you/);
});

test('pack: an approved agent pays the platform wallet; the exact amount is the price plus a tiny tail; the slots arrive on their own', async () => {
  const { pay, slots, arrive, sent } = world({ agentSlots: 0 });
  assert.match(pay.createOrder({ kind: 'pack', buyer: 2 }).reason, /Authorized Agent/);
  const r = pay.createOrder({ kind: 'pack', buyer: 10 }), o = r.order;
  assert.deepEqual([o.base, o.units > o.base && o.units - o.base <= PAY_LIMITS.tails, o.to === parseAddress(PLATFORM).raw, o.status], [1_000_000_000, true, true, 'pending']);
  assert.equal(pay.createOrder({ kind: 'pack', buyer: 10 }).already, true);                  // asking again shows the same order
  const v = pay.view(o); assert.match(v.link, /^ton:\/\/transfer\/UQ[\w-]{46}\?jetton=EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs&amount=\d+&text=[0-9a-f]{10}$/);
  assert.equal(await pay.poll(), 0);                                                          // nothing arrived yet
  arrive(PLATFORM, o.units - 1);                                                              // one base unit short: not this order
  arrive(PLATFORM, o.units, { at: Math.floor(o.created / 1000) - 3600 });                     // an hour BEFORE the order existed: not this order
  assert.equal(await pay.poll(), 0); assert.equal(slots.agentView(10).balance, 0);
  const x = arrive(PLATFORM, o.units);
  assert.equal(await pay.poll(), 1);
  assert.deepEqual([o.status, o.tx, slots.agentView(10).balance, slots.agentView(10).packs], ['paid', x.hash, 2000, 1]);
  assert.ok(sent.some(([id, t]) => id === 10 && /2000 slots/.test(t)));
  assert.equal(await pay.poll(), 0); assert.equal(slots.agentView(10).balance, 2000);        // the same transfer never counts twice
  arrive(PLATFORM, o.units, { hash: 'again' }); assert.equal(await pay.poll(), 0);           // a second transfer of the same amount finds no open order
  assert.equal(slots.agentView(10).balance, 2000);
});

test('slots: a master pays the agent wallet; slots are reserved while unpaid and move when paid', async () => {
  const { pay, slots, arrive, sent } = world({ agentSlots: 100 });
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 10 }).reason, /wallet/);   // the agent has no wallet yet
  pay.setWallet(10, AGENT); pay.setWallet(1, MASTER);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 2, agent: 10, qty: 10 }).reason, /master role/);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 1, qty: 10 }).reason, /not an Authorized Agent/);
  for (const q of [0, -1, 1.5, 'x']) assert.equal(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: q }).ok, false);
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 60 }).order;
  assert.equal(o.base, 60 * 2_500_000); assert.equal(o.to, parseAddress(AGENT).raw);
  assert.deepEqual([pay.reservedSlots(10), pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 50 }).reason], [60, 'This agent can sell 40 slots right now.']);
  arrive(AGENT, o.units); assert.equal(await pay.poll(), 1);
  assert.deepEqual([slots.agentView(10).balance, slots.balanceOf(1), o.status, pay.reservedSlots(10)], [40, 60, 'paid', 0]);
  assert.ok(sent.some(([id, t]) => id === 1 && /60 slots added/.test(t)) && sent.some(([id, t]) => id === 10 && /paid you/.test(t)));
});

test('access: a follower pays the master wallet and is activated by itself; the master slot is reserved and used up', async () => {
  const { s, pay, slots, arrive, sent } = world({ masterSlots: 1 });
  pay.setWallet(1, MASTER);
  assert.match(pay.createOrder({ kind: 'access', buyer: 2, master: 3 }).reason, /not available/);
  const a = pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order;
  assert.equal(a.base, 5_000_000);
  s.follow(2, 1);                                                                              // the request the master sees while the follower pays
  assert.match(pay.createOrder({ kind: 'access', buyer: 3, master: 1 }).reason, /no slots left/);   // the only slot is reserved for Bob
  arrive(MASTER, a.units); assert.equal(await pay.poll(), 1);
  assert.deepEqual([a.status, s.me(2).following.length, slots.balanceOf(1), slots.masterView(1).used], ['paid', 1, 0, 1]);
  assert.ok(sent.some(([id, t]) => id === 2 && /can now copy Mia/.test(t)));
  assert.match(pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).reason, /already copying/);
  assert.match(pay.createOrder({ kind: 'access', buyer: 3, master: 1 }).reason, /no slots left/);
});

test('access: two followers paying the same master get different exact amounts, so each payment finds its own order', async () => {
  const { s, pay, slots, arrive } = world({ masterSlots: 5 });
  pay.setWallet(1, MASTER);
  const a = pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order, b = pay.createOrder({ kind: 'access', buyer: 3, master: 1 }).order;
  assert.notEqual(a.units, b.units);
  arrive(MASTER, b.units); await pay.poll();                                                   // Cara pays first
  assert.deepEqual([a.status, b.status, s.me(3).following.length, s.me(2).following.length], ['pending', 'paid', 1, 0]);
  arrive(MASTER, a.units); await pay.poll();
  assert.deepEqual([a.status, s.me(2).following.length, slots.balanceOf(1)], ['paid', 1, 3]);
});

test('time: an unpaid order stops reserving after 30 minutes, a late payment is still accepted for a day, then the order closes', async () => {
  const { pay, slots, clock, arrive } = world({ agentSlots: 100 });
  pay.setWallet(10, AGENT); pay.setWallet(1, MASTER);
  const o1 = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 80 }).order;
  clock.tick(31 * 60 * 1000); pay.sweep();
  assert.deepEqual([o1.status, pay.reservedSlots(10)], ['expired', 0]);
  const o2 = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 80 }).order; assert.notEqual(o2.units, o1.units);   // the old amount is not reused while it can still be paid
  arrive(AGENT, o1.units); assert.equal(await pay.poll(), 1);                                     // paid late: accepted
  assert.deepEqual([o1.status, slots.balanceOf(1)], ['paid', 80]);
  clock.tick(25 * 3600 * 1000); pay.sweep(); assert.equal(o2.status, 'closed');
  arrive(AGENT, o2.units, { hash: 'verylate' }); assert.equal(await pay.poll(), 0);              // too late: nothing matches
});

test('unfulfilled: the money arrived but the slot is gone; both people are told, and the owner can retry or close it', async () => {
  const { s, pay, slots, arrive, sent } = world({ masterSlots: 1 });
  pay.setWallet(1, MASTER);
  const o = pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order;
  slots.consume(1, 3);                                                                          // the master activated someone else by hand: the slot is used up
  arrive(MASTER, o.units); await pay.poll();
  assert.equal(o.status, 'unfulfilled'); assert.match(o.note, /no slots left/);
  assert.ok(sent.some(([id, t]) => id === 2 && /could not be completed/.test(t) && /refund/.test(t)) && sent.some(([id, t]) => id === 1 && /refund them directly/.test(t)));
  assert.equal(s.me(2).following.length, 0);
  assert.equal(pay.resolve(o.id, 'retry').ok, false);                                           // still no slot
  slots.creditPack(10, { slots: 5 }); slots.sell(10, 1, 5);
  assert.equal(pay.resolve(o.id, 'retry').ok, true); assert.deepEqual([o.status, s.me(2).following.length], ['paid', 1]);
  const p2 = pay.createOrder({ kind: 'access', buyer: 3, master: 1 }).order; arrive(MASTER, p2.units); await pay.poll();
  assert.equal(p2.status, 'paid');
  assert.equal(pay.resolve(p2.id, 'dismiss').ok, false);                                        // only an unfulfilled payment can be changed
  assert.equal(pay.adminView().paid, 2);
});

test('chain trouble: an index error leaves the order open and is reported; cancelling frees the reservation', async () => {
  const { pay, client, arrive } = world({ agentSlots: 100 });
  pay.setWallet(10, AGENT);
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 10 }).order;
  client.down = true; arrive(AGENT, o.units);
  assert.equal(await pay.poll(), 0); assert.deepEqual([o.status, pay.lastError], ['pending', 'index down']);
  client.down = false; assert.equal(await pay.poll(), 1);                                                           // the transfer is found on the next look
  assert.equal(o.status, 'paid');
  const o2 = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 10 }).order;
  assert.equal(pay.cancel(o2.id, 2).ok, false); assert.equal(pay.cancel(o2.id, 1).ok, true);
  assert.deepEqual([o2.status, pay.reservedSlots(10)], ['cancelled', 0]);
});

test('limits: five open payments per person, and the saved state restores wallets, orders and used transfers', async () => {
  const w = world({ agentSlots: 1000 }); const { pay, arrive } = w;
  pay.setWallet(10, AGENT); pay.setWallet(1, MASTER);
  for (let i = 1; i <= 5; i++) assert.ok(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: i }).ok);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 6 }).reason, /too many/);
  const o = [...pay.orders.values()][0]; arrive(AGENT, o.units); await pay.poll();
  const saved = JSON.parse(JSON.stringify(pay.exportState()));
  const w2 = world({ agentSlots: 1000 }); const n = w2.pay.importState(saved);
  assert.ok(n >= 7); assert.deepEqual([w2.pay.walletOf(10), w2.pay.orders.size, w2.pay.orders.get(o.id).status, w2.pay.seen.size], [AGENT, 5, 'paid', 1]);
  const j = world().pay; j.importState({ wallets: [{ id: 'x', raw: 'bad' }], orders: [{ id: 'zz' }, null, { id: 'aaaaaaaaaa', kind: 'pack', to: 'bad', buyer: 1, units: 5 }], seen: [5, 'ok'] });
  assert.deepEqual([j.wallets.size, j.orders.size, j.seen.size], [0, 0, 1]);
});

function fakeFetch(pages, seen = []) {
  return async (url, opt) => { seen.push({ url: String(url), headers: opt.headers }); const u = new URL(url); const off = Number(u.searchParams.get('offset') || 0) / 100;
    return { ok: true, status: 200, json: async () => ({ jetton_transfers: pages[off] || [] }) }; };
}
test('TonClient: asks for the right filters, keeps only real, unaborted USDT sent to the owner, and reads more pages', async () => {
  const ownerRaw = parseAddress(AGENT).raw, masterRaw = parseAddress(USDT_MASTER_MAINNET).raw, other = '0:' + '77'.repeat(32);
  const tx = (o = {}) => ({ amount: '5000123', destination: ownerRaw.toUpperCase(), source: other, jetton_master: masterRaw.toUpperCase(), transaction_hash: 'h' + Math.random(), transaction_lt: '5', transaction_now: 1700000000, transaction_aborted: false, ...o });
  const seen = [];
  const c = new TonClient({ apiKey: 'KEY', fetchImpl: fakeFetch([[tx({ transaction_hash: 'good' }), tx({ transaction_aborted: true }), tx({ jetton_master: other }), tx({ destination: other }), tx({ amount: 'abc' }), tx({ amount: '0' })]], seen) });
  const r = await c.incoming(AGENT, 1699999000);
  assert.deepEqual(r.map((x) => [x.hash, x.amount, x.at, x.to]), [['good', 5000123, 1700000000, ownerRaw]]);
  const u = new URL(seen[0].url);
  assert.deepEqual([u.origin, u.pathname, u.searchParams.get('direction'), u.searchParams.get('owner_address'), u.searchParams.get('jetton_master'), u.searchParams.get('start_utime'), seen[0].headers['X-API-Key']], ['https://toncenter.com', '/api/v3/jetton/transfers', 'in', ownerRaw, masterRaw, '1699999000', 'KEY']);
  const full = Array.from({ length: 100 }, (_, i) => tx({ transaction_hash: 'p0' + i })), seen2 = [];
  const c2 = new TonClient({ apiKey: 'K', network: 'testnet', master: USDT_MASTER_MAINNET, fetchImpl: fakeFetch([full, [tx({ transaction_hash: 'p1' })]], seen2) });
  assert.equal((await c2.incoming(AGENT, 0)).length, 101);
  assert.deepEqual([seen2.length, new URL(seen2[0].url).origin, new URL(seen2[1].url).searchParams.get('offset')], [2, 'https://testnet.toncenter.com', '100']);
  assert.deepEqual(await c.incoming('bad address', 0), []);
  const bad = new TonClient({ apiKey: 'K', fetchImpl: async () => ({ ok: false, status: 429 }) });
  await assert.rejects(() => bad.incoming(AGENT, 0), /429/);
  assert.equal(new TonClient({ master: 'nope' }).ready, false);
});

const TOKEN = '123456:TEST';
const login = (id, name) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: wallet, access order, payment seen on the chain, follower activated; manual selling is switched off', async () => {
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [9], slotsEnforced: true, slotPackUsd: 1000, slotPackSlots: 2000, slotMasterPrice: 2.5, slotFollowerFee: 5, supportUrl: '',
    payAddress: PLATFORM, tonNetwork: 'mainnet', payOrderMinutes: 30, payLateHours: 24, payPollSeconds: 15 };
  const chain = []; const ton = { ready: true, master: parseAddress(USDT_MASTER_MAINNET), async incoming(owner, since) { return chain.filter((x) => x.to === parseAddress(owner).raw && x.at >= since); } };
  const sent = [];
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, ton, bot: { send(id, t) { sent.push([id, t]); return Promise.resolve(); }, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name) => async (path, body) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const owner = as(9, 'Owner'), agent = as(10, 'Agent'), master = as(1, 'Mia'), bob = as(2, 'Bob');
  try {
    assert.equal(app.payments.enabled, true);
    const me0 = (await bob('/api/pay/me')).body; assert.deepEqual([me0.enabled, me0.wallet, me0.usdt, me0.network], [true, null, USDT_MASTER_MAINNET, 'mainnet']);
    assert.equal((await bob('/api/copy/me')).body.slots.pay.enabled, true);
    await owner('/api/slots/admin/agent', { agent: 10 }); await owner('/api/slots/admin/pack', { agent: 10, slots: 20 });
    await master('/api/copy/role', { role: 'master', headline: 'gold' });
    assert.equal((await agent('/api/slots/sell', { master: 1, qty: 1 })).status, 400);              // manual selling is off: payments run in the app
    assert.equal((await master('/api/pay/wallet', { address: 'nope' })).status, 400);
    assert.equal((await agent('/api/pay/wallet', { address: AGENT })).body.wallet, AGENT);
    // the master buys 5 slots from the agent, with USDT
    await master('/api/pay/wallet', { address: MASTER });
    const buy = (await master('/api/pay/order', { kind: 'slots', agent: 10, qty: 5 })).body.order;
    assert.deepEqual([buy.status, buy.to, buy.usdt, /^\d+\.\d+$/.test(buy.amount)], ['pending', AGENT, USDT_MASTER_MAINNET, true]);
    assert.equal((await bob(`/api/pay/order?id=${buy.id}`)).status, 404);                           // only the people in the payment can see it
    chain.push({ hash: 'a1', lt: '1', at: Math.floor(Date.now() / 1000), amount: buy.units, from: '', to: parseAddress(AGENT).raw });
    assert.equal(await app.payments.poll(), 1);
    assert.equal((await master(`/api/pay/order?id=${buy.id}`)).body.order.status, 'paid');
    assert.equal((await master('/api/copy/me')).body.slots.master.balance, 5);
    // Bob pays Mia for access
    const acc = (await bob('/api/pay/order', { kind: 'access', master: 1 }));
    assert.equal(acc.status, 200); assert.equal(acc.body.order.amount.startsWith('5.'), true);
    assert.equal((await master('/api/copy/me')).body.master.requests.length, 1);                    // Mia sees the request while Bob pays
    chain.push({ hash: 'b1', lt: '2', at: Math.floor(Date.now() / 1000), amount: acc.body.order.units, from: '', to: parseAddress(MASTER).raw });
    await app.payments.poll();
    assert.equal((await bob('/api/copy/me')).body.following.length, 1);
    assert.equal((await master('/api/copy/me')).body.slots.master.balance, 4);
    assert.equal((await bob('/api/pay/me')).body.orders[0].status, 'paid');
    // the owner's view, and a master without a wallet cannot take payments
    assert.equal((await bob('/api/pay/admin')).status, 403);
    assert.equal((await owner('/api/pay/admin')).body.paid, 2);
    assert.equal((await owner('/api/slots/admin')).body.payments.paid, 2);
    const cara = await as(3, 'Cara')('/api/pay/order', { kind: 'access', master: 1 }); assert.equal(cara.status, 200);
    assert.match((await master('/api/pay/wallet', { clear: true })).body.error, /paying you/);        // not while Cara is paying
    assert.equal((await as(3, 'Cara')('/api/pay/cancel', { id: cara.body.order.id })).status, 200);
    assert.equal((await master('/api/pay/wallet', { clear: true })).status, 200);
    const c3 = await as(4, 'Dan')('/api/pay/order', { kind: 'access', master: 1 }); assert.match(c3.body.error, /not added a wallet/);
  } finally { await app.stop(); }
});
