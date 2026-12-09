/**
 * Read-only TAMM / WETH qualification on Ammora's explicit GIWA ALMM profile.
 *
 * Run: npx tsx scripts/check-tamm-pool-readonly.ts
 * This script never signs, approves, registers, creates a pool, or broadcasts.
 *
 * Pool discovery reads the factory's poolKey -> poolForKey mapping in batches.
 * A negative result is limited to the explicitly scanned bin-step range.
 */
import profile from '../config/ammora/giwa-almm-unified-v1.json';
import { ammoraClientOptions } from '../src/ammoraDeployment';
import {
  ALMMClient,
  almmFactoryAbi,
  giwaSepoliaAutoRouteDeployment,
} from '@ammora-protocol/sdk';
import {
  createPublicClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  parseAbi,
  zeroAddress,
} from 'viem';

const chainId = 91342;
const tamm = getAddress('0x10B3Cc2fc981277Ada576891CF649D0ABA768B06');
const weth = getAddress('0x4200000000000000000000000000000000000006');
const factoryAddress = getAddress(profile.factory);
const registryAddress = getAddress(profile.registry);
const managerAddress = getAddress(profile.manager);
const lensAddress = getAddress(profile.lens);
const binStepCandidates = Array.from({ length: 400 }, (_, index) => index + 1);
const [poolTokenA, poolTokenB] = BigInt(tamm) < BigInt(weth) ? [tamm, weth] : [weth, tamm];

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

const tokenAbi = parseAbi([
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);
const registryAbi = parseAbi([
  'function tokenPolicyRegistry() view returns (address)',
  'function policy(address) view returns (uint8,bool,bool,bool)',
  'function ownerPolicyConfigured(address) view returns (bool)',
  'function isPoolTokenSupported(address) view returns (bool)',
]);

async function explorerSource(address: string) {
  try {
    const response = await fetch(
      `https://sepolia-explorer.giwa.io/api/v2/smart-contracts/${address}`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) },
    );
    if (!response.ok) return { httpStatus: response.status, verification: 'UNAVAILABLE' };
    const data = await response.json() as Record<string, any>;
    return {
      contractName: data.name ?? null,
      isVerified: data.is_verified ?? null,
      isFullyVerified: data.is_fully_verified ?? null,
      proxyType: data.proxy_type ?? null,
      implementations: data.implementations ?? [],
    };
  } catch (error) {
    return { verification: 'UNAVAILABLE', error: error instanceof Error ? error.message : String(error) };
  }
}

