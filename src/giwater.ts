// Giwater-verified token integration (GIWA Sepolia testnet, chain 91342).
//
// Only tokens from Giwater's official deployment manifest / developer docs
// (https://www.giwater.finance/docs/developers/addresses) are listed here:
// mock USDC, BTC, AAPL, SKHY and SPCX. They are testnet mock ERC-20s with no
// real-world value. Addresses were verified on-chain (symbol, decimals,
// bytecode) and against the seeded-pool Initialize events emitted by the
// CLPoolManager; every seeded pool ID below matches
// keccak256(abi.encode(PoolKey)).
//
// Giwater is a PancakeSwap Infinity deployment: swaps go through its
// UniversalRouter (INFI_SWAP plan) and pull the input token through Permit2.
// Quotes come from CLQuoter.quoteExactInputSingle via eth_call only.
import {
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';

export const GIWATER_CONTRACTS = {
  vault: '0xC296E1D77624BF021B6e2677b062d55e70b69Ac7',
  clPoolManager: '0x1B24bDE0c2b7fd77450A48C4f4b5db0eA4AD6bDc',
  clQuoter: '0xf93cEFbd66AB53de1c02fBeC3b7a7b7A85743C0b',
  universalRouter: '0xe958049Fee2a61F1e96243239c4d76F91B9B19b5',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
} as const satisfies Record<string, Address>;

export const GIWATER_TOKENS = {
  USDC: { address: '0xC7aA29e2FcB71c6396650F8Cc76dDA20714A5814', decimals: 6 },
  BTC: { address: '0x1f6e6ffb0fC879CEC28830531C6Ec710F6110A7E', decimals: 8 },
  AAPL: { address: '0x410432915aB0c6BA27d3B4A86B1E01b62942219F', decimals: 18 },
  SKHY: { address: '0x39f748c63E2529BF8815F6B03B8baDF4B3F03aBa', decimals: 18 },
  SPCX: { address: '0x4F7C2EBc3AaC3281B5215BE3347f793a3b7De5b6', decimals: 18 },
} as const satisfies Record<string, { address: Address; decimals: number }>;

export type GiwaterSymbol = keyof typeof GIWATER_TOKENS;
export const GIWATER_SYMBOLS = Object.keys(GIWATER_TOKENS) as GiwaterSymbol[];
export const isGiwaterSymbol = (symbol: string): symbol is GiwaterSymbol =>
  Object.prototype.hasOwnProperty.call(GIWATER_TOKENS, symbol);

export type GiwaterSeededPool = {
  /** Non-USDC token of the pair; it is always currency0, USDC currency1. */
  token: Exclude<GiwaterSymbol, 'USDC'>;
  /** LP fee in hundredths of a basis point, as set in the PoolKey. */
  fee: number;
  /** Advertised total fee tier label, e.g. "0.30%". */
  feeLabel: string;
  tickSpacing: number;
  poolId: Hex;
};

/** Seeded, hookless pools from the Giwater deployment manifest. */
export const GIWATER_SEEDED_POOLS: readonly GiwaterSeededPool[] = [
  { token: 'BTC', fee: 67, feeLabel: '0.01%', tickSpacing: 1, poolId: '0xadcd53a3f0073e0ba22616164984977bdfed3f54b0b8725f3cfc0dcf1f93a116' },
  { token: 'BTC', fee: 335, feeLabel: '0.05%', tickSpacing: 10, poolId: '0x55a43cc4160fc5d86a96757d13d3609460e7e5a3459c342cae9999d4364e965f' },
  { token: 'BTC', fee: 2011, feeLabel: '0.30%', tickSpacing: 60, poolId: '0xacbcd92a14745494c9d3302c3622b784d985c860202643d1f644b6348832b491' },
  { token: 'AAPL', fee: 2011, feeLabel: '0.30%', tickSpacing: 60, poolId: '0x26fd02bf143e669903b4c459f13f3e10417a08713b8c8d944f7becd3f2b1b1db' },
  { token: 'SPCX', fee: 2011, feeLabel: '0.30%', tickSpacing: 60, poolId: '0xe7f088000fe753330605e620d04198c29028ccb067041b24b26104dd7a2c6a7e' },
  { token: 'SKHY', fee: 2011, feeLabel: '0.30%', tickSpacing: 60, poolId: '0x13260cdead351c67beda47265ad9cf9d87dabb9fb9d95657f5ee5278deb8f3e9' },
] as const;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;

export type GiwaterPoolKey = {
  currency0: Address;
  currency1: Address;
  hooks: Address;
  poolManager: Address;
  fee: number;
  parameters: Hex;
};

export function giwaterPoolKey(pool: GiwaterSeededPool): GiwaterPoolKey {
  return {
    currency0: GIWATER_TOKENS[pool.token].address,
    currency1: GIWATER_TOKENS.USDC.address,
    hooks: ZERO_ADDRESS,
    poolManager: GIWATER_CONTRACTS.clPoolManager,
    fee: pool.fee,
    // parameters packs tick spacing into bits 16+; hook flags are zero.
    parameters: `0x${(BigInt(pool.tickSpacing) << 16n).toString(16).padStart(64, '0')}` as Hex,
  };
}

const poolKeyComponents = [
  { name: 'currency0', type: 'address' },
  { name: 'currency1', type: 'address' },
  { name: 'hooks', type: 'address' },
  { name: 'poolManager', type: 'address' },
  { name: 'fee', type: 'uint24' },
  { name: 'parameters', type: 'bytes32' },
] as const;

const pathKeyComponents = [
  { name: 'intermediateCurrency', type: 'address' },
  { name: 'fee', type: 'uint24' },
  { name: 'hooks', type: 'address' },
  { name: 'poolManager', type: 'address' },
  { name: 'hookData', type: 'bytes' },
  { name: 'parameters', type: 'bytes32' },
] as const;

export const giwaterQuoterAbi = [
  {
    type: 'function',
    name: 'quoteExactInputSingle',
    stateMutability: 'nonpayable',
    inputs: [{
      name: 'params',
      type: 'tuple',
      components: [
        { name: 'poolKey', type: 'tuple', components: poolKeyComponents },
        { name: 'zeroForOne', type: 'bool' },
        { name: 'exactAmount', type: 'uint128' },
        { name: 'hookData', type: 'bytes' },
      ],
    }],
    outputs: [
      { name: 'amountOut', type: 'uint256' },
      { name: 'gasEstimate', type: 'uint256' },
    ],
  },
] as const;

export const giwaterRouterAbi = [
  {
    type: 'function',
    name: 'execute',
    stateMutability: 'payable',
    inputs: [
      { name: 'commands', type: 'bytes' },
      { name: 'inputs', type: 'bytes[]' },
      { name: 'deadline', type: 'uint256' },
    ],
    outputs: [],
  },
] as const;

export const permit2Abi = [
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'token', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [
      { name: 'amount', type: 'uint160' },
      { name: 'expiration', type: 'uint48' },
      { name: 'nonce', type: 'uint48' },
    ],
  },
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'token', type: 'address' },
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint160' },
      { name: 'expiration', type: 'uint48' },
    ],
    outputs: [],
  },
] as const;

