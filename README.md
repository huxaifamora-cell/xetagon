# Xetagon
Copy trading platform: Cockpit, Copy trading and Rank.

Deploy: push to a new repository, create a Render Blueprint, and set the variables in env.example.
Use a NEW Telegram bot token so it never clashes with SORK.

## Slots and Authorized Agents

Chain: platform, Authorized Agent, master, follower. A slot is a number in a ledger (`server/slots.js`), not a voucher.

- The owner (`ADMIN_IDS`) approves an Authorized Agent after the person contacts support, and credits slots when the agent's pack payment is confirmed (default $1,000 = 2,000 slots). In the app: Copy, Settings, Agents & slots.
- The agent sells slots to masters (Copy, Profile, Slots, Agent desk). The master pays the agent outside the app.
- A follower asks to copy a master and pays the master the access fee outside the app. The master taps Activate (Profile, Master profile, Pending followers), which uses 1 slot for good. Access lasts until the follower unfollows; the slot does not come back.
- The platform only keeps the ledger. The owner's own account (`ADMIN_IDS`) follows without a slot. `SLOTS_ENFORCED=0` switches the rule off. Settings are in `env.example`.
- Saved in the Telegram backup with the other copy trading data (set `STATE_CHAT_ID`), so balances survive a restart.

### Payments (USDT on TON, wallet to wallet)

With `PLATFORM_TON_ADDRESS` set, slots are paid for inside the app and nothing is held by the platform:

- An Authorized Agent buys a pack from the agent desk and pays USDT to the platform wallet. The slots are added by themselves when the payment is seen.
- A master buys slots from an agent in the Authorized Agents list and pays USDT to the agent's own wallet. The slots move by themselves.
- A follower taps Get access and pays the master's own wallet. They are activated by themselves and one of the master's slots is used.
- Each payment has an exact amount (the price plus a few millionths of a dollar that belong to that order only), which is how it is recognised. Orders hold their slots for 30 minutes; a late payment is still accepted for 24 hours.
- If the money arrived but the slots or the master's slot are gone, the payment is marked unfulfilled, both people are told, and you can retry or close it in Settings, Agents & slots. The seller refunds the buyer directly.
- Agents and masters add their own wallet in Profile, Slots, My wallet. Only the real USDT token on TON is accepted.
- Test on testnet with small amounts first (`TON_NETWORK=testnet`, `TON_USDT_MASTER` set to your test token).

