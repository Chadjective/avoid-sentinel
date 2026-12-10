# AVOID Sentinel

An agent that watches a holder's Solana meme tokens, writes sourced briefs, and
records each warning's fingerprint on Solana. Built for CoinGecko's Long Tail
hackathon (AI Agents track). Live: https://avoid-sentinel-production.up.railway.app/

Screenshots from the live site, 4 December 2026 (dark theme).

![A brief for a token: risk flags first, then every fact with a numbered receipt](docs/images/sentinel-brief.png)
*A brief for a token: risk flags first, then every fact with a numbered receipt.*

<img src="docs/images/sentinel-warnings.png" width="49%" alt="Every warning issued, each with its fingerprint recorded on Solana"> <img src="docs/images/sentinel-scorecard.png" width="49%" alt="The daily scorecard: what the price did 7 and 21 days after each warning">

*Left: every warning issued, each with its fingerprint recorded on Solana. Right: the daily scorecard: what the price did 7 and 21 days after each warning.*

## Built for this hackathon

A new project, entered in the **AI Agents** track only. All of the code in this repository was written for CoinGecko's Long Tail hackathon, starting on 3 December 2026 (see the commit history). [AVOID.NET](https://avoid.net), an existing crypto risk index, is used only as an outside data source (its public API for trust scores and dated events), the same way CoinGecko is. Nothing here changes it, and the only thing taken from it is its colour and font settings, copied into the shared style file (`avoid-theme.css`). It shares a small data library (`engine/`, written on 3 December) and the visual style with the other AVOID.NET family entries, each a separate product in a different track: AVOID Sentinel (AI Agents), Long Tail Ledger (Analytics), Wallet Hindsight (Consumer) and Repeat Winners (Trading).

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
npm run register-model -- <model.json>    # pre-register a warning model on Solana (--dry-run: hash only)
```

**What Sentinel checks.** Current facts (holders, top-10 share, developer
holding, price, liquidity), fixed risk flags (mint or freeze authority still
active, honeypot, AVOID.NET trust score of 30 or less, already collapsed), and
the measured warning signs from Long Tail Ledger's study of 3,826 Solana meme
tokens (`data/thresholds.json`), each shown with how often it caught past
collapses and how often it fired on healthy tokens.

**Model risk estimate (display only).** Each brief for a listed token also
shows the chance of a collapse (to 10% of peak) 7 to 21 days later from a
warning model built by Daniel, a data scientist on the team
(`data/sentinel-warning-model.json`, scored by `sentinel/src/warningModel.ts`):
150 gradient-boosted trees of depth 3 over three inputs taken from the price
history (price against SOL over 14 days, distance below the peak so far, age in
days). In Daniel's strictest test, on held-out tokens and a later period, it
caught 73.2% of collapses against 63.1% for the best single rule, at about
27.7% false alarms, and its probabilities were calibrated (held-out tokens scored at about 30%: 31% collapsed, 945 of 3,050). It can run low when collapses pick up across the market: about 30% scores collapsed 34% of the time in a later period, and in the early-2025 crash it said 15% where 25% collapsed. It never triggers a
warning. The model file's SHA-256 is registered on Solana as
`avoid-sentinel-model:v1:<name>:<sha256>` at startup, and the estimate is shown
only once that registration exists. Not scored for unlisted tokens, tokens
under 14 days old or tokens that have already collapsed. Note on the study's
false-alarm rates: they count only tokens that never collapsed; on Daniel's
held-out windows the peak rule fired on about 19% of weekly checks of tokens
that never collapsed and 32% of quiet weeks of tokens that collapsed later; live
you cannot tell them apart, so about 29% is the realistic false-alarm rate.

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

**Public scorecard (`#/scorecard`, `GET /api/scorecard`).** Sentinel grades
its own warnings in public, wrong ones included. For every issued warning: the
price change 7 and 21 days later and whether the token fell 50% or more at any
daily close within 21 days. Prices are CoinGecko on-chain daily candles (USD,
`/onchain/networks/solana/tokens/{mint}/ohlcv/day`, one call per watched token
per day), complete days only, each series with its receipt. The start point is
the close of the last full day before the warning (at most 3 days earlier, else
"no data"); a result says "too early" until its day has closed. An early fall is
shown but counted only once the 21 days are over, so early hits cannot inflate
the rate.

