# Ammora SDK integration notes

## Verified package and network

- Package: `@ammora-protocol/sdk`
- Pinned version: `0.3.9`
- Math dependency: SDK-managed `0.3.0`
- Network target: GIWA Sepolia, chain ID `91342`
- Official RPC: `https://sepolia-rpc.giwa.io` (rate-limited; development only)
- Official explorer: `https://sepolia-explorer.giwa.io`
- SDK quickstart recommends Node 24 and `viem`.

Sources:
- https://docs.ammora.org/guides/sdk-quickstart
- https://docs.ammora.org/guides/sdk-status
- https://docs.giwa.io/giwa-chain/en/get-started/connect-to-giwa

## Ammora product models and DEX fit

The official SDK describes several distinct products; they are not interchangeable:

| Ammora surface | Model | READY SWAP relevance |
| --- | --- | --- |
| ALC | Launch curve / token issuance and graduation | Not the general-purpose pool model for this DEX |
| ALMM | Bin-based liquidity pools | Supports pool creation, positions, swaps, add/remove liquidity and fee claims for qualified ALMM pools |
| ARL | Concentrated range or compounding liquidity | Closest fit to a Uniswap-style concentrated-liquidity experience, when the selected deployment and pool are qualified |
| Routing | Read-only candidate-pool quote and route checks | Separate quote/routing surface; it does not itself create pools or enable arbitrary pairs |

The SDK includes connected clients for ALC, ALMM, ARL and AFS. It plans transactions and returns reviewable calldata/approval requirements; the connected wallet remains responsible for signing and submitting. Pool model, deployment generation, token policy and roles still determine what is actually available.

For READY SWAP, the intended product is a multi-token DEX interface. We should qualify one supported pool model and a real test pool first, then build discovery, quote, and LP position UX around that model. Do not combine ALMM bin positions with ARL range positions or assume every ERC-20 is admitted.

Official references:
- https://docs.ammora.org/ (SDK models and lifecycle)
- https://docs.ammora.org/guides/src-almm-readme (ALMM operations)
- https://docs.ammora.org/guides/src-routing-readme (read-only route checks)
- https://docs.ammora.org/guides/sdk-quickstart (SDK integration boundary)

## Official read-only routing workflow

The official SDK 0.3.9 examples publish a dedicated read-only route quote command:

```bash
AMMORA_CHAIN_ID=91342 npm run routing:quote -- concentrated <pool> <tokenIn> <tokenOut> <amountInRaw> <recipient>
AMMORA_CHAIN_ID=91342 npm run routing:auto-route-status
```

This quote path requires an explicit candidate pool and the matching GIWA auto-route deployment generation, catalog and factory profile. It returns route provenance, expiry, minimum output, approvals, venue observations and risk policy. It does not create a wallet or authorize a transaction. Legacy pool addresses must not be mixed into the auto-route generation. The auto-route status check verifies a deployment generation; it does not register pools or activate arbitrary routes.

Before wiring this into the browser, READY SWAP must establish:
- the exact SDK client/API and deployment generation used by the selected pool;
- the pool's registration and finality status;
- the token pair, decimals and supported token policy;
- a fresh quote at a defined block, with expiry and minimum output;
- the exact approval spender and amount, plus wallet-side simulation.

Official reference: https://docs.ammora.org/guides/src-routing-readme

## Frontend implementation sequence

1. Import the pinned SDK only in a dedicated adapter module; keep CLI/private-key helpers out of the browser bundle.
2. Build a deployment attestation/read-only verification step for chain, contract runtime, registry/profile and current pool state.
3. Implement token/pool reads and unsigned quote/plan generation with bigint raw amounts.
4. Connect the user's wallet and pass its WalletClient to supported SDK operations.
5. Present approvals, spender/targets, recipient, minimum output, slippage and deadline before wallet confirmation.
6. Submit only documented send-capable operations; reconcile transaction hash, receipt, nonce and canonical block before any retry.
7. Keep actions disabled if a required deployment or permission gate is not satisfied.

## Current app status

The first UI scaffold and wallet/network guard are in place. The connected wallet's GIWA Testnet native ETH balance is displayed read-only. Swap and liquidity writes are deliberately disabled. No contract addresses, token addresses, pool IDs or ABI signatures are hardcoded. No private key or seed phrase is requested or stored.
