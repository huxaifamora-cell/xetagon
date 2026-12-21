import { friendlyOf } from '../server/payouts.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { SlotLedger } from '../server/slots.js';
import { CopySocial } from '../server/copysocial.js';
import { Payments, PAY_LIMITS } from '../server/payments.js';
import { Bot } from '../server/telegram.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const quiet = { info() {}, warn() {}, error() {} };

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
  const bot = { invoices: [], refunds: [], failRefund: false, failInvoice: false,
    async createStarsInvoice(x) { if (bot.failInvoice) throw new Error('telegram down'); bot.invoices.push(x); return `https://t.me/$inv${bot.invoices.length}`; },
    async refundStars(user, charge) { if (bot.failRefund) throw new Error('telegram refused'); bot.refunds.push([user, charge]); return true; } };
  const sent = [];
  const pay = new Payments({ now: clock.now, bot, slots, social: s, packStars: 50000, masterStars: 125, followerStars: 250, notify: (id, text) => sent.push([id, text]), log: quiet });
  let n = 0;
  // what Telegram sends: first the approval question, then (only if approved) the paid message
  const sp = (o, extra = {}) => ({ currency: 'XTR', total_amount: o.stars, invoice_payload: o.id, telegram_payment_charge_id: 'ch' + (++n) + 'x'.repeat(8), ...extra });
  const q = (o, from, extra = {}) => ({ id: 'q' + (++n), from: { id: from }, currency: 'XTR', total_amount: o.stars, invoice_payload: o.id, ...extra });
  return { s, slots, pay, clock, bot, sent, sp, q };
}

test('bot: the Stars invoice has no provider token, one price line in XTR, and the order id as payload', async () => {
  const calls = []; const b = new Bot('1:T'); b.call = async (method, params) => { calls.push([method, params]); return 'ok'; };
  await b.createStarsInvoice({ title: 'XETAGON slots', description: '10 slots', payload: 'abc', stars: 1250 });
  await b.answerPreCheckout('q1', true); await b.answerPreCheckout('q2', false, 'No');
  await b.refundStars(5, 'chg');
  assert.deepEqual(calls[0], ['createInvoiceLink', { title: 'XETAGON slots', description: '10 slots', payload: 'abc', currency: 'XTR', prices: [{ label: 'XETAGON slots', amount: 1250 }] }]);
  assert.equal('provider_token' in calls[0][1], false);
  assert.deepEqual(calls[1], ['answerPreCheckoutQuery', { pre_checkout_query_id: 'q1', ok: true }]);
  assert.deepEqual(calls[2], ['answerPreCheckoutQuery', { pre_checkout_query_id: 'q2', ok: false, error_message: 'No' }]);
  assert.deepEqual(calls[3], ['refundStarPayment', { user_id: 5, telegram_payment_charge_id: 'chg' }]);
});

test('pack: an approved agent buys a pack with Stars; Telegram approves it, then the slots arrive on their own', async () => {
  const { pay, slots, bot, sent, sp, q } = world({ agentSlots: 0 });
  assert.match(pay.createOrder({ kind: 'pack', buyer: 2 }).reason, /Authorized Agent/);
  const r = pay.createOrder({ kind: 'pack', buyer: 10 }), o = r.order;
  assert.deepEqual([o.stars, o.qty, o.status], [50000, 1, 'pending']);
  assert.equal(pay.createOrder({ kind: 'pack', buyer: 10 }).already, true);                  // asking again shows the same order
  assert.equal((await pay.invoice(o)).link, 'https://t.me/$inv1');
  await pay.invoice(o); assert.equal(bot.invoices.length, 1);                                // one invoice per order
  assert.deepEqual(bot.invoices[0], { title: 'XETAGON slots', description: '2000 slots (1 pack). 50,000 Stars.', payload: o.id, stars: 50000 });
  assert.equal(pay.view(o).link, 'https://t.me/$inv1');
  // Telegram asks first. Only the right person, the exact amount, in Stars.
  assert.equal(pay.preCheckout(q(o, 10)).ok, true);
  for (const bad of [q(o, 2), q(o, 10, { total_amount: 49999 }), q(o, 10, { currency: 'USD' }), q(o, 10, { invoice_payload: 'ffffffffff' }), null]) assert.equal(pay.preCheckout(bad).ok, false);
  const paid = await pay.paid(sp(o), 10);
  assert.equal(paid.ok, true); assert.equal(slots.agentView(10).balance, 2000);
  assert.equal(pay.orders.get(o.id).status, 'paid');
  assert.ok(sent.some(([id, t]) => id === 10 && /50,000 Stars/.test(t) && /2000 slots/.test(t)));
  assert.equal(pay.preCheckout(q(o, 10)).reason, 'This payment is already done.');          // cannot be paid twice
});

