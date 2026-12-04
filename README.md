# READY SWAP

A GIWA Testnet decentralized exchange interface powered by Ammora SDK.

> Testnet only. This project is experimental and must not be used with mainnet funds.

## Product scope

- Token swap with wallet-confirmed transactions
- Liquidity pools and add/remove liquidity
- Market and pool discovery
- Portfolio and transaction history
- GIWA Testnet network guard

## Safety principles

- Never silently switch networks.
- Never request or store seed phrases or private keys.
- Never submit a transaction without an explicit wallet confirmation.
- Display quotes, fees, slippage, route, and transaction status before/after signing.
- Disable transaction actions when chain ID is not the configured GIWA Testnet chain.

## Development status

Initial repository setup. Ammora SDK package names, exported APIs, contract addresses, and deployment compatibility must be verified against the official documentation before enabling on-chain actions.
