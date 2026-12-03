# AVOID Sentinel

An agent that watches a holder's Solana meme tokens, writes sourced briefs, and
records each warning's fingerprint on Solana. Built for CoinGecko's Long Tail
hackathon (AI Agents track). Work in progress.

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

**MCP tools:** `brief_token`, `watch_tokens`, `check_watchlist`,
`list_warnings`, `verify_warning`.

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
