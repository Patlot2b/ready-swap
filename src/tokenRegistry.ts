import { GIWATER_TOKENS } from './giwater';

export type RegisteredToken = {
  symbol: string;
  name: string;
  address: `0x${string}` | null;
  decimals: number | null;
  enabled: boolean;
  status: 'active' | 'planned';
  /** Which verified deployment the token trades on. */
  source: 'ammora' | 'giwater';
};

// GIWA Sepolia token allowlist. Only verified tokens are listed:
// - READY / WETH trade on the Ammora ALMM pool (Ammora Registry policy).
// - USDC / BTC / AAPL / SKHY / SPCX are Giwater's official mock test tokens
//   from its deployment manifest, trading on Giwater's seeded pools.
// Unverified app-list tokens (duplicates and test junk) are never added.
export const READY_TOKEN_ADDRESS = '0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755' as const;
export const GIWA_WETH_ADDRESS = '0x4200000000000000000000000000000000000006' as const;

export const TOKEN_REGISTRY: readonly RegisteredToken[] = [
  {
    symbol: 'READY',
    name: 'Ready',
    address: READY_TOKEN_ADDRESS,
    decimals: 18,
    enabled: true,
    status: 'active',
    source: 'ammora',
  },
  {
    symbol: 'WETH',
    name: 'Wrapped Ether',
    address: GIWA_WETH_ADDRESS,
    decimals: 18,
    enabled: true,
    status: 'active',
    source: 'ammora',
  },
  {
    symbol: 'USDC',
    name: 'Mock USD Coin · Giwater verified',
    address: GIWATER_TOKENS.USDC.address,
    decimals: GIWATER_TOKENS.USDC.decimals,
    enabled: true,
    status: 'active',
    source: 'giwater',
  },
  {
    symbol: 'BTC',
    name: 'Mock Bitcoin · Giwater verified',
    address: GIWATER_TOKENS.BTC.address,
    decimals: GIWATER_TOKENS.BTC.decimals,
    enabled: true,
    status: 'active',
    source: 'giwater',
  },
  {
    symbol: 'AAPL',
    name: 'Mock Apple · Giwater verified',
    address: GIWATER_TOKENS.AAPL.address,
    decimals: GIWATER_TOKENS.AAPL.decimals,
    enabled: true,
    status: 'active',
    source: 'giwater',
  },
  {
    symbol: 'SKHY',
    name: 'Mock SK hynix · Giwater verified',
    address: GIWATER_TOKENS.SKHY.address,
    decimals: GIWATER_TOKENS.SKHY.decimals,
    enabled: true,
    status: 'active',
    source: 'giwater',
  },
  {
    symbol: 'SPCX',
    name: 'Mock SpaceX · Giwater verified',
    address: GIWATER_TOKENS.SPCX.address,
    decimals: GIWATER_TOKENS.SPCX.decimals,
    enabled: true,
    status: 'active',
    source: 'giwater',
  },
] as const;

export const ACTIVE_SWAP_TOKENS = TOKEN_REGISTRY.filter((token) => token.enabled);
