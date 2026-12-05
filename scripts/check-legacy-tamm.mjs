/**
 * Read-only diagnostic for the legacy tAMM route on GIWA Sepolia.
 *
 * Reference implementation: https://github.com/wallechj/giwapad
 * The addresses and ABI are third-party integration references, not an
 * Ammora deployment attestation. This script checks live chain state but
 * does not sign, approve, register, create pools, or submit transactions.
 *
 * Run: node scripts/check-legacy-tamm.mjs
 */
import { buildV3NativePoolExactInput } from '@ammora-protocol/sdk';
import {
  createPublicClient,
  defineChain,
  formatUnits,
  getAddress,
  http,
  keccak256,
  parseUnits,
  zeroAddress,
} from 'viem';

const CHAIN_ID = 91342;
const RPC_URL = process.env.GIWA_RPC_URL || 'https://sepolia-rpc.giwa.io';
const TOKEN = getAddress('0x10B3Cc2fc981277Ada576891CF649D0ABA768B06');
const CURVE = getAddress('0x1FD82a1BeAff168BdeFC790EB0f1A50f7C53b978');
const ROUTER = getAddress('0x4FC91b90087288520A7bB4aA7Ab5441bb4E9C496');
const WETH = getAddress('0x4200000000000000000000000000000000000006');
const TOKEN_DECIMALS_REFERENCE = 6;

const curveAbi = [
  { type: 'function', name: 'status', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'canonicalPool', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  {
    type: 'function',
    name: 'quoteExactInput',
    stateMutability: 'view',
    inputs: [{ name: 'includedAmountIn', type: 'uint256' }, { name: 'baseForQuote', type: 'bool' }],
    outputs: [
      { name: 'result', type: 'tuple', components: [
        { name: 'amountIn', type: 'uint256' },
        { name: 'amountOut', type: 'uint256' },
        { name: 'amountLeft', type: 'uint256' },
        { name: 'nextSqrtPrice', type: 'uint128' },
      ] },
      { name: 'fee', type: 'uint256' },
    ],
  },
];
const poolAbi = [{
  type: 'function',
  name: 'quoteExactIn',
  stateMutability: 'view',
  inputs: [{ name: 'tokenIn', type: 'address' }, { name: 'amountIn', type: 'uint256' }],
  outputs: [{ type: 'uint256' }],
}];
const erc20Abi = [
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }], outputs: [{ type: 'uint256' }] },
];

const chain = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
});
const client = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 0 }) });

async function readCodeAttestation(address, label) {
  const code = await client.getBytecode({ address });
  if (!code || code === '0x') throw new Error(`${label} has no deployed bytecode at ${address}`);
  const attestation = { label, address, runtimeCodeHash: keccak256(code), bytecodeBytes: (code.length - 2) / 2 };
  const clone = /^0x363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i.exec(code);
  if (clone) {
    const implementation = getAddress(`0x${clone[1]}`);
    const implementationCode = await client.getBytecode({ address: implementation });
    if (!implementationCode || implementationCode === '0x') {
      throw new Error(`${label} proxy implementation has no deployed bytecode at ${implementation}`);
    }
    attestation.proxyType = 'EIP-1167';
    attestation.implementation = implementation;
    attestation.implementationRuntimeCodeHash = keccak256(implementationCode);
    attestation.implementationBytecodeBytes = (implementationCode.length - 2) / 2;
  }
  return attestation;
}

