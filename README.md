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
- Stars are received by your bot, not by agents or masters, and a bot cannot pay Stars out to people. So what each seller earned is kept in a ledger and paid out in TON, automatically (next section).

### Owner settings

Most business rules and switches can be changed by the owner on the owner page (Copy, Settings, Owner settings), with no restart. A change is applied at once, saved in the Telegram backup, and listed under Recent changes. Every setting starts at the value from Render; "Reset to Render" goes back to it. A setting that moves money or places trades asks for a confirmation first.

- **Emergency switches:** pause new Stars payments (payments already open still go through), pause TON payouts (earnings keep adding up; a batch already sent is still confirmed), copy trading off / demo / live, Cockpit trading off / demo / live.
- **Payout rules:** days before a sale is paid out (applies to new sales), smallest payout, most paid out in 24 hours, what a Star is worth, a fixed TON price (0 = read it live).
- **Slot rules:** whether followers need a slot, how long an unpaid order stays open, slots in one pack (never below 2,000; an open pack order keeps the size it was made with).
- **Links:** Telegram group and channel, Facebook, X, TikTok, YouTube, the mini app link, the support link or username.
- **Alerts and trading rules:** alerts as private messages, the bot's own non-SMC alerts, demo copies needed before going live.

What stays in Render, on purpose: secrets (`BOT_TOKEN`, `PAYOUT_MNEMONIC`, `TON_API_KEY`, the cTrader and Deriv keys), startup settings (`PORT`, `WEBAPP_URL`, `DB_PATH`, `STATE_CHAT_ID`, `KEEP_ALIVE`, `POLL_COMMANDS`, `ADMIN_IDS`), and settings that depend on others (`PAYOUT_WALLET`, `TON_NETWORK`, `DEV_ALLOW_NO_AUTH`). `PAYMENTS=0` still switches Stars payments off for good (manual mode); the owner page only pauses them. Settings saved on the owner page need the Telegram backup (`STATE_CHAT_ID`) to survive a restart.

### Setting the prices

The owner sets the three prices on the owner page (Copy, Slots, Agents & slots, Slot prices): what an agent pays you for a pack, what a master pays an agent for one slot, and what a follower pays a master for access. Saving applies at once to new orders; an order that is already open keeps the price it was made with. The page shows what an agent and a master earn on each slot at those prices, and warns if either would lose money. Prices saved there are kept with the Telegram backup and replace the starting values from `SLOT_PACK_STARS`, `SLOT_MASTER_STARS` and `SLOT_FOLLOWER_STARS`, which only matter until the first save. The pack size (`SLOT_PACK_SLOTS`, never below 2,000) is still set in Render.

### Automatic TON payouts to agents and masters

Sellers get 100% of what was collected for them, no platform fee: an agent earns the Stars of every slots order, a master earns the Stars of every follower's access fee. A pack bought from the platform earns nobody anything.

1. Every paid order becomes earnings that mature after `PAYOUT_DELAY_DAYS` (default 7).
2. Under Copy, Slots, My earnings the seller pastes their own TON wallet address. It is checked (including its checksum) and becomes active 24 hours later, so a stolen login cannot redirect a payout at once. A change keeps paying the old address until then. The person gets a message about every change.
3. Every hour (`PAYOUT_CHECK_MINUTES`) everyone with at least `PAYOUT_MIN_STARS` (default 500) matured and an active wallet is paid in one batched TON transaction. TON amount = Stars x `STAR_USD` (0.013, what Telegram pays you) / the TON price, read from two public sources that must agree within 5% (or a fixed `TON_USD_PRICE`). If the price cannot be read safely, nothing is paid that hour and you get a message.
4. The only step that is still yours: Telegram lets only you, with your own Two-Step Verification password, withdraw Stars to TON (Fragment, at least 1,000 Stars, up to 21 days of waiting). Do that now and then and send the TON to the payout wallet. Sellers are paid after 7 days, not 21, so the payout wallet needs a float; the owner page shows the wallet, its balance, what is ready and what is maturing, and the bot messages you when the wallet runs low.

Setting it up:
- Run `npm install`, then `npm run payout-wallet` on your own computer. It prints 24 secret words and the wallet address.
- In Render set `PAYOUT_MNEMONIC` to those 24 words (never put them in the code or in git), and `STATE_CHAT_ID` must be set too (the saved state is what keeps a payout from ever being sent twice; without it sending stays off). Send the first TON to the printed address. Use this wallet for payouts only.
- Optional: `TON_API_KEY` (a free toncenter.com key, avoids rate limits), `PAYOUT_DAILY_MAX_STARS` (default 500,000 a day, a limit that protects you if something goes wrong), `PAYOUT_WALLET=v4r2` if you prefer that wallet type (it carries 4 payouts per transaction; batches follow automatically), `TON_NETWORK=testnet` to try it with test coins first.
- Sales made before this update are not paid unless you set `PAYOUT_BACKFILL=1` once; it credits the paid orders the server still remembers, each only once.

How it stays safe: the "sending" record is saved to the Telegram backup before anything is sent (if that fails, nothing is sent); the wallet's sequence number makes a batch impossible to apply twice and a restart reconciles against it; payouts stop if the wallet is short, the daily limit is reached or the price looks wrong, and resume by themselves. Keep only a few days of payouts in the wallet: anyone with the 24 words can take what is in it.
- Orders hold their slots for 30 minutes (`PAY_ORDER_MINUTES`). An expired order cannot be paid: Telegram is told no before it takes any Stars.
- Test with a small pack price first (for example `SLOT_PACK_STARS=100`), and check that your largest pack is accepted by Telegram before you go live.
- Backups from the old USDT version load fine; their unfinished USDT orders are dropped.
