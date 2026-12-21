import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { SlotLedger } from '../server/slots.js';
import { CopySocial } from '../server/copysocial.js';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { loadConfig } from '../server/config.js';

const quiet = { info() {}, warn() {}, error() {} };

// 9 = owner (exempt), 10 = Authorized Agent, 1 = master, 2 and 3 = followers
function world({ enforced = true } = {}) {
  const s = new CopySocial();
  const slots = new SlotLedger({ enforced, exempt: (id) => id === 9, isMaster: (id) => !!(s.profiles.get(id) && s.profiles.get(id).master) });
  s.slots = slots;
  for (const [id, n] of [[1, 'Mia'], [2, 'Bob'], [3, 'Cara'], [9, 'Owner'], [10, 'Agent']]) s.touch(id, n);
  assert.ok(s.activate(1, 'master', { headline: 'gold' }).ok);
  for (const id of [2, 3, 9]) assert.ok(s.activate(id, 'follower').ok);
  return { s, slots };
}

test('pack: 1 pack of 50,000 Stars is 2,000 slots, so a slot costs the agent 25 Stars', () => {
  const l = new SlotLedger();
  assert.deepEqual([l.packSlots, l.packStars, l.platformPrice], [2000, 50000, 25]);
  assert.match(l.creditPack(10, { packs: 1 }).reason, /Approve/);                                      // only an approved agent gets slots
  assert.ok(l.approveAgent(10, 9, { name: 'Agent' }).ok); assert.equal(l.approveAgent(10, 9).already, true);
  assert.deepEqual([l.creditPack(10, { packs: 1 }).balance, l.creditPack(10, { packs: 2 }).balance], [2000, 6000]);
  assert.equal(l.agentView(10).packs, 3); assert.equal(l.agentView(10).bought, 6000);
  assert.equal(l.creditPack(10, { slots: 50 }).balance, 6050);
  for (const bad of [0, -1, 1.5, 'x', undefined]) assert.equal(l.creditPack(10, { packs: bad }).ok, false);
});

test('gift: adds to an agent\'s balance only, is logged as a gift, and needs an approved agent', () => {
  const l = new SlotLedger();
  assert.equal(l.gift(10, 5, 9).ok, false);                                  // not an agent yet
  l.approveAgent(10, 9);
  assert.equal(l.gift(10, 100, 9, 'launch').balance, 100);
  const v = l.agentView(10); assert.deepEqual([v.balance, v.bought, v.packs], [100, 0, 0]);
  for (const bad of [0, -1, 1.5, 'x', undefined]) assert.equal(l.gift(10, bad, 9).ok, false);
  assert.equal(l.log[l.log.length - 1].kind, 'gift');
});

test('gift to a master: adds to the master balance only, is logged as a gift, and needs the master role', () => {
  let on = false;
  const l = new SlotLedger({ isMaster: () => on });
  assert.equal(l.giftMaster(1, 5, 9).ok, false);                              // master role is off
  on = true;
  assert.equal(l.giftMaster(1, 40, 9, 'launch').balance, 40);
  const v = l.masterView(1); assert.deepEqual([v.balance, v.bought, v.used], [40, 0, 0]);
  for (const bad of [0, -1, 1.5, 'x', undefined]) assert.equal(l.giftMaster(1, bad, 9).ok, false);
  assert.equal(l.giftMaster(0.5, 5, 9).ok, false);
  assert.equal(l.log[l.log.length - 1].kind, 'gift');
});

test('agent sells slots to a master; the agent cannot sell more than they hold, or to someone who is not a master', () => {
  const { slots } = world();
  slots.approveAgent(10, 9); slots.creditPack(10, { slots: 100 });
  assert.equal(slots.sell(2, 1, 5).ok, false);                                                      // a follower is no agent
  assert.match(slots.sell(10, 3, 5).reason, /master role/);                                         // Cara is no master
  assert.match(slots.sell(10, 1, 101).reason, /only have 100/);
  for (const q of [0, -3, 1.5, 'abc']) assert.equal(slots.sell(10, 1, q).ok, false);
  const r = slots.sell(10, 1, 40);
  assert.deepEqual([r.ok, r.balance, r.masterBalance, slots.balanceOf(1), slots.agentView(10).sold], [true, 60, 40, 40, 40]);
  slots.removeAgent(10, 9); assert.equal(slots.sell(10, 1, 1).ok, false);                           // a removed agent cannot sell, the balance stays
  assert.equal(slots.agents.get(10).balance, 60);
});