test('the same "paid" message arriving twice is delivered once', async () => {
  const { pay, slots, sp } = world({ agentSlots: 0 });
  const o = pay.createOrder({ kind: 'pack', buyer: 10 }).order, one = sp(o);
  await pay.paid(one, 10); const again = await pay.paid(one, 10);
  assert.equal(again.duplicate, true); assert.equal(slots.agentView(10).balance, 2000);
});

test('slots: a master buys from an agent; the slots are reserved while unpaid and move when paid', async () => {
  const { pay, slots, sent, sp, q } = world({ agentSlots: 10 });
  assert.match(pay.createOrder({ kind: 'slots', buyer: 2, agent: 10, qty: 1 }).reason, /master role/);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 3, qty: 1 }).reason, /not an Authorized Agent/);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 11 }).reason, /can sell 10/);
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 6 }).order;
  assert.deepEqual([o.stars, o.seller, pay.reservedSlots(10)], [750, 10, 6]);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 5 }).reason, /can sell 4/);   // 6 of the 10 are held for the first order
  assert.equal(pay.preCheckout(q(o, 1)).ok, true);
  await pay.paid(sp(o), 1);
  assert.deepEqual([slots.agentView(10).balance, slots.balanceOf(1), pay.reservedSlots(10)], [4, 6, 0]);
  assert.ok(sent.some(([id, t]) => id === 10 && /Mia bought 6 slots/.test(t)));
});

test('access: a follower pays and is activated by itself; one of the master slots is used up', async () => {
  const { pay, slots, s, sent, sp, q } = world({ masterSlots: 2 });
  const f = s.follow(2, 1); assert.equal(f.pending, true);                                   // the app first files the request, then the order
  const o = pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order;
  assert.equal(o.stars, 250); assert.equal(pay.reservedAccess(1), 1);
  assert.equal(pay.preCheckout(q(o, 2)).ok, true);
  await pay.paid(sp(o), 2);
  assert.equal(s.follows.has('2>1'), true); assert.equal(slots.balanceOf(1), 1); assert.equal(slots.activated(2, 1), true);
  assert.ok(sent.some(([id, t]) => id === 2 && /You can now copy Mia/.test(t)) && sent.some(([id, t]) => id === 1 && /1 slot left/.test(t)));
  assert.match(pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).reason, /already copying/);
});

test('access: two followers can pay the same master; a master with one slot left only takes one order', async () => {
  const { pay } = world({ masterSlots: 1 });
  assert.equal(pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).ok, true);
  assert.match(pay.createOrder({ kind: 'access', buyer: 3, master: 1 }).reason, /no slots left/);
});

test('time: an unpaid order stops reserving after 30 minutes and Telegram is told not to take the Stars', async () => {
  const { pay, clock, q } = world({ agentSlots: 10 });
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 10 }).order;
  assert.equal(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 1 }).ok, false);
  clock.tick(31 * 60 * 1000); pay.sweep();
  assert.deepEqual([pay.orders.get(o.id).status, pay.reservedSlots(10)], ['expired', 0]);
  assert.match(pay.preCheckout(q(o, 1)).reason, /not open any more/);
  assert.equal(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 10 }).ok, true);   // the slots can be sold again
});

test('before Telegram takes the Stars, an order that can no longer be delivered is refused', async () => {
  const { pay, slots, q } = world({ agentSlots: 10 });
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 8 }).order;
  slots.adjust(10, -5, 9, 'correction');                                                      // the owner took slots away meanwhile
  assert.match(pay.preCheckout(q(o, 1)).reason, /no longer has enough slots/);
});

