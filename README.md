# READY SWAP

A standalone decentralized exchange interface for **GIWA Sepolia Testnet**, using the pinned **Ammora SDK 0.3.9**.

> **Testnet only.** The app now includes an ALMM exact-input swap planning and wallet-signing path for an already verified pool. It remains dependent on a real, policy-eligible pool and must be tested with a small GIWA Sepolia amount before being treated as production-ready. Liquidity writes remain outside the current frontend.

## Current implementation

- Dark, responsive DEX interface with Swap, Pools, Markets and Portfolio sections.
- Wallet picker modal with EIP-6963 wallet discovery, legacy injected wallets (MetaMask, OKX, Rabby, …), and WalletConnect v2 QR connections; last wallet choice is restored silently, and connecting switches/adds GIWA Sepolia automatically.
- Read-only native ETH balance display on GIWA Testnet.
- ALMM pool inspector: verifies factory membership and reads the pair, bin step, active bin, current fee and status.
- ALMM pool creation from the Pools page using `ALMMFactoryClient.planCreatePool`, with ERC-20 bytecode checks, canonical token ordering, fresh preflight, wallet-side simulation, explicit wallet confirmation, receipt verification and factory-membership confirmation.
- Initial balanced ALMM liquidity position creation using `ALMMClient.planCreateStrategyPosition`, exact SDK approval requirements, active-bin range selection, wallet simulation/signing and position-manager NFT mint reconciliation.
- Add liquidity to an existing ALMM position NFT using `ALMMClient.getPositionContext` and `planAddLiquidityByWeight`, with on-chain NFT ownership verification, existing-bin-range weights (maximum 64 bins), exact approvals, simulation and receipt confirmation.
- ALMM factory market discovery by canonical token pair and bin step; verifies ERC-20 bytecode, symbol and decimals before factory preflight.
- Exact-input swap planning for a verified ALMM pool, exact approval requirements, slippage floor, wallet-side simulation, wallet signing and receipt status reconciliation.
- Documented Ammora model boundaries: ALMM bin pools, ARL range liquidity, and separate read-only routing checks.
- GIWA Testnet chain guard (chain ID 91342); write actions are blocked on other chains.
- Slippage setting UI and transaction-safety messaging.
- Ammora SDK dependency pinned to 0.3.9.
- GitHub Actions workflow for typecheck and production build.

## Wallet connection

Clicking **Connect wallet** opens a picker:

- **Browser wallets** are discovered via EIP-6963 (with legacy injected-provider fallback) and listed with their own icon and name.
- **WalletConnect** connects a mobile wallet by QR code. It needs a free project ID: create a project at [cloud.reown.com](https://cloud.reown.com), copy the Project ID, and set `VITE_WALLETCONNECT_PROJECT_ID` in `.env` locally or in the Vercel project's environment variables, then redeploy. The project ID is a public client identifier, not a secret. Without it, the WalletConnect option stays visible but explains that setup is required; injected wallets keep working.
- On connect, the app requests accounts, then switches the wallet to GIWA Sepolia (chain ID 91342), adding the network first if the wallet does not know it. The last chosen wallet is remembered and restored silently on reload; Disconnect clears it and ends any WalletConnect session.

## Giwater-verified tokens

READY SWAP also lists **only** the mock test tokens from Giwater's official
deployment manifest — USDC, BTC, AAPL, SKHY and SPCX — labelled "Giwater
verified" in the UI. The unverified tokens in Giwater's app list (duplicates
and test junk) are deliberately not included. These are GIWA Sepolia testnet
mock ERC-20s with no real-world value.

Giwater is a PancakeSwap Infinity deployment on GIWA Sepolia. Swaps between
Giwater tokens route through its seeded token/USDC pools (best quoted fee
tier per hop; token-to-token routes pass through USDC in one transaction):
quotes come from `CLQuoter.quoteExactInputSingle` (eth_call), execution is a
UniversalRouter `INFI_SWAP` plan (`CL_SWAP_EXACT_IN` + `SETTLE_ALL` +
`TAKE_ALL`) with exact-amount Permit2 approvals, a slippage floor, a
deadline, a fresh re-quote and a wallet-side simulation before signing.
USD prices for Giwater tokens are pool-implied against mock USDC ($1
reference). Pairs with no verified pool (e.g. READY/BTC) show "No verified
route" instead of a fabricated quote. WETH/READY continues to trade on the
Ammora ALMM pool, unchanged.

## Important integration boundary

Market discovery checks a supplied pair and bin step; it is not a global market index. Swap planning is limited to a factory-verified ALMM pool, requires a full fill, and rechecks the quote and approval targets before the wallet signing step. The app never stores a private key. The user must review and confirm each approval and swap in their wallet. ALMM pool creation is enabled after a clean factory preflight and explicit wallet confirmation; adding to existing positions is supported for NFTs owned by the connected wallet; removing liquidity and full LP-position enumeration remain outside the current frontend. A successful build does not prove a live READY/WETH pool exists or that READY passes Ammora policy. See [Ammora integration notes](docs/ammora-integration.md).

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
- `src/tokenRegistry.ts` — GIWA Sepolia token registry and activation status
- `src/styles.css` — responsive UI
- `docs/architecture.md` — application architecture and release gates
- `docs/ammora-integration.md` — verified SDK scope and integration sequence

No mainnet configuration or mainnet transaction support is in scope.
