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

## Explicit GIWA ALMM unified profile — read-only gate

The official Ammora examples publish an opt-in `giwa-almm-unified-v1` profile for GIWA Sepolia (91342). Its shared Factory, Registry, Position Manager, Reward Manager, fee controller, lens, and runtime hashes are pinned in `config/ammora/giwa-almm-unified-v1.json`. This profile is separate from the SDK's default `giwaSepoliaAutoRouteDeployment`; do not mix addresses or assume an existing pool/position migrates.

Run the read-only attestation with:

```bash
node scripts/check-almm-unified-profile.mjs
```

It verifies chain ID, every published runtime code hash, the Factory-to-Registry binding, and live ERC-20 metadata plus Registry policy reads for WETH, READY, and TAMM. It never signs, approves, registers, creates a pool, or broadcasts a transaction. A passing deployment check does not by itself approve an asset: READY and TAMM remain blocked for new liquidity/trades until their exact-transfer policy and issuer/token controls are reviewed. Do not enable a token from the frontend's local registry flag alone.

Official source: https://docs.ammora.org/guides/almm-unified and https://github.com/AmmoraLabs/ammora-examples/tree/main/extensions/almm-unified

The frontend now selects the unified profile through `src/ammoraDeployment.ts` rather than using the SDK catalog's default AutoRoute deployment for ALMM. Market discovery reads `isPoolTokenSupported` for both assets; pool creation, LP creation/top-up, swap quote and swap execution recheck the same live Registry gate. The WETH/TAMM preset uses canonical token order (TAMM base, WETH quote) because the TAMM address sorts below WETH. These checks do not register a token or submit a transaction.

Pool creation now requires the operator to enter an explicit positive initial price (Quote units per 1 Base). The app converts that human price using both on-chain token decimals and `getALMMBinIdFromPriceX128`; it no longer hardcodes active bin 0 / a 1:1 opening price. Switching market presets clears the price field. The operator must use an independent price reference and review the resulting bin before approving a pool-creation transaction.

The Pools screen now exposes a READY-only two-step onboarding path. It first plans and sends an exact allowance to the selected Registry, then separately prepares the official `buildRegisterStandardToken` call. The app requires an explicit wallet confirmation for each transaction, rechecks the active account/network, and verifies the `StandardTokenRegistered` event, the two exact probe transfers, unchanged caller/Registry balances across the receipt block, and the final Standard policy tuple before reporting success. The default probe is 1 raw unit (18-decimal READY); the user can change it. TAMM registration is intentionally not offered while its implementation source remains unverified. No registration has been sent during development.

### Live GIWA Sepolia snapshot (PR validation)

A read-only CI run observed block `43101195` on chain `91342`:

| Asset | Symbol / decimals | Raw Registry policy tuple | ownerConfigured | isPoolTokenSupported |
| --- | --- | --- | --- | --- |
| GIWA WETH | WETH / 18 | `[2,true,true,true]` | true | true |
| READY | READY / 18 | `[0,false,false,false]` | false | false |
| TAMM | tAMM / 6 | `[0,false,false,false]` | false | false |

All 12 deployment runtime hashes matched the published unified profile, and Factory returned the pinned Registry address. This is a point-in-time observation, not a permanent guarantee.

Explorer inspection found READY's source marked verified (but not fully verified by Blockscout); its published contract is a fixed-supply ERC-20 with no mint/owner/pause/blacklist entrypoints and direct, fee-free balance transfers. This source review is not an independent security audit.

TAMM is an EIP-1167 clone pointing to `0x4f195deAfC159B5A0342b292c7B6AdDe0Df9A664` (`ALCToken`). Blockscout reports the implementation source as **unverified**. Although the explorer returned source text showing one-time initialization, burn, and direct transfer logic, that text is not matched to deployed bytecode. Keep TAMM disabled until the implementation is independently verified/reviewed.

READY and TAMM both currently return `isPoolTokenSupported=false`. The official partner flow permits a small exact-transfer registration round trip only for an unclassified standard token with no owner override, after asset/control review. READY is the first candidate for that review. No registration approval, token transfer, pool creation, liquidity deposit, or swap was sent during this validation.

## Frontend implementation sequence

1. Import the pinned SDK only in a dedicated adapter module; keep CLI/private-key helpers out of the browser bundle.
2. Build a deployment attestation/read-only verification step for chain, contract runtime, registry/profile and current pool state.
3. Implement token/pool reads and unsigned quote/plan generation with bigint raw amounts.
4. For ALMM, use the documented `ALMMClient.planSwapExactInput` with `allowPartialFill: false`, the connected account as recipient, and a bounded deadline.
5. Show exact approval token, spender and amount, plus quote, minimum output and recipient before signing.
6. Re-read the pool and rebuild the plan immediately before sending; reject if output or approval requirements changed. Simulate the prepared calldata after approvals, then ask the injected wallet to sign and send.
7. Wait for the receipt and verify its status; never auto-resend an uncertain transaction. Keep actions disabled when pool, deployment, wallet or token-policy checks fail.

## Current app status