async function main() {
  const actualChainId = await client.getChainId();
  if (actualChainId !== chainId) throw new Error(`Wrong chain: expected ${chainId}, got ${actualChainId}`);

  const blockNumber = await client.getBlockNumber();
  const [tammCode, wethCode, factoryCode, registryCode] = await Promise.all([
    client.getBytecode({ address: tamm, blockNumber }),
    client.getBytecode({ address: weth, blockNumber }),
    client.getBytecode({ address: factoryAddress, blockNumber }),
    client.getBytecode({ address: registryAddress, blockNumber }),
  ]);
  if (!tammCode || tammCode === '0x' || !wethCode || wethCode === '0x') {
    throw new Error('TAMM or WETH has no runtime bytecode at the read block');
  }
  if (!factoryCode || factoryCode === '0x' || !registryCode || registryCode === '0x') {
    throw new Error('Configured Factory or Registry has no runtime bytecode');
  }

  const factoryHash = keccak256(factoryCode);
  const expectedFactoryHash = Object.entries(profile.runtimeCodeHashes).find(([address]) => address.toLowerCase() === profile.factory.toLowerCase())?.[1];
  if (!expectedFactoryHash) throw new Error('Factory runtime hash is missing from the pinned profile');
  if (factoryHash.toLowerCase() !== expectedFactoryHash.toLowerCase()) {
    throw new Error(`Factory runtime hash mismatch: ${factoryHash}`);
  }

  const [name, symbol, decimals, registryBinding, policy, ownerConfigured, poolSupported] =
    await Promise.all([
      client.readContract({ address: tamm, abi: tokenAbi, functionName: 'name', blockNumber }),
      client.readContract({ address: tamm, abi: tokenAbi, functionName: 'symbol', blockNumber }),
      client.readContract({ address: tamm, abi: tokenAbi, functionName: 'decimals', blockNumber }),
      client.readContract({ address: factoryAddress, abi: registryAbi, functionName: 'tokenPolicyRegistry', blockNumber }),
      client.readContract({ address: registryAddress, abi: registryAbi, functionName: 'policy', args: [tamm], blockNumber }),
      client.readContract({ address: registryAddress, abi: registryAbi, functionName: 'ownerPolicyConfigured', args: [tamm], blockNumber }),
      client.readContract({ address: registryAddress, abi: registryAbi, functionName: 'isPoolTokenSupported', args: [tamm], blockNumber }),
    ]);

  if (registryBinding.toLowerCase() !== registryAddress.toLowerCase()) {
    throw new Error(`Factory/Registry binding mismatch: ${registryBinding}`);
  }

  const minimalProxyMatch = tammCode.match(/^0x363d3d373d3d3d363d73([0-9a-fA-F]{40})5af43d82803e903d91602b57fd5bf3$/);
  const implementationAddress = minimalProxyMatch
    ? getAddress(`0x${minimalProxyMatch[1]}`)
    : null;
  const implementationCode = implementationAddress
    ? await client.getBytecode({ address: implementationAddress, blockNumber })
    : undefined;

  const [tokenSource, implementationSource] = await Promise.all([
    explorerSource(tamm),
    implementationAddress ? explorerSource(implementationAddress) : Promise.resolve(null),
  ]);

  const pools: Array<Record<string, unknown>> = [];
  const lookupAbi = almmFactoryAbi;
  const batchSize = 25;
  for (let offset = 0; offset < binStepCandidates.length; offset += batchSize) {
    const batch = binStepCandidates.slice(offset, offset + batchSize);
    try {
      const keys = await client.multicall({
        allowFailure: true,
        blockNumber,
        contracts: batch.map((binStepBps) => ({
          address: factoryAddress,
          abi: lookupAbi,
          functionName: 'poolKey' as const,
          args: [poolTokenA, poolTokenB, binStepBps] as const,
        })),
      });
      const validKeys = keys.flatMap((result, index) =>
        result.status === 'success'
          ? [{ binStepBps: batch[index], key: result.result }]
          : [{ binStepBps: batch[index], error: result.error }],
      );
      const poolLookups = await client.multicall({
        allowFailure: true,
        blockNumber,
        contracts: validKeys.map((item) => ({
          address: factoryAddress,
          abi: lookupAbi,
          functionName: 'poolForKey' as const,
          args: [item.key] as const,
        })),
      });
      for (let index = 0; index < validKeys.length; index += 1) {
        const item = validKeys[index];
        const lookup = poolLookups[index];
        if ('error' in item) {
          pools.push({ binStepBps: item.binStepBps, status: 'KEY_READ_ERROR', error: String(item.error) });
          continue;
        }
        if (lookup.status !== 'success') {
          pools.push({ binStepBps: item.binStepBps, status: 'POOL_LOOKUP_ERROR', error: String(lookup.error) });
          continue;
        }
        const candidate = getAddress(lookup.result);
        if (candidate === zeroAddress) continue;
        const canonical = await client.readContract({
          address: factoryAddress,
          abi: almmFactoryAbi,
          functionName: 'isPool',
          args: [candidate],
          blockNumber,
        });
        if (!canonical) {
          pools.push({ binStepBps: item.binStepBps, address: candidate, status: 'FACTORY_MEMBERSHIP_FAILED' });
          continue;
        }
        const sdk = new ALMMClient(client, candidate, managerAddress, lensAddress, ammoraClientOptions);
        const state = await sdk.getPoolState();
        pools.push({
          binStepBps: item.binStepBps,
          address: candidate,
          status: 'FACTORY_VERIFIED',
          pairMatches: state.baseToken.toLowerCase() === tamm.toLowerCase()
            && state.quoteToken.toLowerCase() === weth.toLowerCase(),
          baseToken: state.baseToken,
          quoteToken: state.quoteToken,
          actualBinStepBps: state.binStepBps,
          activeId: state.activeId,
          currentFeeBps: state.currentFeeBps,
        });
      }
    } catch (error) {
      pools.push({
        binStepRange: [batch[0], batch[batch.length - 1]],
        status: 'BATCH_READ_ERROR',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  console.log(JSON.stringify({
    mode: 'READ_ONLY',
    chainId: actualChainId,
    blockNumber: blockNumber.toString(),
    profile: profile.id,
    contracts: {
      factory: factoryAddress,
      factoryRuntimeHash: factoryHash,
      registry: registryAddress,
    },
    token: {
      address: tamm,
      name,
      symbol,
      decimals,
      runtimeCodeHash: keccak256(tammCode),
      minimalEip1167Clone: Boolean(minimalProxyMatch),
      implementationAddress,
      implementationRuntimeHash: implementationCode ? keccak256(implementationCode) : null,
      explorerSource: tokenSource,
      implementationExplorerSource: implementationSource,
    },
    registry: {
      factoryBindingMatches: registryBinding.toLowerCase() === registryAddress.toLowerCase(),
      policy: [Number(policy[0]), policy[1], policy[2], policy[3]],
      ownerPolicyConfigured: ownerConfigured,
      isPoolTokenSupported: poolSupported,
    },
    factoryAbiFunctions: almmFactoryAbi.filter((item) => item.type === 'function').map((item) => item.name),
    poolDiscovery: {
      pair: [tamm, weth],
      candidateBinStepsBps: binStepCandidates,
      canonicalTokenOrder: [poolTokenA, poolTokenB],
      scanComplete: pools.every((item) => !String(item.status).includes('ERROR')),
      readErrorCount: pools.filter((item) => String(item.status).includes('ERROR')).length,
      results: pools,
      caveat: 'Factory poolKey/poolForKey mappings were read for integer bin steps 1 through 400 in batches; this does not cover unsupported future factory ranges.',
    },
    safety: 'No signer, wallet, approval, registration, pool creation, liquidity action, or transaction was used.',
  }, null, 2));
}

main().catch((error) => {
  console.error('TAMM read-only check failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
