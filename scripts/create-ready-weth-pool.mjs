/**
 * Create the READY/WETH ALMM pool on GIWA Sepolia.
 *
 * Read-only by default. Set AMMORA_SEND=1 and provide AMMORA_PRIVATE_KEY
 * only after reviewing the predicted pool and active bin.
 *
 * Run:
 *   node scripts/create-ready-weth-pool.mjs
 *   AMMORA_SEND=1 AMMORA_PRIVATE_KEY=0x... node scripts/create-ready-weth-pool.mjs
 *
 * Never commit a private key or put it in a .env file tracked by Git.
 */
import {
  ALMMClient,
  ALMMFactoryClient,
  almmFactoryAbi,
  createAmmoraDeploymentSource,
  giwaSepoliaAutoRouteDeployment,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  getAddress,
  http,
  isAddress,
  zeroAddress,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const EXPECTED_WALLET = getAddress('0x1924bbe55dca0715d25f8e5c07528ecade8e725b');
const READY = getAddress('0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755');
const WETH = getAddress('0x4200000000000000000000000000000000000006');

// ALMM requires canonical order: lower address is Base (WETH), higher is Quote (READY).
const BASE_TOKEN = WETH;
const QUOTE_TOKEN = READY;
const BIN_STEP_BPS = 10; // 10 bps = 0.10% bin spacing; separate from the pool trading fee.
const READY_PER_WETH = 1 / 0.000006666; // requested reference price, quote-token units per base-token unit
const EXPECTED_TRADE_FEE_BPS = 30; // factory default documented for the default GIWA ALMM catalog
const SEND = process.env.AMMORA_SEND === '1';

const deployment = giwaSepoliaAutoRouteDeployment;
if (deployment.chain.id !== CHAIN_ID) throw new Error(`Wrong deployment chain: ${deployment.chain.id}`);

const chain = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: deployment.chain.rpcUrls } },
});
const publicClient = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 0 }) });
const clientOptions = {
  deploymentSource: createAmmoraDeploymentSource([deployment]),
  factoryProfiles: (await import('@ammora-protocol/sdk')).giwaSepoliaAutoRoutePoolProfiles,
};

function assertAddress(value, label) {
  if (!isAddress(value)) throw new Error(`${label} is not a valid EVM address`);
  return getAddress(value);
}

async function tokenInfo(address) {
  const code = await publicClient.getBytecode({ address });
  if (!code || code === '0x') throw new Error(`No contract bytecode at token ${address}`);
  const [symbol, decimals] = await Promise.all([
    publicClient.readContract({ address, abi: [{
      type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }],
    }], functionName: 'symbol' }),
    publicClient.readContract({ address, abi: [{
      type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }],
    }], functionName: 'decimals' }),
  ]);
  if (!symbol.trim() || decimals > 36) throw new Error(`Invalid ERC-20 metadata for ${address}`);
  return { symbol, decimals };
}