test('paid but not deliverable: the Stars are refunded by themselves; if Telegram refuses, settle() keeps trying until it goes through', async () => {
  const w = world({ agentSlots: 10 }), { pay, slots, bot, sent, sp, clock } = w;
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 8 }).order;
  slots.adjust(10, -5, 9, 'correction');                                                      // the slots went away after Telegram approved
  const p = sp(o);
  assert.equal((await pay.paid(p, 1)).ok, false);
  assert.deepEqual([pay.orders.get(o.id).status, bot.refunds], ['refunded', [[1, p.telegram_payment_charge_id]]]);
  assert.ok(sent.some(([id, t]) => id === 1 && /could not be completed/.test(t) && /refunded/.test(t)));
  assert.equal(slots.balanceOf(1), 0);
  // Telegram refuses the refund: nobody presses anything, the order is refunded again later by itself
  bot.failRefund = true; slots.adjust(10, 100, 9, 'again');
  const o2 = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 50 }).order; slots.adjust(10, -100, 9, 'again');
  await pay.paid(sp(o2), 1);
  assert.equal(pay.orders.get(o2.id).status, 'unfulfilled'); assert.equal(pay.adminView().attention.length, 1);
  assert.ok(sent.some(([id, t]) => id === 1 && /refunded to you automatically/.test(t)));
  assert.equal(pay.refundStars(), o2.stars);                                                  // those Stars must stay in the bot until they are given back
  assert.equal(await pay.settle(), 0);                                                        // too early: the first retry waits a minute
  clock.tick(61 * 1000);
  assert.equal(await pay.settle(), 1); assert.equal(pay.orders.get(o2.id).status, 'unfulfilled');   // refused again: waits longer
  assert.equal(pay.adminView().attention[0].retries, 1);
  clock.tick(30 * 1000); assert.equal(await pay.settle(), 0);                                 // the pause grows
  bot.failRefund = false; clock.tick(60 * 60 * 1000);
  assert.equal(await pay.settle(), 1);
  assert.equal(pay.orders.get(o2.id).status, 'refunded'); assert.equal(pay.adminView().attention.length, 0);
  assert.ok(sent.some(([id, t]) => id === 1 && /was refunded/.test(t)));
  assert.equal(await pay.settle(), 0);                                                        // nothing left to do
  assert.equal(typeof pay.resolve, 'undefined');                                              // there is no manual repair any more
});

test('a delivery that throws is a failed delivery: the buyer is refunded, the payment is not lost', async () => {
  const w = world({ agentSlots: 10 }), { pay, slots, bot, sp } = w;
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 3 }).order;
  const real = slots.sell; slots.sell = () => { throw new Error('boom'); };
  const r = await pay.paid(sp(o), 1); slots.sell = real;
  assert.equal(r.ok, false); assert.equal(pay.orders.get(o.id).status, 'refunded'); assert.equal(bot.refunds.length, 1);
});

test('a payment that matches no order and whose refund is refused is refunded later by itself, and survives a restart', async () => {
  const { pay, bot, sent, sp, clock, slots, s } = world();
  bot.failRefund = true;
  const p = sp({ stars: 99, id: 'ffffffffff' });
  assert.equal((await pay.paid(p, 2)).refunded, false);
  assert.equal(pay.strays.size, 1); assert.equal(pay.adminView().strays, 1);
  assert.equal(pay.refundStars(), 99);
  assert.ok(sent.some(([id, t]) => id === 2 && /refunded to you automatically/.test(t)));
  const saved = JSON.parse(JSON.stringify(pay.exportState()));
  const again = new Payments({ now: pay.now, bot, slots, social: s, notify: () => {}, log: quiet }); again.importState(saved);
  assert.equal(again.strays.size, 1);                                                         // saved and restored with the backup
  bot.failRefund = false; clock.tick(61 * 1000);
  assert.equal(await again.settle(), 1);
  assert.deepEqual(bot.refunds, [[2, p.telegram_payment_charge_id]]); assert.equal(again.strays.size, 0);
});