export type GiwaterHop = {
  pool: GiwaterSeededPool;
  from: GiwaterSymbol;
  to: GiwaterSymbol;
  amountIn: bigint;
  amountOut: bigint;
};

export type GiwaterRouteQuote = {
  amountIn: bigint;
  amountOut: bigint;
  hops: GiwaterHop[];
  routeLabel: string;
};

async function quoteSingle(
  client: PublicClient,
  pool: GiwaterSeededPool,
  from: GiwaterSymbol,
  amountIn: bigint,
): Promise<bigint> {
  const { result } = await client.simulateContract({
    address: GIWATER_CONTRACTS.clQuoter,
    abi: giwaterQuoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [{
      poolKey: giwaterPoolKey(pool),
      // currency0 is the non-USDC token, currency1 is USDC.
      zeroForOne: from !== 'USDC',
      exactAmount: amountIn,
      hookData: '0x',
    }],
  });
  return result[0];
}

/** Best quoted seeded pool for one token<->USDC hop. */
async function quoteHop(
  client: PublicClient,
  from: GiwaterSymbol,
  to: GiwaterSymbol,
  amountIn: bigint,
): Promise<GiwaterHop> {
  const token = (from === 'USDC' ? to : from) as Exclude<GiwaterSymbol, 'USDC'>;
  const candidates = GIWATER_SEEDED_POOLS.filter((pool) => pool.token === token);
  const quoted = await Promise.all(candidates.map(async (pool) => {
    try {
      return { pool, amountOut: await quoteSingle(client, pool, from, amountIn) };
    } catch {
      return null;
    }
  }));
  const best = quoted
    .filter((entry): entry is { pool: GiwaterSeededPool; amountOut: bigint } => Boolean(entry && entry.amountOut > 0n))
    .sort((a, b) => (b.amountOut > a.amountOut ? 1 : -1))[0];
  if (!best) throw new Error(`No Giwater seeded pool can quote ${from} → ${to} for this amount.`);
  return { pool: best.pool, from, to, amountIn, amountOut: best.amountOut };
}

/**
 * Quote an exact-input swap between two Giwater-verified tokens.
 * Direct token<->USDC uses the best seeded fee tier; token<->token routes
 * through USDC in two hops inside one UniversalRouter execute.
 */