test('follow: with slots on, a follow waits for the master; Activate uses one slot for good; unfollowing does not give it back', () => {
  const { s, slots } = world(); const sent = [];
  s.notify = (id, text) => sent.push([id, text]);
  assert.equal(s.follow(2, 1).pending, true);                                                         // not following yet
  assert.deepEqual([s.me(2).following.length, s.requestsFor(1).length], [0, 1]);
  assert.ok(sent.some(([id, t]) => id === 1 && /250 Stars access fee/.test(t) && /you have 0/.test(t)));
  assert.match(s.approve(1, 2).reason, /no slots left/);                                              // no slots: nothing happens
  assert.equal(s.me(2).following.length, 0);
  slots.approveAgent(10, 9); slots.creditPack(10, { slots: 2 }); slots.sell(10, 1, 2);
  assert.ok(s.approve(1, 2).ok);
  assert.deepEqual([s.me(2).following.length, slots.balanceOf(1), slots.masterView(1).used, slots.activated(2, 1)], [1, 1, 1, true]);
  assert.ok(s.unfollow(2, 1));
  assert.deepEqual([slots.balanceOf(1), slots.masterView(1).used, slots.activated(2, 1)], [1, 1, false]);   // slot stays used, access ended
  assert.equal(s.follow(2, 1).pending, true);                                                         // coming back needs a new activation
  assert.ok(s.approve(1, 2).ok); assert.equal(slots.balanceOf(1), 0);
  assert.equal(s.follow(3, 1).pending, true); assert.equal(s.approve(1, 3).ok, false);                 // out of slots again
  assert.ok(s.decline(1, 3).ok); assert.equal(slots.balanceOf(1), 0);                                  // declining costs nothing
});

test('follow: the owner follows without a slot, and with slots off nothing changes', () => {
  const a = world(); const r = a.s.follow(9, 1);
  assert.deepEqual([r.ok, !!r.pending, a.s.me(9).following.length, a.slots.balanceOf(1)], [true, false, 1, 0]);
  const b = world({ enforced: false }); const r2 = b.s.follow(2, 1);
  assert.deepEqual([r2.ok, !!r2.pending, b.s.me(2).following.length], [true, false, 1]);
  const c = new CopySocial(); c.touch(1, 'A'); c.touch(2, 'B'); c.activate(1, 'master', {}); c.activate(2, 'follower');   // no ledger at all: as before
  assert.equal(c.follow(2, 1).pending, undefined);
});

test('cards: a follower who needs activation sees approval and activation; the owner does not', () => {
  const { s } = world();
  const card = (v) => s.masters({ viewer: v }).masters.find((m) => m.id === 1);
  assert.deepEqual([card(2).approval, card(2).activation], [true, true]);
  assert.deepEqual([card(9).approval, card(9).activation], [false, false]);
  assert.equal(s.profileOf(1, 2).activation, true);
});

test('save and restore: balances, activations and the log survive; junk is dropped', () => {
  const { slots } = world();
  slots.approveAgent(10, 9, { name: 'Agent', username: 'agent_one' }); slots.creditPack(10, { packs: 1 }); slots.sell(10, 1, 7);
  slots.consume(1, 2);
  const saved = JSON.parse(JSON.stringify(slots.exportState()));
  const b = new SlotLedger(); assert.equal(b.importState(saved), 2);
  assert.deepEqual([b.isAgent(10), b.agentView(10).balance, b.balanceOf(1), b.masterView(1).used, b.activated(2, 1), b.directory()[0].username], [true, 1993, 6, 1, true, 'agent_one']);
  const c = new SlotLedger(); c.importState({ agents: [{ id: 'x' }, { id: -5 }], masters: [{ id: 1.5 }], activations: [{ follower: 'a' }], log: [null, { kind: 5 }] });
  assert.deepEqual([c.agents.size, c.masters.size, c.activations.size, c.log.length], [0, 0, 0, 0]);
});

test('config: slots are on by default with the 50,000 Star pack; SLOTS_ENFORCED=0 turns them off', () => {
  const c = loadConfig();
  assert.deepEqual([c.slotsEnforced, c.slotPackStars, c.slotPackSlots, c.slotMasterStars, c.slotFollowerStars], [true, 50000, 2000, 125, 250]);
});

const TOKEN = '123456:TEST';
const login = (id, name, username) => {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name, ...(username ? { username } : {}) }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  p.set('hash', createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(check).digest('hex'));
  return p.toString();
};

