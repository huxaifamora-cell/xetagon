// Settings come from environment variables (see .env.example).
import { CTRADER_DEFAULT, CTRADER_NAMES } from './symbols.js';
const e = process.env;

const pos = (v, d) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : d; };

export function loadConfig() {
  const supportUser = (e.SUPPORT_USERNAME || '').trim().replace(/^@/, '');
  return {
    botToken: e.BOT_TOKEN || '',
    // Render sets RENDER_EXTERNAL_URL for you, so WEBAPP_URL is optional there.
    webappUrl: (e.WEBAPP_URL || e.RENDER_EXTERNAL_URL || '').replace(/\/+$/, ''),
    // POLL_COMMANDS=0: do not listen for /start and /alerts_on commands. Alerts to groups and channels still work, and no
    // other copy of the bot can clash with this one.
    pollCommands: e.POLL_COMMANDS !== '0',
    port: Number(e.PORT || 8080),
    dbPath: e.DB_PATH || ':memory:',                         // default: in memory, no database or disk needed
    // Alert recipients that always receive alerts (comma separated Telegram user ids), even after a restart.
    alertChatIds: (e.ALERT_CHAT_IDS || '').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n !== 0),
    // Channels and groups that receive every alert: @channelname or numeric ids (-100...). The bot must be added there (admin in a channel).
    // Several are allowed, comma separated. ALERT_CHANNEL is the older name and still works.
    alertChats: (e.ALERT_CHATS || e.ALERT_CHANNEL || '').split(',').map((x) => x.trim()).filter(Boolean),
    // Which alerts groups and channels receive. Market structure (S) and order flow (O) are left out on purpose.
    chatConcepts: (e.ALERT_CHAT_CONCEPTS || 'R,K,QML,ADV').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean),
    // ALERT_DMS=0: never send alerts as private messages from the bot. Only ALERT_CHATS get them.
    dmAlerts: e.ALERT_DMS !== '0',
    // Direct link of the mini app (from BotFather /newapp), e.g. https://t.me/your_bot/app. Makes the alert button open the
    // mini app inside a group or channel, straight on the symbol. Without it the button opens the plain web address.
    miniAppLink: (e.MINIAPP_LINK || '').trim().replace(/\/+$/, ''),
    // Links for the app's Community tab (t.me addresses of your Telegram group and channel). A link left empty is not shown.
    // The older names BARRACKS_GROUP_URL and BARRACKS_CHANNEL_URL still work if the new ones are not set.
    groupUrl: (e.TELEGRAM_GROUP_URL || e.BARRACKS_GROUP_URL || '').trim(),
    channelUrl: (e.TELEGRAM_CHANNEL_URL || e.BARRACKS_CHANNEL_URL || '').trim(),
    // Slots (server/slots.js): a follower can copy a master only after the master activates them with one slot. SLOTS_ENFORCED=0 turns the rule off (anyone can follow, as before).
    // Everything is bought with Telegram Stars, inside the bot (server/payments.js). Authorized Agents buy slots from the platform in packs (SLOT_PACK_STARS buys SLOT_PACK_SLOTS slots,
    // default 50,000 Stars = 2,000 slots, so 25 Stars a slot), masters buy slots from an agent (SLOT_MASTER_STARS a slot) and followers pay SLOT_FOLLOWER_STARS once for access.
    slotsEnforced: e.SLOTS_ENFORCED !== '0',
    slotPackStars: Math.floor(pos(e.SLOT_PACK_STARS, 50000)),
    slotPackSlots: Math.max(2000, Math.floor(pos(e.SLOT_PACK_SLOTS, 2000))),     // never below 2,000: agents buy in bulk only
    slotMasterStars: Math.floor(pos(e.SLOT_MASTER_STARS, 125)),
    slotFollowerStars: Math.floor(pos(e.SLOT_FOLLOWER_STARS, 250)),
    // Payments are automatic and need no setup beyond the bot token: Telegram Stars are charged inside Telegram and the slots are delivered the moment Telegram confirms the payment.
    // PAYMENTS=0 switches them off.
    paymentsEnabled: e.PAYMENTS !== '0',
    // Automatic TON payouts to agents and masters (payouts.js). Switched on by PAYOUT_MNEMONIC, the 24 words of a wallet made for payouts only.
    payoutMnemonic: (e.PAYOUT_MNEMONIC || '').trim().split(/\s+/).filter(Boolean).join(' '),
    payoutWallet: e.PAYOUT_WALLET === 'v4r2' ? 'v4r2' : 'v5r1',
    tonNetwork: e.TON_NETWORK === 'testnet' ? 'testnet' : 'mainnet',
    tonEndpoint: (e.TON_ENDPOINT || '').trim(),
    tonApiKey: (e.TON_API_KEY || '').trim(),
    tonUsdFixed: Number(e.TON_USD_PRICE) > 0 ? Number(e.TON_USD_PRICE) : 0,                      // optional fixed price; empty = read it live from two sources
    starUsd: pos(e.STAR_USD, 0.013),                                                              // what Telegram pays you for one Star
    payoutDelayDays: Number.isFinite(Number(e.PAYOUT_DELAY_DAYS)) && e.PAYOUT_DELAY_DAYS !== undefined && e.PAYOUT_DELAY_DAYS !== '' ? Math.max(0, Math.floor(Number(e.PAYOUT_DELAY_DAYS))) : 7,
    payoutMinStars: Math.max(1, Math.floor(pos(e.PAYOUT_MIN_STARS, 500))),
    payoutDailyMaxStars: Math.max(1, Math.floor(pos(e.PAYOUT_DAILY_MAX_STARS, 500000))),
    payoutCheckMinutes: Math.max(5, Math.floor(pos(e.PAYOUT_CHECK_MINUTES, 60))),
    payoutBackfill: e.PAYOUT_BACKFILL === '1',
    payOrderMinutes: Math.max(5, Math.floor(pos(e.PAY_ORDER_MINUTES, 30))),
    // Where people go to ask for Authorized Agent approval: SUPPORT_URL (a t.me or https link), or SUPPORT_USERNAME (a Telegram username), else your Telegram group link.
    supportUrl: /^https:\/\/[^\s"'<>]+$/.test((e.SUPPORT_URL || '').trim()) ? (e.SUPPORT_URL || '').trim() : /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(supportUser) ? `https://t.me/${supportUser}` : (e.TELEGRAM_GROUP_URL || e.BARRACKS_GROUP_URL || '').trim(),
    // Social pages shown as icons under the Telegram tags on the Community page (full https addresses). A link left empty is not shown.
    socialFacebookUrl: (e.SOCIAL_FACEBOOK_URL || '').trim(),
    socialXUrl: (e.SOCIAL_X_URL || '').trim(),
    socialTiktokUrl: (e.SOCIAL_TIKTOK_URL || '').trim(),
    socialYoutubeUrl: (e.SOCIAL_YOUTUBE_URL || '').trim(),
    // The community group where members get their rank as a tag next to their name: @groupname or the numeric id (-100...).
    // If left out, it is taken from TELEGRAM_GROUP_URL when that is a public https://t.me/groupname link. The bot must be an admin with the "manage tags" right.
    rankGroup: (e.RANK_GROUP_ID || (/^https:\/\/t\.me\/([A-Za-z][A-Za-z0-9_]{3,})\/?$/.exec((e.TELEGRAM_GROUP_URL || e.BARRACKS_GROUP_URL || '').trim()) || [])[1] && '@' + /^https:\/\/t\.me\/([A-Za-z][A-Za-z0-9_]{3,})\/?$/.exec((e.TELEGRAM_GROUP_URL || e.BARRACKS_GROUP_URL || '').trim())[1] || '').trim(),
    // Telegram chat (usually your own user id) where the bot keeps its pinned user backup. Empty = no backup.
    stateChatId: (e.STATE_CHAT_ID || '').trim(),
    // Keep-alive: ping our own public URL every N minutes so a free Web Service does not spin down. 0 = off.
    keepAliveMinutes: e.KEEP_ALIVE === '1' || e.KEEP_ALIVE === 'true' ? Number(e.KEEP_ALIVE_MINUTES || 10) : 0,
    derivUrls: (e.DERIV_WS_URLS ||
      'wss://api.derivws.com/trading/v1/options/ws/public,wss://ws.derivws.com/websockets/v3?app_id={app_id}')
      .split(',').filter(Boolean),
    derivAppId: e.DERIV_APP_ID || '1089',
    requireAuth: e.DEV_ALLOW_NO_AUTH !== '1',
    pollSeconds: Number(e.POLL_SECONDS || 20),
    // SMC indicator (market structure, BOS, CHoCH, inducement, liquidity sweeps drawn on the chart from the live Deriv WebSocket). SMC=0 turns it off.
    smc: e.SMC !== '0',
    smcSwingLen: Number(e.SMC_SWING_LEN || 3),                // candles each side of a major swing
    smcEarlySwingLen: e.SMC_EARLY_SWING_LEN === undefined || e.SMC_EARLY_SWING_LEN === '' ? 2 : Number(e.SMC_EARLY_SWING_LEN),   // early swing fallback (0 = off)
    smcInternalLen: Number(e.SMC_INTERNAL_LEN || 2),          // candles each side of a minor swing (inducement)
    smcTimeframes: (e.SMC_TIMEFRAMES || 'm5,h1,h4').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean),
    smcAlerts: e.SMC !== '0' && e.SMC_ALERTS !== '0',          // run reclamation / key level / QML ... on the SMC order flow (IDM / DISR) and send those alerts too, tagged SMC. SMC_ALERTS=0 turns them off
    smcOnly: e.NON_SMC_ALERTS !== '1',                        // Telegram gets SMC-based alerts only (default). NON_SMC_ALERTS=1 brings back the bot's own non-SMC SORK alerts
    smcAlertChats: e.SMC_ALERT_CHATS === '1',                 // also post SMC alerts to the alert groups / channels (default: private messages only, so the groups do not get every alert twice)
    // "Link Deriv" test (see derivlink.js). Register an OAuth app at developers.deriv.com; the redirect address must match exactly.
    derivOauthClientId: (e.DERIV_OAUTH_CLIENT_ID || '').trim(),
    derivOauthRedirect: (e.DERIV_OAUTH_REDIRECT || ((e.WEBAPP_URL || e.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '') && (e.WEBAPP_URL || e.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '') + '/link/callback') || '').trim(),
    derivLinkKey: (e.DERIV_LINK_KEY || '').trim(),                  // long random secret (32+ characters) that encrypts the login tokens
    derivOauthScope: (e.DERIV_OAUTH_SCOPE || 'trade payment').trim(),
    // "Link cTrader" (cTrader Open API). Register an app at openapi.ctrader.com/apps; its redirect must match CTRADER_REDIRECT exactly.
    ctraderClientId: (e.CTRADER_CLIENT_ID || '').trim(),
    ctraderClientSecret: (e.CTRADER_CLIENT_SECRET || '').trim(),
    ctraderRedirect: (e.CTRADER_REDIRECT || ((e.WEBAPP_URL || e.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '') && (e.WEBAPP_URL || e.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '') + '/ctrader/callback') || '').trim(),
    ctraderKey: (e.CTRADER_LINK_KEY || e.DERIV_LINK_KEY || '').trim(),          // 32+ random characters; may be the same as DERIV_LINK_KEY
    ctraderScope: 'trading',   // fixed: everyone links with the trading permission
    // Copy trading engine switch: off (default) = nothing is copied, demo = copies go to demo accounts only, live = live accounts too.
    copyEngine: ['off', 'demo', 'live'].includes((e.COPY_ENGINE || '').trim().toLowerCase()) ? (e.COPY_ENGINE || '').trim().toLowerCase() : 'off',
    // Copy trading: Telegram ids that may open the admin page (Copy, Me) and skip the demo-first rule; and how many closed copies on a demo account a person needs before
    // they can switch a follow to live (0 = no rule).
    adminIds: (e.ADMIN_IDS || '').split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n !== 0),
    adminPasswordReset: (e.ADMIN_PASSWORD_RESET || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0),   // ids whose Admin password is cleared at startup
    copyDemoFirst: Number.isInteger(Number(e.COPY_DEMO_FIRST)) && e.COPY_DEMO_FIRST !== undefined && e.COPY_DEMO_FIRST !== '' && Number(e.COPY_DEMO_FIRST) >= 0 ? Number(e.COPY_DEMO_FIRST) : 3,
    // Cockpit (Terminal > Cockpit): trading from the app on the person's own linked cTrader account.
    // STATION_MODE: off = no orders, demo (default) = demo accounts only, live = live accounts too.
    stationMode: ['off', 'demo', 'live'].includes((e.STATION_MODE || '').trim().toLowerCase()) ? (e.STATION_MODE || '').trim().toLowerCase() : 'demo',
    trailGuardMs: Number(e.TRAIL_GUARD_MS) >= 1000 ? Number(e.TRAIL_GUARD_MS) : 3000,                       // how often the server checks trailing stop loss / take profit guards (ms)
    stationWatchMs: Number(e.STATION_WATCH_MS) >= 1000 ? Number(e.STATION_WATCH_MS) : 3000,                // how often the server checks price alerts / drawing tools of Cockpit instruments with no Deriv match against the cTrader price (ms)
    // cTrader price source: these symbols take their candles from cTrader instead of Deriv. Needs CTRADER_CLIENT_ID / CTRADER_CLIENT_SECRET and one access token:
    // CTRADER_DATA_TOKEN, or the linked cTrader login of CTRADER_DATA_USER (a Telegram id; default: the first ADMIN_IDS entry).
    ctraderSymbols: CTRADER_DEFAULT,                                                     // fixed in symbols.js, no environment variable
    ctraderDataToken: (e.CTRADER_DATA_TOKEN || '').trim(),
    ctraderDataUser: Number.isInteger(Number(e.CTRADER_DATA_USER)) && Number(e.CTRADER_DATA_USER) !== 0 ? Number(e.CTRADER_DATA_USER) : 0,
    ctraderDataAccount: (e.CTRADER_DATA_ACCOUNT || '').trim(),                              // ctidTraderAccountId of the account that supplies prices (default: the first account of the login)
    ctraderDataEnv: (e.CTRADER_DATA_ENV || '').trim().toLowerCase() === 'live' ? 'live' : 'demo',
    ctraderSymbolMap: { ...CTRADER_NAMES },                                              // cTrader names that differ from the watchlist name: CTRADER_NAMES in symbols.js
    smcPinned: (e.SMC_SYMBOLS || '').split(',').map((x) => x.trim()).filter(Boolean),    // symbol ids (V75, V100s ...) that are always watched, even with nobody on the chart
  };
}