test('bulk: an agent buys 2,000 slots or more at a time, never fewer', async () => {
  const { pay, slots, sp } = world({ agentSlots: 0 });
  assert.equal(slots.packSlots, 2000);
  assert.equal(new SlotLedger({ packSlots: 100 }).packSlots, 2000);                           // a smaller pack is lifted to the bulk floor
  const three = pay.createOrder({ kind: 'pack', buyer: 10, qty: 3 }).order;
  assert.deepEqual([three.stars, three.qty], [150000, 3]);
  await pay.paid(sp(three), 10); assert.equal(slots.agentView(10).balance, 6000);
  for (const bad of [0, -1, 1.5, 11, 'x']) assert.equal(pay.createOrder({ kind: 'pack', buyer: 10, qty: bad }).ok, false);
  const stub = new Payments({ bot: {}, slots: { isAgent: () => true, packSlots: 500 }, social: { nameOf: () => 'x' }, log: quiet });   // a ledger that would sell a smaller pack
  assert.match(stub.createOrder({ kind: 'pack', buyer: 10, qty: 1 }).reason, /2,000 slots or more/);
});

test('followers: the request waits for the payment, nobody activates it by hand, and an unpaid request disappears by itself', async () => {
  const { s, pay, slots, sp, clock } = world({ agentSlots: 0, masterSlots: 5 });
  const o = pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order; s.follow(2, 1);
  assert.equal(s.requests.size, 1);
  assert.match(s.approve(1, 2).reason, /activated automatically/);                            // the master cannot activate (or decline) a follower who is paying
  assert.match(s.decline(1, 2).reason, /paying for access/);
  assert.equal(slots.balanceOf(1), 5);
  pay.cancel(o.id, 2); assert.equal(s.requests.size, 0);                                      // cancelled: no request is left behind
  const o2 = pay.createOrder({ kind: 'access', buyer: 3, master: 1 }).order; s.follow(3, 1);
  clock.tick(31 * 60 * 1000); pay.sweep(); assert.equal(s.requests.size, 0);                  // expired: the same
  assert.equal(pay.orders.get(o2.id).status, 'expired');
  const o3 = pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order; s.follow(2, 1);
  await pay.paid(sp(o3), 2);                                                                  // paid: activated by the payment itself
  assert.equal(s.follows.has('2>1'), true); assert.equal(slots.balanceOf(1), 4);
});

test('a payment that matches no open order of that person is refunded straight away', async () => {
  const { pay, bot, sent, sp } = world({ agentSlots: 0 });
  const o = pay.createOrder({ kind: 'pack', buyer: 10 }).order;
  const wrongPerson = sp(o), unknown = sp(o, { invoice_payload: 'ffffffffff' }), wrongAmount = sp(o, { total_amount: 1 });
  for (const p of [wrongPerson, unknown, wrongAmount]) assert.equal((await pay.paid(p, p === wrongPerson ? 2 : 10)).ok, false);
  assert.equal(bot.refunds.length, 3); assert.equal(pay.orders.get(o.id).status, 'pending');   // the real order is untouched
  assert.ok(sent.some(([id, t]) => id === 10 && /refunded to you/.test(t)));
  const stranger = sp(o, { currency: 'USD' }); assert.equal((await pay.paid(stranger, 10)).ok, false); assert.equal(bot.refunds.length, 3);
});

test('cancel: only the buyer can cancel, an invoice that cannot be made leaves no stuck order, and payments can be switched off', async () => {
  const { pay, bot, q } = world({ agentSlots: 10 });
  const o = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 3 }).order;
  assert.equal(pay.cancel(o.id, 2).ok, false); assert.equal(pay.cancel(o.id, 1).ok, true);
  assert.equal(pay.reservedSlots(10), 0); assert.match(pay.preCheckout(q(o, 1)).reason, /not open any more/);
  bot.failInvoice = true; const o2 = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 3 }).order;
  assert.match((await pay.invoice(o2)).reason, /Could not open/); assert.equal(o2.link, '');
  pay.on = false; assert.equal(pay.enabled, false); assert.equal(pay.createOrder({ kind: 'pack', buyer: 10 }).ok, false); assert.equal(pay.preCheckout(q(o2, 1)).ok, false);
});

