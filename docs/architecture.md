# READY SWAP architecture

## Scope

READY SWAP is a standalone DEX application, separate from READY LAUNCHPAD. The first target is GIWA Testnet only.

## Application layers

1. UI: Swap, Pools, Markets, Portfolio, Activity.
2. Wallet: EIP-1193 wallet connection, account and chain detection.
3. Ammora adapter: isolated SDK integration for quotes, routes, pool reads, liquidity actions and transaction preparation.
4. GIWA Testnet: wallet-signed transactions and on-chain settlement.

## Integration gate

Before enabling an Ammora operation, verify the official SDK package name, supported version, exported methods, GIWA Testnet compatibility, deployed contract addresses, token decimals, and required approvals. Do not guess contract addresses or ABI signatures.

## Testnet guard

- Expected chain ID: 91342 (GIWA Testnet; confirm against current official network documentation before release).
- Read-only browsing may remain available on unsupported chains.
- Swap and liquidity write actions must remain disabled unless the connected wallet reports the expected chain ID.
- Network switching must be user-initiated and clearly explained.
- A quote is not a transaction. Show the final route, minimum received/slippage, network fee and spender before wallet confirmation.
- Never collect private keys or seed phrases.

## Ammora model selection

- ALC is the launch-curve/issuance surface, not the default general DEX pool.
- ALMM is bin-based liquidity with its own pool and position lifecycle.
- ARL is range/concentrated or compounding liquidity and is the closest model to a Uniswap-style LP experience.
- Ammora route quotes are a separate read-only path; a quote or catalog export is not proof that a pool is registered, active, or executable.

READY SWAP's first integration candidate is ALMM because the public SDK documents quote/swap and add/remove-liquidity flows for ALMM pools. This is a bin-based AMM model, not a claim that it is mathematically identical to Uniswap v3. ARL concentrated liquidity remains a later option only after its exact live pool/deployment and execution profile are verified; the current SDK status notes no default ARL V5 route activation. READY SWAP will not mix ALMM and ARL pool IDs, positions, or deployment generations. The first live integration must be based on one explicitly verified GIWA test pool and its exact SDK client.

## DEX features

### Swap

Token selection, amount entry, quote refresh, route/price impact display, slippage setting, approval flow where required, wallet confirmation and transaction status.

### Liquidity

Pool discovery, pool details, add liquidity, remove liquidity, LP position display. Enable only for pool types and methods confirmed in Ammora documentation.

### Markets and activity

Token/pair discovery, price and volume only where a trustworthy indexer or supported data source exists, plus transaction history from a verified source.

## Release gates

1. SDK/API and contract verification.
2. Read-only integration and typecheck.
3. Testnet wallet connection and chain guard tests.
4. Quote simulation and approval review.
5. Small-value testnet swap and liquidity tests.
6. CI/build and deployment verification.

No mainnet configuration or mainnet transaction support is in scope.