async function main() {
  assertAddress(BASE_TOKEN, 'Base token');
  assertAddress(QUOTE_TOKEN, 'Quote token');
  if (BigInt(BASE_TOKEN) >= BigInt(QUOTE_TOKEN)) {
    throw new Error('ALMM token order is not canonical: Base must be the lower address.');
  }

  const [base, quote] = await Promise.all([tokenInfo(BASE_TOKEN), tokenInfo(QUOTE_TOKEN)]);
  // Convert the human quote/base price to raw quote/base units before mapping it to a bin.
  const rawPrice = READY_PER_WETH * (10 ** (quote.decimals - base.decimals));
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) throw new Error('Invalid raw reference price.');
  const activeId = Math.round(Math.log(rawPrice) / Math.log(1 + BIN_STEP_BPS / 10_000));
  if (!Number.isSafeInteger(activeId)) throw new Error('Computed activeId is outside JavaScript safe-integer range.');

  const factoryAddress = deployment.contracts.liquidityMarketMaker.factory;
  const factory = new ALMMFactoryClient(publicClient, factoryAddress, clientOptions);
  const preflight = await factory.getPoolCreationPreflight({
    baseToken: BASE_TOKEN,
    quoteToken: QUOTE_TOKEN,
    binStepBps: BIN_STEP_BPS,
    activeId,
  });

  console.log('\nREADY / WETH ALMM pool — GIWA Sepolia');
  console.log('Chain ID:          ', CHAIN_ID);
  console.log('Factory:           ', factoryAddress);
  console.log('Base:              ', `${base.symbol} (${BASE_TOKEN}), decimals=${base.decimals}`);
  console.log('Quote:             ', `${quote.symbol} (${QUOTE_TOKEN}), decimals=${quote.decimals}`);
  console.log('Creator wallet:    ', EXPECTED_WALLET);
  console.log('Bin step:          ', `${BIN_STEP_BPS} bps (0.10%)`);
  console.log('Requested trade fee:', `${EXPECTED_TRADE_FEE_BPS} bps (0.30%; factory default, not a per-pool parameter)`);
  console.log('Reference price:   ', `1 READY = 0.000006666 WETH`);
  console.log('Computed activeId: ', activeId);
  console.log('Seed budget later: ', '15,000 READY + 0.1 WETH (not sent by this script)');
  console.log('Predicted pool:    ', preflight.predictedPool);

  if (preflight.issues.length) {
    throw new Error(`Factory preflight blocked creation: ${preflight.issues.join('; ')}`);
  }
  if (preflight.existingPool.toLowerCase() !== zeroAddress.toLowerCase()) {
    throw new Error(`Pool already exists for this pair/bin step: ${preflight.existingPool}. Refusing duplicate creation.`);
  }

  const creation = await factory.planCreatePool({
    baseToken: BASE_TOKEN,
    quoteToken: QUOTE_TOKEN,
    binStepBps: BIN_STEP_BPS,
    activeId,
  });
  if (creation.predictedPool.toLowerCase() !== preflight.predictedPool.toLowerCase()) {
    throw new Error('Predicted pool changed between preflight and creation plan. Run again and review.');
  }

  console.log('\nUnsigned transaction plan');
  console.log('To:                ', creation.transaction.to);
  console.log('Data:              ', creation.transaction.data);
  console.log('Send enabled:      ', SEND ? 'YES' : 'NO (read-only preview)');
  if (!SEND) {
    console.log('\nNo transaction was sent. Review the details above. To submit, set AMMORA_SEND=1 and AMMORA_PRIVATE_KEY.');
    return;
  }

  const privateKey = process.env.AMMORA_PRIVATE_KEY;
  if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error('AMMORA_PRIVATE_KEY must be supplied securely as a 32-byte hex key.');
  }
  const account = privateKeyToAccount(privateKey);
  if (account.address.toLowerCase() !== EXPECTED_WALLET.toLowerCase()) {
    throw new Error(`Signer mismatch. Expected ${EXPECTED_WALLET}, got ${account.address}. Nothing was sent.`);
  }

  // Re-check chain and factory state immediately before signing.
  const liveChainId = await publicClient.getChainId();
  if (liveChainId !== CHAIN_ID) throw new Error(`RPC chain mismatch: ${liveChainId}`);
  const latestPreflight = await factory.getPoolCreationPreflight({
    baseToken: BASE_TOKEN,
    quoteToken: QUOTE_TOKEN,
    binStepBps: BIN_STEP_BPS,
    activeId,
  });
  if (latestPreflight.issues.length || latestPreflight.existingPool.toLowerCase() !== zeroAddress.toLowerCase()) {
    throw new Error('Factory state changed after preview. No transaction sent; inspect the latest pool state.');
  }
  if (latestPreflight.predictedPool.toLowerCase() !== creation.predictedPool.toLowerCase()) {
    throw new Error('Predicted address changed. No transaction sent.');
  }

  const wallet = createWalletClient({ account, chain, transport: http(RPC_URL, { retryCount: 0 }) });
  await publicClient.call({
    account: account.address,
    to: creation.transaction.to,
    data: creation.transaction.data,
    ...(creation.transaction.value !== undefined ? { value: creation.transaction.value } : {}),
  });

  console.log('\nSimulation passed. Submitting transaction from the configured signer…');
  const hash = await wallet.sendTransaction({
    account,
    chain,
    to: creation.transaction.to,
    data: creation.transaction.data,
    ...(creation.transaction.value !== undefined ? { value: creation.transaction.value } : {}),
  });
  console.log('Transaction hash:', hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`Pool creation reverted. Do not blindly retry. Tx: ${hash}`);

  const isPool = await publicClient.readContract({
    address: factoryAddress,
    abi: almmFactoryAbi,
    functionName: 'isPool',
    args: [getAddress(creation.predictedPool)],
  });
  if (!isPool) throw new Error(`Receipt succeeded but factory membership is not confirmed. Do not retry. Tx: ${hash}`);

  const pool = new ALMMClient(
    publicClient,
    getAddress(creation.predictedPool),
    deployment.contracts.liquidityMarketMaker.positionManager,
    deployment.contracts.liquidityMarketMaker.binLens,
    clientOptions,
  );
  const state = await pool.getPoolState();
  console.log('\nPOOL CREATED AND FACTORY-VERIFIED');
  console.log('Pool address:      ', creation.predictedPool);
  console.log('Transaction:       ', hash);
  console.log('Bin step:          ', state.binStepBps);
  console.log('Active bin:        ', state.activeId);
  console.log('Current fee:       ', state.currentFeeBps, 'bps');
  console.log('Next: create a separate ALMM liquidity position with 15,000 READY and 0.1 WETH after verifying token balances, approvals, and actual pool price.');
}

main().catch((error) => {
  console.error('\nERROR:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
