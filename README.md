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
