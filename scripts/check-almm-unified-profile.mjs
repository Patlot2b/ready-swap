/**
 * Read-only attestation for Ammora's explicit GIWA ALMM unified deployment.
 *
 * Run: node scripts/check-almm-unified-profile.mjs
 * This script never signs, approves, registers, creates a pool, or sends a transaction.
 */
import { readFileSync } from 'node:fs';
import {
  createPublicClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  parseAbi,
} from 'viem';
import { giwaSepoliaAutoRouteDeployment } from '@ammora-protocol/sdk';

const profile = JSON.parse(
  readFileSync(new URL('../config/ammora/giwa-almm-unified-v1.json', import.meta.url), 'utf8'),
);
const chainId = 91342;
if (profile.schemaVersion !== 1 || profile.id !== 'giwa-almm-unified-v1' || profile.chainId !== chainId) {
  throw new Error('Unexpected or unsupported Ammora deployment profile.');
}

const chain = defineChain({
  id: giwaSepoliaAutoRouteDeployment.chain.id,
  name: giwaSepoliaAutoRouteDeployment.chain.name,
  nativeCurrency: giwaSepoliaAutoRouteDeployment.chain.nativeCurrency,
  rpcUrls: { default: { http: giwaSepoliaAutoRouteDeployment.chain.rpcUrls } },
});
const client = createPublicClient({
  chain,
  transport: http('https://sepolia-rpc.giwa.io', { retryCount: 0 }),
});

const factoryAbi = parseAbi([
  'function tokenPolicyRegistry() view returns (address)',
  'function isPool(address pool) view returns (bool)',
]);
const registryAbi = parseAbi([
  'function policy(address token) view returns (uint8 policyType, bool poolAllowed, bool transferAllowed, bool exactTransfer)',
  'function ownerPolicyConfigured(address token) view returns (bool)',
  'function isPoolTokenSupported(address token) view returns (bool)',
]);
const tokenAbi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);

async function main() {
  const actualChainId = await client.getChainId();
  if (actualChainId !== chainId) throw new Error(`RPC chain mismatch: expected ${chainId}, got ${actualChainId}`);

  const blockNumber = await client.getBlockNumber();
  const runtimeChecks = [];
  for (const [rawAddress, expectedHash] of Object.entries(profile.runtimeCodeHashes)) {
    const address = getAddress(rawAddress);
    const code = await client.getBytecode({ address, blockNumber });
    if (!code || code === '0x') throw new Error(`Missing runtime bytecode at ${address}`);
    const actualHash = keccak256(code);
    if (actualHash.toLowerCase() !== expectedHash.toLowerCase()) {
      throw new Error(`Runtime hash mismatch at ${address}: expected ${expectedHash}, got ${actualHash}`);
    }
    runtimeChecks.push({ address, runtimeCodeHash: actualHash, status: 'MATCH' });
  }

  const factory = getAddress(profile.factory);
  const registry = getAddress(profile.registry);
  const boundRegistry = await client.readContract({
    address: factory,
    abi: factoryAbi,
    functionName: 'tokenPolicyRegistry',
    blockNumber,
  });
  if (boundRegistry.toLowerCase() !== registry.toLowerCase()) {
    throw new Error(`Factory/Registry binding mismatch: factory returned ${boundRegistry}`);
  }

  // The failed swap's transaction destination was supplied in the incident
  // report. Confirm whether it is actually a canonical ALMM pool before
  // attributing the revert to pool liquidity or token policy.
  const reportedSwapTarget = getAddress('0xaadD9A88b96c889d2D44743578CbC268317dBd0a');
  const [reportedTargetCode, reportedTargetIsPool] = await Promise.all([
    client.getBytecode({ address: reportedSwapTarget, blockNumber }),
    client.readContract({
      address: factory,
      abi: factoryAbi,
      functionName: 'isPool',
      args: [reportedSwapTarget],
      blockNumber,
    }),
  ]);

  const tokens = [
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006' },
    { symbol: 'READY', address: '0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755' },
    { symbol: 'TAMM', address: '0x10B3Cc2fc981277Ada576891CF649D0ABA768B06' },
  ];
  const tokenResults = [];
  for (const item of tokens) {
    const address = getAddress(item.address);
    const code = await client.getBytecode({ address, blockNumber });
    if (!code || code === '0x') throw new Error(`Missing token bytecode for ${item.symbol} at ${address}`);
    const [symbol, decimals, policy, ownerPolicyConfigured, poolSupported] = await Promise.all([
      client.readContract({ address, abi: tokenAbi, functionName: 'symbol', blockNumber }),
      client.readContract({ address, abi: tokenAbi, functionName: 'decimals', blockNumber }),
      client.readContract({ address: registry, abi: registryAbi, functionName: 'policy', args: [address], blockNumber }),
      client.readContract({ address: registry, abi: registryAbi, functionName: 'ownerPolicyConfigured', args: [address], blockNumber }),
      client.readContract({ address: registry, abi: registryAbi, functionName: 'isPoolTokenSupported', args: [address], blockNumber }),
    ]);
    if (symbol.toUpperCase() !== item.symbol) throw new Error(`Token symbol mismatch at ${address}: expected ${item.symbol}, got ${symbol}`);
    tokenResults.push({
      requestedSymbol: item.symbol,
      address,
      onchainSymbol: symbol,
      decimals,
      policyTuple: [Number(policy[0]), policy[1], policy[2], policy[3]],
      ownerPolicyConfigured,
      isPoolTokenSupported: poolSupported,
      poolStatus: poolSupported ? 'SUPPORTED' : 'NOT_SUPPORTED',
      status: 'READ_OK',
    });
  }

  console.log(JSON.stringify({
    mode: 'READ_ONLY',
    chainId: actualChainId,
    profile: profile.id,
    deploymentBlock: profile.deploymentBlock,
    readBlock: blockNumber.toString(),
    contracts: {
      factory,
      registry,
      positionManager: getAddress(profile.manager),
      rewardManager: getAddress(profile.reward),
      feeClaimController: getAddress(profile.controller),
      binLens: getAddress(profile.lens),
    },
    factoryRegistryBinding: 'MATCH',
    policyAbiSource: 'Ammora examples/extensions/almm-unified/policy.ts',
    reportedSwapTarget: {
      address: reportedSwapTarget,
      hasRuntimeCode: Boolean(reportedTargetCode && reportedTargetCode !== '0x'),
      registeredALMMPool: reportedTargetIsPool,
      status: reportedTargetIsPool ? 'CANONICAL_ALMM_POOL' : 'NOT_A_CANONICAL_ALMM_POOL',
    },
    runtimeChecks,
    tokens: tokenResults,
    safety: 'No wallet, signer, approval, registration, pool creation, or transaction was used.',
  }, null, 2));
}

main().catch((error) => {
  console.error('Unified ALMM read-only check failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