For comparison, the same rule runs from ordinary days: for every watched token,
every day of the last 180 days with a close and a complete 21-day window after
it, except days a warning started from, using the same price series. The two
rates are shown side by side with their counts and one plain sentence. Until at
least 30 warnings have a full 21-day result the scorecard says the sample is too
small to judge and shows the number; it never claims the warnings work. (Ordinary
days overlap, so they are not independent; the page says so.)

The scorecard is built once per UTC day (from 00:30 UTC, checked every 15 minutes),
saved in `SENTINEL_DATA_DIR/scorecards/<date>.json` as the exact canonical text
that was hashed, and recorded on Solana (see "Verifying records"). The saved file
holds only derived figures (percentages, counts, dates) and receipts, never raw
CoinGecko prices. Each date is recorded at most once across restarts: the
transaction is signed and its signature saved before it is sent, and after a
restart a saved signature is looked up on chain; it is re-sent only if its
blockhash expired without it landing. `SENTINEL_DISABLE_SCORECARD=1` turns this off.

**Pre-registered models.** A future warning model (a JSON file with a `name`)
is registered before use with `npm run register-model -- <model.json>`, run where
the server's data directory lives: the canonical file is kept in
`SENTINEL_DATA_DIR/models/` and its hash recorded on Solana. The scorecard lists
each registered model with the time its record was confirmed, and a model is
scored only on warnings issued after that. No model is registered yet.

**No warnings after a collapse (from 6 Dec 2026).** Once a token has collapsed
(on some day at or below 10% of its highest daily price so far), the measured
signs stop warning for it: the study measured only the run-up to a collapse, and
replays showed most warnings came after one. The brief still reports the collapse,
AVOID.NET events still warn, and the scorecard lists the change.

**Replay: would Sentinel have warned?** `/#/replay` (and `GET /api/replay?mint=`)
replays a token's whole daily price history one day at a time, using only what
was known on each day, the same price rules and the same quiet period as the live
agent (`applyQuietPeriod`). It marks every warning the agent would have sent and
checks each: did the price halve within 21 days? Next to it, how often the same
token halved within 21 days on ordinary days. It also gives the earliest warning
in the 30 days before the token's collapse (Ledger's definition: at or below 10%
of its highest daily price so far). The holder rule is left out (CoinGecko's
holder history reaches back 30 days), as are AVOID.NET events. If the token was in
Long Tail Ledger's study, which set the thresholds, the page says the replay is not
an independent test (`data/study-tokens.json`, mints and collapse days only). 10
replays per hour per visitor; results are cached for six hours.

**MCP tools (local, `npm run mcp`):** `brief_token`, `watch_tokens`, `unwatch_token`,
`check_watchlist`, `list_warnings` (optionally with price after),
`verify_warning`, `explain_rule` (also explains `repeat_winners_selling` and
`possible_insiders_selling`).

**Hosted MCP server, open to anyone.** The live server also speaks MCP over
HTTP at `https://avoid-sentinel-production.up.railway.app/mcp` (stateless
Streamable HTTP, POST only). In Claude, add it as a custom connector with that
URL; no sign-in. It offers `brief_token`, `watch_tokens`, `watchlist`,
`list_warnings`, `explain_rule` and `verify_warning`. Visitors can add tokens to
the shared watchlist, with caps so one person cannot fill it:

| Cap | Value |
|---|---|
| New or renewed tokens per person per UTC day | 3 |
| New visitor tokens per UTC day, everyone together | 20 |
| Visitor tokens watched at once | 100 |
| How long a visitor token is watched | 30 days (adding it again renews) |
| Tokens per request | 5 |

A token is added only if CoinGecko has on-chain data for it. "Person" means a
salted hash of the connecting IP address; the address itself is never stored,
and the day log keeps only the current day. Visitors cannot remove tokens or
touch the operator's list. Warnings for visitor tokens go to the same Telegram
channel and are recorded on Solana like any other. The same adding is available
as `POST /api/watch` with `{"mints": [...]}`, and `/api/health` shows today's
count.

## Telegram (optional)

**`/brief` by direct message.** With `TELEGRAM_BOT_TOKEN` set, the server also
answers direct messages by long polling (`getUpdates`, 50-second timeout):
`/brief <token address>` (or just the address) returns a short plain-text brief:
the verdict, what changed, risk flags, key facts, and links to the full brief
page and its receipts (`/api/brief?mint=`). `/start` and `/help` explain usage
and say it is not financial advice. The address is checked (base58, 32 to 44
characters) before any CoinGecko call; each Telegram user gets 5 briefs per hour
and all users together 60. In groups the bot answers only commands addressed to
it (`/brief@<bot username>`); channel posts and messages older than 15 minutes
are ignored. Message text, user ids and chat ids are never logged, and the token
is scrubbed from any error. If a webhook is set for the bot, or another process
polls it, Telegram answers 409 and the bot keeps retrying.
`SENTINEL_DISABLE_TELEGRAM_BOT=1` turns the bot off.

