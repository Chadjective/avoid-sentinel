# AVOID Sentinel

An agent that watches a holder's Solana meme tokens, writes sourced briefs, and
records each warning's fingerprint on Solana. Built for CoinGecko's Long Tail
hackathon (AI Agents track). Work in progress.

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
