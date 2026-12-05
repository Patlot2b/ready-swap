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
  type Address,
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

  const runtimeChecks = [];
  for (const [rawAddress, expectedHash] of Object.entries(profile.runtimeCodeHashes)) {
    const address = getAddress(rawAddress);
    const code = await client.getBytecode({ address });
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
  });
  if (boundRegistry.toLowerCase() !== registry.toLowerCase()) {
    throw new Error(`Factory/Registry binding mismatch: factory returned ${boundRegistry}`);
  }

  const tokens = [
    { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006' },
    { symbol: 'READY', address: '0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755' },
    { symbol: 'TAMM', address: '0x10B3Cc2fc981277Ada576891CF649D0ABA768B06' },
  ];
  const tokenResults = [];
  for (const item of tokens) {
    const address = getAddress(item.address) as Address;
    const code = await client.getBytecode({ address });
    if (!code || code === '0x') {
      tokenResults.push({ requestedSymbol: item.symbol, address, status: 'NO_CONTRACT_BYTECODE' });
      continue;
    }
    const [symbol, decimals, policy, ownerPolicyConfigured, poolSupported] = await Promise.all([
      client.readContract({ address, abi: tokenAbi, functionName: 'symbol' }),
      client.readContract({ address, abi: tokenAbi, functionName: 'decimals' }),
      client.readContract({ address: registry, abi: registryAbi, functionName: 'policy', args: [address] }),
      client.readContract({ address: registry, abi: registryAbi, functionName: 'ownerPolicyConfigured', args: [address] }),
      client.readContract({ address: registry, abi: registryAbi, functionName: 'isPoolTokenSupported', args: [address] }),
    ]);
    tokenResults.push({
      requestedSymbol: item.symbol,
      address,
      onchainSymbol: symbol,
      decimals,
      policyType: Number(policy[0]),
      poolAllowed: policy[1],
      transferAllowed: policy[2],
      exactTransfer: policy[3],
      ownerPolicyConfigured,
      isPoolTokenSupported: poolSupported,
      status: 'READ_OK',
    });
  }

  console.log(JSON.stringify({
    mode: 'READ_ONLY',
    chainId: actualChainId,
    profile: profile.id,
    deploymentBlock: profile.deploymentBlock,
    contracts: {
      factory,
      registry,
      positionManager: getAddress(profile.manager),
      rewardManager: getAddress(profile.reward),
      feeClaimController: getAddress(profile.controller),
      binLens: getAddress(profile.lens),
    },
    factoryRegistryBinding: 'MATCH',
    runtimeChecks,
    tokens: tokenResults,
    safety: 'No wallet, signer, approval, registration, pool creation, or transaction was used.',
  }, null, 2));
}

main().catch((error) => {
  console.error('Unified ALMM read-only check failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