export async function quoteGiwaterRoute(
  client: PublicClient,
  from: GiwaterSymbol,
  to: GiwaterSymbol,
  amountIn: bigint,
): Promise<GiwaterRouteQuote> {
  if (from === to) throw new Error('Choose two different tokens.');
  if (amountIn <= 0n) throw new Error('Enter a valid token amount.');
  const hops: GiwaterHop[] = [];
  if (from === 'USDC' || to === 'USDC') {
    hops.push(await quoteHop(client, from, to, amountIn));
  } else {
    const first = await quoteHop(client, from, 'USDC', amountIn);
    hops.push(first);
    hops.push(await quoteHop(client, 'USDC', to, first.amountOut));
  }
  const routeLabel = `Giwater · ${hops.map((hop) => `${hop.from}/${hop.to} ${hop.pool.feeLabel}`).join(' → ')}`;
  return { amountIn, amountOut: hops[hops.length - 1].amountOut, hops, routeLabel };
}

type GiwaterPathKey = {
  intermediateCurrency: Address;
  fee: number;
  hooks: Address;
  poolManager: Address;
  hookData: Hex;
  parameters: Hex;
};

function pathKeysFor(quote: GiwaterRouteQuote): GiwaterPathKey[] {
  return quote.hops.map((hop) => ({
    intermediateCurrency: GIWATER_TOKENS[hop.to].address,
    fee: hop.pool.fee,
    hooks: ZERO_ADDRESS,
    poolManager: GIWATER_CONTRACTS.clPoolManager,
    hookData: '0x',
    parameters: giwaterPoolKey(hop.pool).parameters,
  }));
}

/**
 * Build UniversalRouter.execute calldata for an exact-input Giwater swap:
 * INFI_SWAP (0x10) plan = CL_SWAP_EXACT_IN (0x07) + SETTLE_ALL (0x0c) +
 * TAKE_ALL (0x0f, guards against partial fills). The input token is pulled
 * through Permit2, so allowances must be in place before sending.
 */
export function buildGiwaterSwapCalldata(args: {
  from: GiwaterSymbol;
  to: GiwaterSymbol;
  quote: GiwaterRouteQuote;
  amountOutMinimum: bigint;
  deadline: bigint;
}): { to: Address; data: Hex } {
  const currencyIn = GIWATER_TOKENS[args.from].address;
  const currencyOut = GIWATER_TOKENS[args.to].address;
  const actions = '0x070c0f' as Hex;
  // The swap action param is abi.encode(struct) — a single tuple — matching
  // the router's abi.decode(params, (ExactInputParams)).
  const params: Hex[] = [
    encodeAbiParameters(
      [{
        name: 'params', type: 'tuple',
        components: [
          { name: 'currencyIn', type: 'address' },
          { name: 'path', type: 'tuple[]', components: pathKeyComponents },
          { name: 'amountIn', type: 'uint128' },
          { name: 'amountOutMinimum', type: 'uint128' },
        ],
      }],
      [{
        currencyIn, path: pathKeysFor(args.quote),
        amountIn: args.quote.amountIn, amountOutMinimum: args.amountOutMinimum,
      }],
    ),
    // SETTLE_ALL / TAKE_ALL params are plain (currency, amount) pairs.
    encodeAbiParameters(
      [{ name: 'currency', type: 'address' }, { name: 'maxAmount', type: 'uint256' }],
      [currencyIn, args.quote.amountIn],
    ),
    encodeAbiParameters(
      [{ name: 'currency', type: 'address' }, { name: 'minAmount', type: 'uint256' }],
      [currencyOut, args.amountOutMinimum],
    ),
  ];
  const plan = encodeAbiParameters(
    [{ name: 'actions', type: 'bytes' }, { name: 'params', type: 'bytes[]' }],
    [actions, params],
  );
  const data = encodeFunctionData({
    abi: giwaterRouterAbi,
    functionName: 'execute',
    args: ['0x10', [plan], args.deadline],
  });
  return { to: GIWATER_CONTRACTS.universalRouter, data };
}

/**
 * Pool-implied USD prices: mock USDC is the $1 reference and every other
 * Giwater token is priced by quoting a small amount into USDC through its
 * best seeded pool. Returns null per token when no quote is available.
 */
export async function fetchGiwaterUsdPrices(
  client: PublicClient,
): Promise<Record<GiwaterSymbol, number | null>> {
  const prices: Record<GiwaterSymbol, number | null> = {
    USDC: 1, BTC: null, AAPL: null, SKHY: null, SPCX: null,
  };
  const sample: Record<Exclude<GiwaterSymbol, 'USDC'>, string> = {
    BTC: '0.001', AAPL: '1', SKHY: '1', SPCX: '1',
  };
  await Promise.all((Object.keys(sample) as Exclude<GiwaterSymbol, 'USDC'>[]).map(async (symbol) => {
    try {
      const amountIn = parseUnits(sample[symbol], GIWATER_TOKENS[symbol].decimals);
      const hop = await quoteHop(client, symbol, 'USDC', amountIn);
      const usdcOut = Number(formatUnits(hop.amountOut, GIWATER_TOKENS.USDC.decimals));
      const price = usdcOut / Number(sample[symbol]);
      prices[symbol] = Number.isFinite(price) && price > 0 ? price : null;
    } catch {
      prices[symbol] = null;
    }
  }));
  return prices;
}
