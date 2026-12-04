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

export const TOKEN_REGISTRY: readonly RegisteredToken[] = [
  {
    symbol: 'READY',
    name: 'Ready',
    address: READY_TOKEN_ADDRESS,
    decimals: null,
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
    symbol: 'TAMM',
    name: 'Ammora TAMM',
    address: '0x10B3Cc2fc981277Ada576891CF649D0ABA768B06',
    decimals: null,
    enabled: false,
    status: 'planned',
  },
  {
    symbol: 'USDC',
    name: 'USD Coin',
    address: null,
    decimals: null,
    enabled: false,
    status: 'planned',
  },
] as const;

export const ACTIVE_SWAP_TOKENS = TOKEN_REGISTRY.filter((token) => token.enabled);