The frontend now includes: (a) ERC-20 bytecode and metadata checks before ALMM factory preflight; (b) factory membership and pool-state inspection; (c) read-only exact-input quotes; and (d) an ALMM exact-input plan/sign path that requires a full fill, displays approval requirements, re-plans immediately before signing, simulates calldata after approvals, and waits for the swap receipt. The token registry now lists READY (`0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755`) and GIWA WETH as the initial active assets. The market discovery defaults to the canonical address order WETH (base) / READY (quote). TAMM is retained as a planned, disabled token; USDC is planned without an address and remains disabled. Registry activation is not proof of token admission or pool availability. No private key or seed phrase is requested or stored. ALMM pool creation is now wired through `ALMMFactoryClient.planCreatePool` in the Pools page. The frontend repeats token bytecode checks, checks canonical token ordering, rebuilds the SDK creation plan, compares the predicted pool against the fresh discovery result, simulates the call, asks the connected wallet to sign, waits for the receipt, and confirms factory membership. No pool is created automatically by discovery. Initial balanced liquidity position creation is now wired through `ALMMClient.planCreateStrategyPosition` using the live active bin, a configurable symmetric bin width, strategy 0, 100 bps share slippage, five-bin active-price movement bound, exact SDK approval requirements, simulation, wallet signing, canonical receipt status, and manager ERC-721 mint-event reconciliation. Adding liquidity to an existing position is now wired through `ALMMClient.getPositionContext` and `planAddLiquidityByWeight`. The UI checks `ownerOf` against the connected wallet, uses equal base/quote weights over the NFT's existing bin range, rejects ranges above 64 bins, follows the SDK's exact approval requirements, simulates the planned call, and reconciles the receipt. Removing liquidity and position enumeration remain separate follow-up work. A small-value testnet swap and live READY/WETH pool discovery are still required before declaring the integration operational.


## Legacy tAMM route — isolated read-only qualification

A separate third-party reference implementation is available in https://github.com/wallechj/giwapad (`lib/ammora.ts`). It documents the legacy tAMM addresses below and uses the SDK's legacy-generation quote/builders. This is implementation evidence, not an official deployment attestation or proof that the route is currently healthy:

- Token: `0x10B3Cc2fc981277Ada576891CF649D0ABA768B06` (reference decimals: 6)
- Curve: `0x1FD82a1BeAff168BdeFC790EB0f1A50f7C53b978`
- Router: `0x4FC91b90087288520A7bB4aA7Ab5441bb4E9C496`
- Quote asset: GIWA WETH `0x4200000000000000000000000000000000000006`

The reference's route rule is: status 1 quotes against the curve; status 3 requires a nonzero `canonicalPool` and quotes against that pool. Other statuses are not tradable. The current READY SWAP ALMM Registry gate remains independent; do not add tAMM to the ALMM token registry or bypass `isPoolTokenSupported=false`.

A diagnostic has been added at `scripts/check-legacy-tamm.mjs`:

```bash
TAMM_WALLET_ADDRESS=0xYourWalletAddress node scripts/check-legacy-tamm.mjs
```

Set `TAMM_WALLET_ADDRESS` to opt into read-only `balanceOf(wallet)` and `allowance(wallet, router)` reads. The script reports raw and human-readable values and marks wallet-level sell simulation as blocked when the balance or allowance is zero. It does not alter state or use a state override; a nonzero allowance is only a prerequisite, not proof that router-level SELL execution succeeds.

It checks chain ID, bytecode presence, tAMM symbol/decimals, curve status, canonical pool, and sample read-only buy/sell quotes for the applicable route. It never creates a wallet, signs, approves, registers a token, creates a pool, or broadcasts a transaction. An RPC error or failed quote is a blocked result, not permission to trade.

Latest read-only live qualification (GIWA Sepolia, observed block 43121230):
- Curve status: `3` (migrated); `canonicalPool` is `0x1EF92A6a9BB4bBed2b385Dd5E688F88e7965BCf8`.
- At block `43121335`, `0.001 WETH` quoted to `0.28066 tAMM`; `1 tAMM` quoted to `0.003492109002325077 WETH`. Quotes are block-sensitive and are not guaranteed execution prices.
- tAMM, curve and canonical pool are EIP-1167 minimal proxies. The observed implementation addresses were `0x4f195deAfC159B5A0342b292c7B6AdDe0Df9A664`, `0xaA5C0ed2c3e38f45E551D028D25249AeEa61DD90`, and `0x13bF46FF9d0aEc90f32766205859117475b0FA1C`, respectively. The diagnostic now reports proxy and implementation runtime code hashes. These hashes are point-in-time fingerprints, not proof that the code is official or audited.
- Router runtime code hash observed: `0x5dfdc0264cc63f8ca76f12b251ad142fc0143783a8389e0ed0a9d5431ef64ded`.

The diagnostic constructs the migrated-pool buy calldata with the Ammora SDK builder and performs a read-only router `eth_call` using a burn-address recipient. CI observed `buyRouterEthCall: success` with a 0.001 WETH call value and non-empty return data. This is an EVM call simulation only; no transaction was broadcast. The sell side is quote-checked, but router-level sell simulation is deliberately not claimed: that requires a wallet with sufficient tAMM balance and an allowance to the router. A wallet-specific sell simulation must be performed after the user connects a wallet, without requesting a signature or broadcasting.

Important limitations: the addresses and ABI originate from a third-party public implementation, not an official deployment attestation. The code hashes are not independently pinned to official source builds, and the diagnostic does not establish ALMM token-policy admission. Its output must be reviewed against official Ammora deployment evidence before any adapter is enabled. The active app remains on the ALMM integration; tAMM must not bypass `isPoolTokenSupported=false`.

The buy router `eth_call` passed, but official deployment provenance and a wallet-context sell simulation remain outstanding. tAMM therefore remains disabled and no legacy tAMM swap control is exposed. No pool is created and no transaction is sent by this diagnostic.