test('limits and saving: five open payments per person; state restores orders and handled charges; old USDT records are left out', async () => {
  const { pay, slots, sp } = world({ agentSlots: 1000 });
  for (let n = 1; n <= PAY_LIMITS.openPerBuyer; n++) assert.equal(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: n }).ok, true);
  assert.match(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 9 }).reason, /too many unpaid/);
  assert.match(pay.createOrder({ kind: 'pack', buyer: 10, qty: 11 }).reason, /between 1 and 10/);
  const o = [...pay.orders.values()][0]; await pay.invoice(o); const p = sp(o); await pay.paid(p, 1);
  const saved = JSON.parse(JSON.stringify(pay.exportState())); assert.equal(saved.orders.every((x) => !('link' in x)), true);
  saved.orders.push({ id: 'aaaaaaaaaa', kind: 'pack', buyer: 10, to: '0:abc', units: 1000000000, base: 1000000000, tail: 1, qty: 1, status: 'pending' });     // an old USDT record
  const again = world({ agentSlots: 1000 }).pay; assert.equal(again.importState(saved), PAY_LIMITS.openPerBuyer);
  assert.equal(again.orders.get(o.id).status, 'paid'); assert.equal(again.orders.has('aaaaaaaaaa'), false);
  assert.equal((await again.paid(p, 1)).duplicate, true);                                      // the same Stars are not delivered again after a restart
  assert.equal(again.importState(null), 0); assert.equal(slots.balanceOf(1), 1);
});

test('owner view: Stars collected, and what was collected for each agent and master', async () => {
  const { pay, sp, clock } = world({ agentSlots: 100, masterSlots: 5 });
  const a = pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 4 }).order; await pay.paid(sp(a), 1); clock.tick(1000);
  const b = pay.createOrder({ kind: 'pack', buyer: 10 }).order; await pay.paid(sp(b), 10);
  const v = pay.adminView();
  assert.deepEqual([v.paid, v.totalStars, v.sellerStars], [2, 50500, [{ id: 10, name: 'Agent', stars: 500, orders: 1 }]]);
  assert.deepEqual(pay.listFor(10).map((x) => [x.you, x.kind]), [['buyer', 'pack'], ['seller', 'slots']]);
});

