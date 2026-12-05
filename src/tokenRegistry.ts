export type RegisteredToken = {
  symbol: string;
  name: string;
  address: `0x${string}` | null;
  decimals: number | null;
  enabled: boolean;
  status: 'active' | 'planned';
};

// GIWA Sepolia token allowlist. Planned assets remain disabled until their
// official addresses, ERC-20 metadata, and Ammora token policy are verified.
export const READY_TOKEN_ADDRESS = '0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755' as const;
export const GIWA_WETH_ADDRESS = '0x4200000000000000000000000000000000000006' as const;
export const GIWA_USDC_ADDRESS = '0xC7aA29e2FcB71c6396650F8Cc76dDA20714A5814' as const;

export const TOKEN_REGISTRY: readonly RegisteredToken[] = [
  {
    symbol: 'READY',
    name: 'Ready',
    address: READY_TOKEN_ADDRESS,
    decimals: 18,
    enabled: true,
    status: 'active',
  },
  {
    symbol: 'WETH',
    name: 'Wrapped Ether',
    address: GIWA_WETH_ADDRESS,
    decimals: 18,
    enabled: true,
    status: 'active',
  },
  {
    symbol: 'USDC',
    name: 'USD Coin',
    address: GIWA_USDC_ADDRESS,
    decimals: 6,
    // Listed for discovery; trading stays disabled until the GIWA USDC pool
    // and Ammora token policy are verified.
    enabled: false,
    status: 'planned',
  },
] as const;

export const ACTIVE_SWAP_TOKENS = TOKEN_REGISTRY.filter((token) => token.enabled);
