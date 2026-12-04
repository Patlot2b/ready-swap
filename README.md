# READY SWAP

A standalone decentralized exchange interface for **GIWA Sepolia Testnet**, using the pinned **Ammora SDK 0.3.9**.

> **Testnet only.** This is an early development scaffold. Swap and liquidity transactions are intentionally disabled until the exact Ammora deployment profile, pool model, SDK calls, approvals and on-chain verification have been qualified.

## Current implementation

- Dark, responsive DEX interface with Swap, Pools, Markets and Portfolio sections.
- EIP-1193 wallet connection (injected EVM wallets).
- Read-only native ETH balance display on GIWA Testnet.
- Read-only ALMM pool inspector: verifies the pool against the selected GIWA factory and reads the pair, bin step, active bin, current fee and status.
- Read-only ALMM factory market discovery by canonical token pair and bin step, plus exact-input quotes in both directions with estimated output, slippage minimum and any unfilled input.
- Documented Ammora model boundaries: ALMM bin pools, ARL range liquidity, and separate read-only routing checks.
- GIWA Testnet chain guard (chain ID 91342); write actions are blocked on other chains.
- Slippage setting UI and transaction-safety messaging.
- Ammora SDK dependency pinned to 0.3.9.
- GitHub Actions workflow for typecheck and production build.

## Important integration boundary

The connected wallet balance and ALMM pool inspector are read-only; no transaction is sent by these features. Market discovery checks a supplied token pair and bin step against the selected factory; it is not a global market index. Quotes require a verified pool and do not prove that a trade can be fully filled. Partial-fill quotes are explicitly flagged and are not executable. Installing Ammora SDK does not automatically provide a universal DEX router or enable every route. The official SDK status guide distinguishes SDK exports from live deployment qualification; some ARL/aggregation paths require reviewed profiles and are not enabled by installation alone. See [Ammora integration notes](docs/ammora-integration.md) before implementing writes.

## GIWA Testnet

- Network: GIWA Sepolia
- Chain ID: `91342`
- RPC: `https://sepolia-rpc.giwa.io` (public, rate-limited; development only)
- Explorer: `https://sepolia-explorer.giwa.io`
- Native currency: ETH

Use official network details from [GIWA documentation](https://docs.giwa.io/giwa-chain/en/get-started/connect-to-giwa).

## Development

Requires Node.js 24.

```bash
npm install
npm run dev
npm run typecheck
npm run build
```

## Safety principles

- Never silently switch networks.
- Never request or store seed phrases or private keys.
- Never submit a transaction without explicit wallet confirmation.
- Display quote, route, spender, approval, slippage, minimum output, deadline and fees before signing.
- Use raw integer amounts (`bigint`) for on-chain calculations.
- Verify deployment generation, contract runtime, token addresses and decimals before enabling actions.
- Reconcile transaction hash, receipt, nonce and canonical block before retrying an uncertain transaction.

## Project structure

- `src/App.tsx` — application shell and wallet/network guard
- `src/styles.css` — responsive UI
- `docs/architecture.md` — application architecture and release gates
- `docs/ammora-integration.md` — verified SDK scope and integration sequence

No mainnet configuration or mainnet transaction support is in scope.