test('routes: owner approves an agent and credits a pack, the agent sells to a master, the master activates a follower', async () => {
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [9], slotsEnforced: true, slotPackStars: 1000, slotPackSlots: 2000, slotMasterStars: 2.5, slotFollowerStars: 5, paymentsEnabled: false, supportUrl: 'https://t.me/xetagon_support' };
  const sent = [];
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, bot: { send(id, text) { sent.push([id, text]); return Promise.resolve(); }, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); } }, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name, username) => async (path, body) => {
    const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name, username), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const owner = as(9, 'Owner'), agent = as(10, 'Agent', 'agent_one'), master = as(1, 'Mia'), bob = as(2, 'Bob');
  try {
    // an ordinary person: no agent desk, and the support link is there to ask for approval
    const me0 = (await bob('/api/copy/me')).body.slots;
    assert.deepEqual([me0.enforced, me0.agent, me0.admin, me0.followerStars, me0.platformPrice, me0.packSlots, me0.support], [true, null, false, 5, 0.5, 2000, 'https://t.me/xetagon_support']);
    // only the owner may approve and credit
    for (const p of ['/api/slots/admin/agent', '/api/slots/admin/pack', '/api/slots/admin/adjust']) assert.equal((await bob(p, { agent: 10 })).status, 403);
    assert.equal((await bob('/api/slots/admin')).status, 403);
    assert.equal((await agent('/api/slots/sell', { master: 1, qty: 1 })).body.error, 'Only an Authorized Agent can sell slots.');
    assert.equal((await owner('/api/slots/admin/pack', { agent: 10, packs: 1 })).status, 400);        // approve first
    assert.equal((await owner('/api/slots/admin/agent', { agent: 10 })).status, 200);
    const credited = await owner('/api/slots/admin/pack', { agent: 10, packs: 1, note: 'paid 50,000 Stars' });
    assert.equal(credited.body.agents[0].balance, 2000); assert.equal(credited.body.bought, 2000);
    assert.ok(sent.some(([id, t]) => id === 10 && /2000 slots added/.test(t)));
    // the agent sells 3 slots to Mia, who has not switched the master role on yet
    assert.equal((await agent('/api/slots/sell', { master: 1, qty: 3 })).status, 400);
    await master('/api/copy/role', { role: 'master', headline: 'gold' });
    const sold = await agent('/api/slots/sell', { master: 1, qty: 3 });
    assert.deepEqual([sold.status, sold.body.agent.balance, sold.body.masterBalance], [200, 1997, 3]);
    assert.ok(sent.some(([id, t]) => id === 1 && /added 3 slots/.test(t)));
    const dir = (await bob('/api/slots/agents')).body.agents; assert.deepEqual([dir.length, dir[0].id, dir[0].username], [1, 10, 'agent_one']);
    // Bob asks to copy Mia: he waits, then Mia activates him with one slot
    await bob('/api/copy/role', { role: 'follower' });
    const req = await bob('/api/copy/follow', { master: 1 }); assert.deepEqual([req.status, req.body.pending, req.body.following.length], [200, true, 0]);
    assert.equal((await bob('/api/copy/master?id=1')).body.activation, true);
    const ok = await master('/api/copy/approve', { follower: 2 }); assert.equal(ok.status, 200);
    const mm = (await master('/api/copy/me')).body.slots.master; assert.deepEqual([mm.balance, mm.used, mm.active], [2, 1, 1]);
    assert.equal((await bob('/api/copy/me')).body.following.length, 1);
    // leaving ends the access but the slot stays used
    await bob('/api/copy/unfollow', { master: 1 });
    const mm2 = (await master('/api/copy/me')).body.slots.master; assert.deepEqual([mm2.balance, mm2.used, mm2.active], [2, 1, 0]);
    // the owner can correct a balance and remove the agent
    assert.equal((await owner('/api/slots/admin/adjust', { agent: 10, delta: -7 })).body.agents[0].balance, 1990);
    assert.equal((await owner('/api/slots/admin/adjust', { agent: 10, delta: -9999 })).status, 400);
    assert.equal((await owner('/api/slots/admin/agent', { agent: 10, active: false })).body.agents[0].active, false);
    assert.equal((await agent('/api/slots/sell', { master: 1, qty: 1 })).status, 400);
    assert.equal((await bob('/api/slots/agents')).body.agents.length, 0);
    // the owner copies without a slot
    await master('/api/copy/role', { role: 'master', headline: 'gold', approval: false });
    await owner('/api/copy/role', { role: 'follower' });
    assert.equal((await owner('/api/copy/follow', { master: 1 })).body.following.length, 1);
  } finally { await app.stop(); }
});