async function main() {
  const chainId = await client.getChainId();
  if (chainId !== CHAIN_ID) throw new Error(`Wrong chain: expected ${CHAIN_ID}, received ${chainId}`);

  const [tokenCode, curveCode, routerCode, wethCode] = await Promise.all([
    readCodeAttestation(TOKEN, 'tAMM token'),
    readCodeAttestation(CURVE, 'legacy curve'),
    readCodeAttestation(ROUTER, 'legacy router'),
    readCodeAttestation(WETH, 'GIWA WETH'),
  ]);
  const readBlock = await client.getBlockNumber();
  const walletAddress = process.env.TAMM_WALLET_ADDRESS
    ? getAddress(process.env.TAMM_WALLET_ADDRESS)
    : null;

  const [symbol, decimals, status, canonicalPool] = await Promise.all([
    client.readContract({ address: TOKEN, abi: erc20Abi, functionName: 'symbol' }),
    client.readContract({ address: TOKEN, abi: erc20Abi, functionName: 'decimals' }),
    client.readContract({ address: CURVE, abi: curveAbi, functionName: 'status' }),
    client.readContract({ address: CURVE, abi: curveAbi, functionName: 'canonicalPool' }),
  ]);

  const walletRead = walletAddress
    ? await Promise.all([
        client.readContract({ address: TOKEN, abi: erc20Abi, functionName: 'balanceOf', args: [walletAddress] }),
        client.readContract({ address: TOKEN, abi: erc20Abi, functionName: 'allowance', args: [walletAddress, ROUTER] }),
      ])
    : null;

  const result = {
    chainId,
    readBlock: readBlock.toString(),
    runtimeCodeAttestations: [tokenCode, curveCode, routerCode, wethCode],
    token: TOKEN,
    symbol,
    decimals,
    expectedDecimals: TOKEN_DECIMALS_REFERENCE,
    curve: CURVE,
    router: ROUTER,
    status: Number(status),
    canonicalPool,
    wallet: walletAddress && walletRead ? {
      address: walletAddress,
      balanceRaw: walletRead[0].toString(),
      balance: formatUnits(walletRead[0], decimals),
      router: ROUTER,
      allowanceRaw: walletRead[1].toString(),
      allowance: formatUnits(walletRead[1], decimals),
      sellSimulationEligibility: walletRead[0] > 0n && walletRead[1] > 0n ? 'balance-and-allowance-present; router call still requires a wallet-context simulation' : 'blocked: wallet balance or router allowance is zero',
    } : { skipped: 'Set TAMM_WALLET_ADDRESS to perform wallet-specific balance and allowance reads.' },
    route: 'blocked',
    readOnly: true,
    transactionsSent: 0,
  };

  if (Number(decimals) !== TOKEN_DECIMALS_REFERENCE) {
    throw new Error(`Unexpected tAMM decimals: expected ${TOKEN_DECIMALS_REFERENCE}, received ${decimals}`);
  }

  if (status === 1) {
    const buyInput = parseUnits('0.001', 18);
    const sellInput = parseUnits('1', decimals);
    const [buyQuote, sellQuote] = await Promise.all([
      client.readContract({
        address: CURVE, abi: curveAbi, functionName: 'quoteExactInput',
        args: [buyInput, false],
      }),
      client.readContract({
        address: CURVE, abi: curveAbi, functionName: 'quoteExactInput',
        args: [sellInput, true],
      }),
    ]);
    for (const [label, quote, requested] of [
      ['buy', buyQuote[0], buyInput],
      ['sell', sellQuote[0], sellInput],
    ]) {
      if (quote.amountIn !== requested || quote.amountLeft !== 0n || quote.amountOut <= 0n) {
        throw new Error(`${label} curve quote is partial or non-executable (amountIn=${quote.amountIn}, amountLeft=${quote.amountLeft}, amountOut=${quote.amountOut})`);
      }
    }
    result.route = 'active-curve';
    result.sampleQuotes = {
      buy: { inputWETH: '0.001', outputTAMMRaw: buyQuote[0].amountOut.toString(), outputTAMM: formatUnits(buyQuote[0].amountOut, decimals), feeRaw: buyQuote[1].toString() },
      sell: { inputTAMM: '1', outputWETHRaw: sellQuote[0].amountOut.toString(), outputWETH: formatUnits(sellQuote[0].amountOut, 18), feeRaw: sellQuote[1].toString() },
    };
  } else if (status === 3 && canonicalPool.toLowerCase() !== zeroAddress.toLowerCase()) {
    result.runtimeCodeAttestations.push(await readCodeAttestation(canonicalPool, 'canonical pool'));
    const buyInput = parseUnits('0.001', 18);
    const sellInput = parseUnits('1', decimals);
    const [buyQuote, sellQuote] = await Promise.all([
      client.readContract({ address: canonicalPool, abi: poolAbi, functionName: 'quoteExactIn', args: [WETH, buyInput] }),
      client.readContract({ address: canonicalPool, abi: poolAbi, functionName: 'quoteExactIn', args: [TOKEN, sellInput] }),
    ]);
    if (buyQuote <= 0n || sellQuote <= 0n) {
      throw new Error(`canonical-pool quote returned zero output (buy=${buyQuote}, sell=${sellQuote})`);
    }
    const simulationRecipient = getAddress('0x000000000000000000000000000000000000dEaD');
    const buyTx = buildV3NativePoolExactInput(
      canonicalPool,
      buyInput,
      (buyQuote * 9_900n) / 10_000n,
      simulationRecipient,
      BigInt(Math.floor(Date.now() / 1000) + 600),
      zeroAddress,
    );
    const buySimulation = await client.call({
      account: simulationRecipient,
      to: ROUTER,
      data: buyTx.data,
      value: buyTx.value,
    });
    result.route = 'migrated-canonical-pool';
    result.simulation = {
      buyRouterEthCall: 'success',
      from: simulationRecipient,
      to: ROUTER,
      valueWei: buyTx.value.toString(),
      returnData: buySimulation.data ?? '0x',
      sellRouterEthCall: 'not-run; requires a wallet with tAMM balance and router allowance',
    };
    result.sampleQuotes = {
      buy: { inputWETH: '0.001', outputTAMMRaw: buyQuote.toString(), outputTAMM: formatUnits(buyQuote, decimals) },
      sell: { inputTAMM: '1', outputWETHRaw: sellQuote.toString(), outputWETH: formatUnits(sellQuote, 18) },
    };
  } else {
    result.blockReason = status === 3
      ? 'Curve is marked migrated but canonicalPool is zero.'
      : `Curve status ${status.toString()} is not tradable; only status 1 (active) or status 3 with a nonzero canonicalPool is accepted.`;
  }

  console.log(JSON.stringify(result, null, 2));
  if (result.route === 'blocked') process.exitCode = 2;
}

main().catch((error) => {
  console.error(JSON.stringify({
    route: 'blocked',
    readOnly: true,
    transactionsSent: 0,
    error: error instanceof Error ? error.message : String(error),
  }, null, 2));
  process.exitCode = 1;
});