const TOKEN = '123456:TEST';
const login = (id, name) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};
test('routes: invoice, Telegram approval and paid message through the bot updates, follower activated; manual selling and manual activation are switched off', async () => {
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [9], slotsEnforced: true, slotPackStars: 50000, slotPackSlots: 2000, slotMasterStars: 125, slotFollowerStars: 250, supportUrl: '',
    paymentsEnabled: true, payOrderMinutes: 30 };
  const sent = [], answers = [], refunds = []; let inv = 0;
  const bot = { send(id, t) { sent.push([id, t]); return Promise.resolve(); }, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); },
    call: async (m) => (m === 'getMyStarBalance' ? { amount: 51000, nanostar_amount: 0 } : {}),
    createStarsInvoice: async () => `https://t.me/$route${++inv}`, answerPreCheckout: async (id, ok, why) => { answers.push([id, ok, why]); }, refundStars: async (u, c) => { refunds.push([u, c]); } };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, bot, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name) => async (path, body) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const owner = as(9, 'Owner'), agent = as(10, 'Agent'), master = as(1, 'Mia'), bob = as(2, 'Bob');
  let n = 0;
  const telegramPays = async (o, from) => {                                                   // exactly what Telegram sends the bot
    await app.onUpdate({ update_id: 1, pre_checkout_query: { id: 'q' + ++n, from: { id: from }, currency: 'XTR', total_amount: o.stars, invoice_payload: o.id } });
    const ok = answers[answers.length - 1][1];
    if (ok) await app.onUpdate({ update_id: 2, message: { chat: { id: from }, from: { id: from }, successful_payment: { currency: 'XTR', total_amount: o.stars, invoice_payload: o.id, telegram_payment_charge_id: 'c' + n } } });
    return ok;
  };
  try {
    assert.equal(app.payments.enabled, true);
    const me0 = (await bob('/api/pay/me')).body; assert.deepEqual([me0.enabled, me0.currency], [true, 'XTR']);
    assert.equal((await bob('/api/copy/me')).body.slots.pay.enabled, true);
    await owner('/api/slots/admin/agent', { agent: 10 });
    assert.equal((await owner('/api/slots/admin/pack', { agent: 10, slots: 20 })).status, 400);       // nothing is added or corrected by hand while payments are on
    assert.equal((await owner('/api/slots/admin/adjust', { agent: 10, delta: 5 })).status, 400);
    assert.equal((await agent('/api/pay/order', { kind: 'pack', qty: 0 })).status, 400);
    assert.equal((await agent('/api/slots/me')).body.minBulkSlots, 2000);
    const pk = (await agent('/api/pay/order', { kind: 'pack', qty: 1 })).body.order; assert.equal(pk.stars, 50000);
    assert.equal(await telegramPays(pk, 10), true);                                                   // the agent pays Stars: 2,000 slots arrive by themselves
    assert.equal((await agent('/api/slots/me')).body.agent.balance, 2000);
    await master('/api/copy/role', { role: 'master', headline: 'gold' });
    assert.equal((await agent('/api/slots/sell', { master: 1, qty: 1 })).status, 400);              // manual selling is off: payments run in the app
    // the master buys 5 slots from the agent, with Stars
    const buy = (await master('/api/pay/order', { kind: 'slots', agent: 10, qty: 5 })).body.order;
    assert.deepEqual([buy.status, buy.stars, buy.link], ['pending', 625, 'https://t.me/$route2']);
    assert.equal((await bob(`/api/pay/order?id=${buy.id}`)).status, 404);                           // only the people in the payment can see it
    assert.equal(await telegramPays(buy, 1), true);
    assert.equal((await master(`/api/pay/order?id=${buy.id}`)).body.order.status, 'paid');
    assert.equal((await master('/api/copy/me')).body.slots.master.balance, 5);
    // Bob pays for access to Mia
    const acc = await bob('/api/pay/order', { kind: 'access', master: 1 });
    assert.equal(acc.status, 200); assert.equal(acc.body.order.stars, 250);
    assert.equal((await master('/api/copy/me')).body.master.requests.length, 1);                    // Mia sees the request while Bob pays
    assert.equal((await bob('/api/pay/order', { kind: 'access', master: 1 })).body.already, true);   // asking again gives the same order and no second request
    assert.equal(await telegramPays(acc.body.order, 2), true);
    assert.equal((await bob('/api/copy/me')).body.following.length, 1);
    assert.equal((await master('/api/copy/me')).body.slots.master.balance, 4);
    assert.equal((await bob('/api/pay/me')).body.orders[0].status, 'paid');
    // Telegram is told no when someone else tries to pay Bob's order, and no Stars are taken
    const cara = await as(3, 'Cara')('/api/pay/order', { kind: 'access', master: 1 }); assert.equal(cara.status, 200);
    assert.equal((await master('/api/copy/approve', { follower: 3 })).status, 400);                  // no manual activation while she pays
    assert.equal((await master('/api/copy/decline', { follower: 3 })).status, 400);
    assert.equal(await telegramPays(cara.body.order, 4), false);
    assert.equal((await as(3, 'Cara')('/api/pay/cancel', { id: cara.body.order.id })).status, 200);
    assert.equal(await telegramPays(cara.body.order, 3), false);                                    // cancelled orders cannot be paid
    assert.equal((await master('/api/copy/me')).body.master.requests.length, 0);                    // and her request went away with it
    // the owner's view
    assert.equal((await bob('/api/pay/admin')).status, 403);
    const adm = (await owner('/api/pay/admin')).body; assert.deepEqual([adm.paid, adm.totalStars], [3, 50875]);
    assert.equal((await owner('/api/slots/admin')).body.payments.paid, 3);
    assert.equal(refunds.length, 0);
    // a payment that arrives with no matching order is refunded
    await app.onUpdate({ update_id: 3, message: { chat: { id: 2 }, from: { id: 2 }, successful_payment: { currency: 'XTR', total_amount: 99, invoice_payload: 'ffffffffff', telegram_payment_charge_id: 'stray' } } });
    assert.deepEqual(refunds, [[2, 'stray']]);
    // earnings: 100% of what was collected for them, no fee (the agent for the slots order, the master for the follower's access order)
    assert.deepEqual([(await master('/api/payout/me')).body.waiting, (await agent('/api/payout/me')).body.waiting], [250, 625]);
    assert.equal((await master('/api/payout/me')).body.enabled, false);                              // sending stays off until PAYOUT_MNEMONIC is set; earnings are kept meanwhile
    assert.equal((await master('/api/payout/wallet', { address: 'nonsense' })).status, 400);
    const good = friendlyOf('12'.repeat(32));
    const set = await master('/api/payout/wallet', { address: good }); assert.equal(set.status, 200); assert.equal(set.body.next.friendly, good);
    assert.equal((await master('/api/payout/wallet', { clear: true })).status, 200);
    assert.equal((await bob('/api/payout/admin')).status, 403);
    assert.equal((await owner('/api/payout/admin')).body.waiting, 875);
    assert.equal((await owner('/api/slots/admin')).body.payouts.waiting, 875);
    // platform earnings: only the pack counts as the platform's own income; the rest was collected for sellers
    const adm2 = (await owner('/api/slots/admin')).body;
    assert.deepEqual(adm2.payments.revenue, { packStars: 50000, packOrders: 1 });
    assert.deepEqual([adm2.payouts.earnedStars, adm2.payouts.paidStars, adm2.payouts.owedStars], [875, 0, 875]);
    // how much can safely be withdrawn: the bot holds 51,000 Stars; 875 of them belong to sellers who are not paid yet (sending is off, so the wallet covers nothing)
    const wd = adm2.withdraw; assert.deepEqual([wd.known, wd.botStars, wd.owedStars, wd.keepStars, wd.safeStars], [true, 51000, 875, 875, 50125]);
    // the owner sets the prices on the owner page: only the owner can, bad numbers are refused, new orders use them at once
    assert.equal((await agent('/api/slots/admin/prices', { packStars: 1, masterStars: 1, followerStars: 1 })).status, 403);
    assert.equal((await owner('/api/slots/admin/prices', { packStars: 'x', masterStars: 125, followerStars: 250 })).status, 400);
    assert.equal((await owner('/api/slots/admin/prices', { packStars: 60000, masterStars: 0, followerStars: 250 })).status, 400);
    const np = await owner('/api/slots/admin/prices', { packStars: 60000, masterStars: 150, followerStars: 300 }); assert.equal(np.status, 200);
    assert.deepEqual([np.body.prices.packStars, np.body.prices.masterStars, np.body.prices.followerStars], [60000, 150, 300]);
    const seen = (await agent('/api/slots/me')).body; assert.deepEqual([seen.packStars, seen.masterStars, seen.followerStars], [60000, 150, 300]);
    assert.equal((await agent('/api/pay/order', { kind: 'pack', qty: 1 })).body.order.stars, 60000);
  } finally { await app.stop(); }
});

