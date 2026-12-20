# Xetagon
Copy trading platform: Cockpit, Copy trading and Rank.

Deploy: push to a new repository, create a Render Blueprint, and set the variables in env.example.
Use a NEW Telegram bot token so it never clashes with SORK.

## Slots and Authorized Agents

Chain: platform, Authorized Agent, master, follower. A slot is a number in a ledger (`server/slots.js`), not a voucher.

- The owner (`ADMIN_IDS`) approves an Authorized Agent after the person contacts support. In the app: Copy, Settings, Agents & slots.
- The agent buys slots from the platform in bulk only: 2,000 slots or more at a time, in packs of 2,000 (default 50,000 Stars a pack, 1 to 10 packs per payment). A pack can never be smaller than 2,000 slots, whatever `SLOT_PACK_SLOTS` says. The agent sells them to masters (default 125 Stars a slot).
- A follower pays the access fee (default 250 Stars) and is activated by the payment itself; a master cannot activate or decline a follower by hand while payments are on. That uses 1 of the master's slots for good. Access lasts until the follower unfollows; the slot does not come back.
- The owner's own account (`ADMIN_IDS`) follows without a slot. `SLOTS_ENFORCED=0` switches the rule off. Settings are in `env.example`.
- Saved in the Telegram backup with the other copy trading data (set `STATE_CHAT_ID`), so balances survive a restart.

### Payments (Telegram Stars, inside the bot)

Every purchase is paid with Telegram Stars and finished automatically. There is nothing to set up except `BOT_TOKEN`, and nothing for anyone to confirm by hand (`server/payments.js`).

1. The person taps Buy / Get access in the mini app. The server makes an order and a Stars invoice, and the app opens it inside Telegram.
2. Telegram asks the bot to approve the payment (`pre_checkout_query`). The bot only says yes for an open order that belongs to that person, with the exact amount, that can still be delivered.
3. Telegram takes the Stars and sends `successful_payment`. The slots are delivered at once: a pack adds slots to the agent, a slot purchase moves them from the agent to the master, an access payment activates the follower (one of the master's slots is used).
4. If a paid order cannot be delivered (for example the last slot was sold a second earlier, or the delivery itself fails), the Stars are refunded automatically.
5. If Telegram refuses a refund, the server tries again by itself every minute at first, then with longer pauses up to an hour, until Telegram accepts. The same goes for a payment that matches no order. The owner's page lists these read-only. There is no button to press.
6. A follower who starts to pay and does not finish leaves no request behind: it is removed when the order is cancelled or runs out of time.

While payments are on, nothing is done by hand: the owner cannot add slots, correct balances, or repair orders, and agents cannot send slots outside the app. (With `PAYMENTS=0` those manual tools come back, as before.)

Things to know:

- Payments need the bot to receive its updates, so keep `POLL_COMMANDS` on and run only one copy of the bot. Without `BOT_TOKEN` (or with `PAYMENTS=0`) payments are off.
- Stars are received by your bot, not by agents or masters, and a bot cannot pay Stars out to people. The owner's page shows how many Stars were collected for each agent and master. Paying out anyone's share is the one thing Stars cannot automate.
- Orders hold their slots for 30 minutes (`PAY_ORDER_MINUTES`). An expired order cannot be paid: Telegram is told no before it takes any Stars.
- Test with a small pack price first (for example `SLOT_PACK_STARS=100`), and check that your largest pack is accepted by Telegram before you go live.
- Backups from the old USDT version load fine; their unfinished USDT orders are dropped.