**Alerts to a chat.**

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

## Verifying records

All three memos are written with the SPL Memo program
(`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) by the wallet shown at
`/api/health`. "Canonical JSON" means: object keys sorted (by UTF-16 code
unit, JavaScript's default sort) at every level, no whitespace, array order
kept, fields whose value is `undefined` dropped, numbers and strings exactly as
`JSON.stringify` writes them. Re-serialising a parsed API response this way in
a browser gives the same text. Hashes are lowercase hex SHA-256 of the UTF-8 text.

| Record | Memo | What is hashed | Where to get it |
|---|---|---|---|
| Warning | `avoid-sentinel:v1:<mint>:<sha256>` | canonical JSON of the `warning` object | `GET /api/warnings/<sha256>` returns `{ fingerprint, warning, record, fingerprintMatches }`: hash canonical(`warning`). `GET /api/warnings/<sha256>?canonical=1` returns the exact hashed text. |
| Daily scorecard | `avoid-sentinel-scorecard:v1:<YYYY-MM-DD>:<sha256>` | the whole scorecard, canonical JSON | `GET /api/scorecard?date=YYYY-MM-DD` returns the exact hashed bytes (also in the `x-sha256` header). `GET /api/scorecard` gives the latest date, hash, memo, transaction and every earlier date. |
| Model registration | `avoid-sentinel-model:v1:<name>:<sha256>` | the model file, canonical JSON | `GET /api/models` lists them; `GET /api/models/<sha256>` returns the exact hashed text. |

To verify: fetch the JSON, compute the SHA-256 (of the body as served for the
`?date=`, `?canonical=1` and `/api/models/<sha256>` endpoints, or of the
canonical JSON of the parsed object), then open the transaction and check that
its memo carries the same hash. The block time shows the record existed then.
These endpoints and `/api/warnings` and `/api/health` send
`access-control-allow-origin: *` so a verify page on another site can read them;
the [AVOID.NET Verify page](https://long-tail-ledger-production.up.railway.app/#/verify)
does this in the browser.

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

## How we use CoinGecko

Every brief is built from CoinGecko's on-chain Solana data, fetched when you ask. The warning thresholds themselves come from Long Tail Ledger's study, which is built on CoinGecko's daily prices.

| CoinGecko endpoint | What it gives us |
|---|---|
| `/onchain/networks/solana/tokens/{token}/info` | Facts: holders, share held by the top 10 wallets, developer holding, GeckoTerminal score, mint and freeze authority. Also checks a token exists before it can be watched. |
| `/onchain/simple/networks/solana/token_price/{addresses}` | Price and 24-hour change. |
| `/onchain/networks/solana/tokens/{token}/pools` | Liquidity in the token's largest pool. |
| `/onchain/networks/solana/tokens/{token}/holders_chart` | Holder-count history: the holder warning sign and the change since Sentinel last looked. |
| `/onchain/networks/solana/tokens/{token}/top_traders` | The five largest sellers and buyers, with CoinGecko's labels. |
| `/coins/{id}/market_chart` | Daily price history of listed tokens and of SOL: the measured warning signs, the model risk estimate, replays and the scorecard. |
| `/onchain/networks/solana/tokens/{token}/ohlcv/day and /ohlcv/hour` | Price history of tokens that are not listed as coins; prices after each warning for the scorecard. |
| `/onchain/wallets/{wallet}/balances` | "Watch my wallet's tokens": which tokens a connected wallet holds. The address is not stored. |

- **Receipts.** Every figure links to the exact CoinGecko request, when it was made and the SHA-256 fingerprint of the response. API keys travel only in request headers, so receipts are safe to show.
- **Fresh data.** A response is reused for 1 minute to 12 hours depending on how fast that data changes, and never after 24 hours, as CoinGecko's API terms ask.
- **Nothing raw is published.** Raw CoinGecko responses are never committed to the repository or offered as downloads; only figures calculated from them are.

Data provided by [CoinGecko](https://www.coingecko.com/en/api).

## Data and attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api). Raw CoinGecko
responses are never committed to this repository; only derived results are
published.

## Licence

MIT