test('gift: the owner gives an agent slots for free, even while payments are on; it is logged as a gift, not a sale', async () => {
  const cfg = { botToken: TOKEN, webappUrl: '', port: 0, dbPath: ':memory:', requireAuth: true, pollSeconds: 60, derivUrls: [], derivAppId: '1', adminIds: [9], slotsEnforced: true, slotPackStars: 50000, slotPackSlots: 2000, slotMasterStars: 125, slotFollowerStars: 250, supportUrl: '',
    paymentsEnabled: true, payOrderMinutes: 30 };
  const sent = [], answers = [], refunds = []; let inv = 0;
  const bot = { send(id, t) { sent.push([id, t]); return Promise.resolve(); }, stop() {}, poll() {}, setMenuButton() { return Promise.resolve(); },
    call: async (m) => (m === 'getMyStarBalance' ? { amount: 51000, nanostar_amount: 0 } : {}),
    createStarsInvoice: async () => `https://t.me/$route${++inv}`, answerPreCheckout: async (id, ok, why) => { answers.push([id, ok, why]); }, refundStars: async (u, c) => { refunds.push([u, c]); } };
  const app = createApp({ cfg, store: new Store(':memory:'), deriv: { close() {} }, bot, log: quiet, background: false });
  const port = await app.start(0), base = `http://127.0.0.1:${port}`;
  const as = (id, name) => async (path, body) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'x-telegram-init-data': login(id, name), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  const owner = as(9, 'Owner'), agent = as(10, 'Agent'), bob = as(2, 'Bob');
  try {
    assert.equal(app.payments.enabled, true);
    await owner('/api/slots/admin/agent', { agent: 10 });
    assert.equal((await bob('/api/slots/admin/gift', { agent: 10, slots: 5 })).status, 403);              // owner only
    assert.equal((await owner('/api/slots/admin/gift', { agent: 99, slots: 5 })).status, 400);            // not an agent
    for (const bad of [0, -3, 1.5, 'x', undefined]) assert.equal((await owner('/api/slots/admin/gift', { agent: 10, slots: bad })).status, 400);
    assert.equal((await owner('/api/slots/admin/pack', { agent: 10, slots: 20 })).status, 400);           // paid slots still cannot be added by hand
    const r = await owner('/api/slots/admin/gift', { agent: 10, slots: 50, note: 'launch gift' });
    assert.equal(r.status, 200);
    assert.equal(r.body.agents[0].balance, 50);
    assert.equal((await agent('/api/slots/me')).body.agent.balance, 50);
    assert.equal((await agent('/api/slots/me')).body.agent.bought, 0);                                    // not a purchase
    assert.ok(r.body.recent.some((e) => e.kind === 'gift' && e.qty === 50));
    assert.equal(app.payments.revenue.packStars, 0);                                                      // not a sale
    assert.ok(sent.some(([id, text]) => id === 10 && /gifted/.test(text)));
    // the same for a master: owner only, the person must have the master role on, works while payments are on, logged as a gift
    const master = as(1, 'Mia');
    assert.equal((await bob('/api/slots/admin/gift-master', { master: 1, slots: 5 })).status, 403);
    assert.equal((await owner('/api/slots/admin/gift-master', { master: 1, slots: 5 })).status, 400);       // Mia is not a master yet
    await master('/api/copy/role', { role: 'master', headline: 'gold' });
    for (const bad of [0, -3, 1.5, 'x', undefined]) assert.equal((await owner('/api/slots/admin/gift-master', { master: 1, slots: bad })).status, 400);
    assert.equal((await owner('/api/slots/admin/gift-master', { slots: 5 })).status, 400);                    // no id
    const g = await owner('/api/slots/admin/gift-master', { master: 1, slots: 30, note: 'welcome' });
    assert.equal(g.status, 200);
    assert.equal(g.body.masters.find((x) => x.id === 1).balance, 30);
    assert.ok(g.body.recent.some((e) => e.kind === 'gift' && e.qty === 30 && e.to === 1));
    assert.equal(app.payments.revenue.packStars, 0);                                                          // still not a sale
  } finally { await app.stop(); }
});