test('routes: payments stay off without a bot or with PAYMENTS=0, and then slots work by hand as before', async () => {
  const cfg = { botToken: '', webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: false, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [9], slotsEnforced: true, slotPackStars: 50000, slotPackSlots: 2000, slotMasterStars: 125, slotFollowerStars: 250, supportUrl: '', paymentsEnabled: true };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, log: quiet, background: false });
  assert.equal(app.payments.enabled, false); assert.equal(app.slots.autoPay, false); await app.stop();
  const bot = { send: async () => {}, stop() {}, poll() {}, setMenuButton: async () => {} };
  const off = createApp({ cfg: { ...cfg, botToken: TOKEN, paymentsEnabled: false }, store: new Store(':memory:'), deriv: { close() {} }, bot, log: quiet, background: false });
  assert.equal(off.payments, undefined); assert.equal(off.slots.autoPay, false); await off.stop();
});

test('platform income is counted for good: it survives a restart and the trimming of old orders', async () => {
  const { pay, slots, sp, s, bot } = world({ agentSlots: 0 });
  for (let i = 0; i < 3; i++) { const o = pay.createOrder({ kind: 'pack', buyer: 10, qty: 2 }).order; await pay.paid(sp(o), 10); }
  assert.deepEqual(pay.adminView().revenue, { packStars: 300000, packOrders: 3 });
  const saved = JSON.parse(JSON.stringify(pay.exportState()));
  const again = new Payments({ now: pay.now, bot, slots, social: s, notify: () => {}, log: quiet }); again.importState(saved);
  assert.deepEqual(again.adminView().revenue, { packStars: 300000, packOrders: 3 });
  const old = JSON.parse(JSON.stringify(saved)); delete old.revenue;                                  // a backup from before this total existed: counted from the orders it still has
  const older = new Payments({ now: pay.now, bot, slots, social: s, notify: () => {}, log: quiet }); older.importState(old);
  assert.deepEqual(older.adminView().revenue, { packStars: 300000, packOrders: 3 });
  again.orders.clear(); assert.deepEqual(again.adminView().revenue, { packStars: 300000, packOrders: 3 });   // trimmed orders do not reduce it
});

