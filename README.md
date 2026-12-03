# AVOID Sentinel

An agent that watches a holder's Solana meme tokens, writes sourced briefs, and
records each warning's fingerprint on Solana. Built for CoinGecko's Long Tail
hackathon (AI Agents track). Live: https://avoid-sentinel-production.up.railway.app/

## Using Sentinel

```bash
npm install
cp .env.example .env                      # add COINGECKO_PRO_API_KEY
npm run brief -- <token address>          # a brief, every figure with its receipt
npm run watch -- add <token address...>   # watch tokens
npm run watch -- check                    # check them now; new warnings are saved
npm run watch -- check --record           # ...and recorded on Solana (needs a wallet)
npm run sentinel -- verify <warning.json> <signature>
npm run mcp                               # run as an MCP server (stdio)
```

**What Sentinel checks.** Current facts (holders, top-10 share, developer
holding, price, liquidity), fixed risk flags (mint or freeze authority still
active, honeypot, AVOID.NET trust score of 30 or less, already collapsed), and
the measured warning signs from Long Tail Ledger's study of 3,826 Solana meme
tokens (`data/thresholds.json`), each shown with how often it caught past
collapses and how often it fired on healthy tokens.

**Warnings on Solana.** Each warning's fingerprint (SHA-256 of the warning) is
written to Solana with SPL Memo as `avoid-sentinel:v1:<mint>:<fingerprint>`.
Anyone with the warning can recompute the fingerprint and check the transaction,
proving the warning existed at that time.

**Largest sellers and buyers.** Each brief lists the five wallets with the
most sold and the five with the most bought in the token, as CoinGecko totals
them (`top_traders`, sorted `total_sell_usd_desc` and `total_buy_usd_desc`),
with CoinGecko's label and type where it has one, a shortened address linking
to Repeat Winners, and a receipt. A listing says nothing about who owns a
wallet or why it traded.

**Warnings say what changed.** For example: "Holder count fell 0.90% over 14
days, from 1,337 on 2026-11-19 to 1,325 on 2026-12-03 (study threshold
−0.87%)". Extra decimals are shown whenever the figure and the threshold would
otherwise print the same.

**Quiet period.** The same rule does not warn again for the same token within
24 hours unless it gets worse (by half its threshold, at most 5 percentage
points), and a sign that stays on is not repeated. Each AVOID.NET event warns
once.

**Change since the last check.** Sentinel keeps each token's holders, top-10
share, largest-pool liquidity, developer share and price for up to 24 hours,
and the next brief shows what moved. Three rules the study had no data for
(liquidity pulled, supply concentrating, developer wallet's share falling)
appear as "watch" items labelled "not measured by the study"; they never
trigger a warning or a Solana record on their own.

**Repeat winners in this token.** Each brief asks the sister product
[Repeat Winners](https://repeat-winners-production.up.railway.app/)
(`GET /api/token/<mint>`) which wallets on its list (wallets that won on several
Solana meme tokens) hold or recently traded the token, how much each bought or
sold over the last 24 hours and 7 days, and whether any carry its automatic
"possible insider" marker. Two watch items, labelled "not measured by the
study" like the ones above, can come from it: "Repeat winners selling" and
"Possible insiders selling" (a wallet sold at least $10 more than it bought over
7 days; smaller amounts are treated as dust). They never trigger a warning or a
Solana record on their own. Every figure carries a receipt of the Repeat Winners
response (URL, fetch time, SHA-256) and of the CoinGecko wallet-trades response
behind it, and links to the token on Repeat Winners. The request times out after
4 seconds and is kept in memory for 10 minutes (2 minutes after a failure); if
the service is down or slow the brief says "Repeat Winners not available" and
carries on. `REPEAT_WINNERS_URL` changes the address (default: the production
URL). The same section appears in the text brief and the MCP `brief_token`
answer. The scheduled watchlist check does not call it.

**Price after each warning.** The public warnings page shows the token's price
change since each warning, in dollars and against SOL, from the last hourly
close before the warning (CoinGecko on-chain hourly candles for the token,
CoinGecko's hourly SOL prices), recomputed at most hourly (`/api/outcomes`).

**Watchlist hand-off.** `#/watch?add=<mint1>,<mint2>` adds those tokens to the
browser watchlist (invalid addresses are skipped) and then removes the
parameter from the address bar. Wallet Hindsight links here.

**MCP tools:** `brief_token`, `watch_tokens`, `unwatch_token`,
`check_watchlist`, `list_warnings` (optionally with price after),
`verify_warning`, `explain_rule` (also explains `repeat_winners_selling` and
`possible_insiders_selling`).

## Telegram alerts (optional)

When both `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are set, the server's
scheduled check (and `npm run watch -- check --record`) posts each new warning
to that chat: the reasons, a link to the brief on Sentinel and the Solana
transaction. With either unset, nothing is sent. The bot token is never logged.

1. In Telegram, open a chat with **@BotFather**, send `/newbot`, pick a name and
   a username ending in `bot`. BotFather replies with the bot token.
2. Add the bot to the group or channel that should get alerts (for a channel,
   make it an administrator allowed to post). For alerts to yourself, send the
   bot any message.
3. Find the chat id: send a message in that chat, then open
   `https://api.telegram.org/bot<token>/getUpdates` in a browser and read
   `result[].message.chat.id` (or `channel_post.chat.id`). Group and channel ids
   start with `-`.
4. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in the hosting settings (never
   in the repository). `SENTINEL_SITE_URL` changes the brief link if Sentinel is
   hosted somewhere else.

## Shared data engine (`engine/`)

Every product in this family (Sentinel, Long Tail Ledger, Wallet Hindsight,
Repeat Winners) reads data through this engine:

- **Clients** for the CoinGecko Pro API (on-chain Solana endpoints and listed
  coins) and the public AVOID.NET API.
- **Receipts**: every figure carries the request URL, fetch time and SHA-256 of
  the response it came from, plus the JSON path to the value. API keys travel
  only in headers, so receipts are always safe to show.
- **Cache**: git-ignored, and nothing older than 24 hours is ever served.
- **Analysis**: daily series, lifecycle (peak, collapse), and an event study
  (token move minus SOL's move over 1, 7 and 30 days; medians; groups under 5
  shown case by case).

```bash
npm install
cp .env.example .env        # add COINGECKO_PRO_API_KEY
npm test                    # unit tests (synthetic data only)
npm run check-tokens        # live check: facts for 5 tokens traced to receipts
```

## Data and attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api). Raw CoinGecko
responses are never committed to this repository; only derived results are
published.

## Licence

MIT