test('prices: the owner changes them, new orders use them at once, an open order keeps its price, and they survive a restart', async () => {
  const { pay, slots, sp, s, bot } = world({ agentSlots: 0, masterSlots: 5 });
  const open = pay.createOrder({ kind: 'pack', buyer: 10, qty: 1 }).order; assert.equal(open.stars, 50000);
  assert.deepEqual(slots.setPrices({ packStars: 60000, masterStars: 150, followerStars: 300 }, 99).prices, { packStars: 60000, packSlots: 2000, masterStars: 150, followerStars: 300, platformPrice: 30 });
  assert.equal(slots.log.at(-1).kind, 'prices'); assert.equal(slots.log.at(-1).by, 99);
  await pay.paid(sp(open), 10); assert.equal(slots.agentView(10).balance, 2000);               // the order made before the change is paid and delivered at its old price
  assert.equal(pay.createOrder({ kind: 'pack', buyer: 10, qty: 2 }).order.stars, 120000);
  assert.equal(pay.createOrder({ kind: 'slots', buyer: 1, agent: 10, qty: 3 }).order.stars, 450);
  assert.equal(pay.createOrder({ kind: 'access', buyer: 2, master: 1 }).order.stars, 300);
  const n = slots.log.length;
  assert.equal(slots.setPrices({ packStars: 60000, masterStars: 150, followerStars: 300 }).same, true); assert.equal(slots.log.length, n);   // nothing changed: nothing logged
  for (const bad of [{ packStars: 0 }, { packStars: 1.5 }, { masterStars: 'x' }, { followerStars: -3 }, { packStars: 2_000_000 }, { masterStars: 100_001 }]) {
    const r = slots.setPrices({ packStars: 60000, masterStars: 150, followerStars: 300, ...bad }); assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal(slots.setPrices({}).ok, false);
  assert.deepEqual([slots.packStars, slots.masterStars, slots.followerStars], [60000, 150, 300]);          // refused changes change nothing
  const saved = JSON.parse(JSON.stringify(slots.exportState()));
  const fresh = new SlotLedger({ packStars: 50000, masterStars: 125, followerStars: 250 }); fresh.importState(saved);           // a restart: the saved prices win over the Render settings
  assert.deepEqual([fresh.packStars, fresh.masterStars, fresh.followerStars], [60000, 150, 300]);
  const again = new Payments({ now: pay.now, bot, slots: fresh, social: s, packStars: 50000, masterStars: 125, followerStars: 250, notify: () => {}, log: quiet });
  assert.equal(again.createOrder({ kind: 'pack', buyer: 10, qty: 1 }).order.stars, 60000);
  const broken = new SlotLedger({}); broken.importState({ prices: { packStars: 'x', masterStars: 1, followerStars: 1 } }); assert.equal(broken.packStars, 50000);   // a damaged backup does not break the prices
});
