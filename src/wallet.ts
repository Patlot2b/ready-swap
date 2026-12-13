// Wallet connection layer for READY SWAP.
//
// Three connection paths, all ending in a plain EIP-1193 provider so the
// existing viem custom-transport handlers work unchanged:
//   1. EIP-6963 announced wallets (icon/name/rdns from the wallet itself)
//   2. Legacy injected providers (window.ethereum / okxwallet / rabby),
//      deduplicated against the EIP-6963 list
//   3. WalletConnect v2 (QR code), loaded lazily and only when the user
//      picks it AND a project ID is configured via
//      VITE_WALLETCONNECT_PROJECT_ID. No project ID is hardcoded.
//
// This module never sees a private key or seed phrase.

export type Eip1193Provider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, cb: (...args: unknown[]) => void) => void;
  disconnect?: () => Promise<void>;
  enable?: () => Promise<string[]>;
  providers?: Eip1193Provider[];
  isOkxWallet?: boolean;
  isOKEx?: boolean;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isTrust?: boolean;
  isWalletConnect?: boolean;
};

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
    okxwallet?: Eip1193Provider;
    rabby?: Eip1193Provider;
  }
  interface WindowEventMap {
    'eip6963:announceProvider': CustomEvent<Eip6963AnnounceDetail>;
  }
}

export type Eip6963ProviderInfo = {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
};

export type Eip6963AnnounceDetail = {
  info: Eip6963ProviderInfo;
  provider: Eip1193Provider;
};

export type WalletOption = {
  /** Stable id: the wallet rdns, a legacy id, or 'walletconnect'. */
  id: string;
  name: string;
  icon?: string;
  rdns?: string;
  kind: 'injected' | 'walletconnect';
  provider?: Eip1193Provider;
};

export const GIWA_CHAIN_ID = 91342;
export const GIWA_CHAIN_HEX = `0x${GIWA_CHAIN_ID.toString(16)}`; // 0x164ce
export const GIWA_RPC_URL = 'https://sepolia-rpc.giwa.io';
export const GIWA_EXPLORER_URL = 'https://sepolia-explorer.giwa.io';

export const WALLET_CHOICE_STORAGE_KEY = 'ready-swap-wallet-choice';
export const WALLET_DISCONNECTED_STORAGE_KEY = 'ready-swap-wallet-disconnected';

export function walletConnectProjectId(): string {
  const value = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined;
  return value?.trim() ?? '';
}

/** Ask every installed wallet to announce itself via EIP-6963. */
export function requestEip6963Providers() {
  window.dispatchEvent(new Event('eip6963:requestProvider'));
}

// Known rdns -> legacy flag, used to avoid listing the same wallet twice
// when it both announces via EIP-6963 and injects a legacy provider.
const RDNS_LEGACY_FLAGS: Record<string, (provider: Eip1193Provider) => boolean> = {
  'io.metamask': provider => Boolean(provider.isMetaMask),
  'com.okex.wallet': provider => Boolean(provider.isOkxWallet || provider.isOKEx),
  'io.rabby': provider => Boolean(provider.isRabby),
  'com.trustwallet.app': provider => Boolean(provider.isTrust),
};

function legacyWalletName(provider: Eip1193Provider): string {
  if (provider.isOkxWallet || provider.isOKEx) return 'OKX Wallet';
  if (provider.isRabby) return 'Rabby Wallet';
  if (provider.isMetaMask) return 'MetaMask';
  if (provider.isTrust) return 'Trust Wallet';
  return 'Browser wallet';
}

/**
 * Legacy injected wallets, excluding any provider already announced via
 * EIP-6963 (same object, or same wallet identified by rdns/flag).
 */
export function legacyWalletOptions(announced: WalletOption[]): WalletOption[] {
  const ethereum = window.ethereum;
  const candidates = [
    window.okxwallet,
    ...(ethereum?.providers ?? []),
    window.rabby,
    ethereum,
  ].filter((provider, index, all): provider is Eip1193Provider =>
    Boolean(provider) && all.indexOf(provider) === index,
  );
  const announcedProviders = new Set(announced.map(option => option.provider));
  const announcedRdns = announced.map(option => option.rdns).filter(Boolean) as string[];
  return candidates
    .filter(provider => !announcedProviders.has(provider))
    .filter(provider => !announcedRdns.some(rdns => RDNS_LEGACY_FLAGS[rdns]?.(provider)))
    .map(provider => {
      const name = legacyWalletName(provider);
      return {
        id: `legacy:${name.toLowerCase().replace(/\s+/g, '-')}`,
        name,
        kind: 'injected' as const,
        provider,
      };
    });
}

export function walletErrorCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === 'number') return code;
    if (typeof code === 'string' && /^-?\d+$/.test(code)) return Number(code);
  }
  return undefined;
}

/** Human-friendly message for wallet request failures. */
export function friendlyWalletError(error: unknown, fallback: string): string {
  const code = walletErrorCode(error);
  if (code === 4001) return 'Connection rejected in wallet.';
  if (code === -32002) return 'A wallet request is already pending. Open your wallet and approve or reject it, then try again.';
  if (code === 4902) return 'GIWA Sepolia is not added to this wallet yet. Approve adding the network, then reconnect.';
  if (error instanceof Error && error.message && !/^(unknown|internal) error/i.test(error.message)) {
    return error.message;
  }
  return fallback;
}

/**
 * Make sure the provider is on GIWA Sepolia: switch if needed, and add the
 * chain first when the wallet does not know it yet (error 4902).
 * Throws the wallet error if the user rejects; callers decide how to
 * present a connected-but-wrong-network state.
 */
export async function ensureGiwaChain(provider: Eip1193Provider): Promise<void> {
  const current = await provider.request({ method: 'eth_chainId' }) as string;
  if (Number.parseInt(current, 16) === GIWA_CHAIN_ID) return;
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: GIWA_CHAIN_HEX }],
    });
  } catch (error) {
    if (walletErrorCode(error) !== 4902) throw error;
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: GIWA_CHAIN_HEX,
        chainName: 'GIWA Sepolia',
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [GIWA_RPC_URL],
        blockExplorerUrls: [GIWA_EXPLORER_URL],
      }],
    });
    // Some wallets add without switching; switch again (no-op if already there).
    const after = await provider.request({ method: 'eth_chainId' }) as string;
    if (Number.parseInt(after, 16) !== GIWA_CHAIN_ID) {
      await provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: GIWA_CHAIN_HEX }],
      });
    }
  }
}

let walletConnectProvider: Eip1193Provider | undefined;

/**
 * Lazily create (once) the WalletConnect v2 provider. The SDK is
 * dynamic-imported so it stays out of the initial bundle. Calling
 * enable() on the returned provider shows the QR modal.
 */
export async function getWalletConnectProvider(): Promise<Eip1193Provider> {
  if (walletConnectProvider) return walletConnectProvider;
  const projectId = walletConnectProjectId();
  if (!projectId) {
    throw new Error('WalletConnect is not configured: set VITE_WALLETCONNECT_PROJECT_ID to enable QR connections.');
  }
  const { EthereumProvider } = await import('@walletconnect/ethereum-provider');
  const provider = await EthereumProvider.init({
    projectId,
    chains: [GIWA_CHAIN_ID],
    showQrModal: true,
    rpcMap: { [GIWA_CHAIN_ID]: GIWA_RPC_URL },
    metadata: {
      name: 'READY SWAP',
      description: 'Decentralized exchange interface for the verified WETH / READY ALMM pool on GIWA Sepolia testnet.',
      url: window.location.origin,
      icons: [`${window.location.origin}/logos/ready.svg`],
    },
  });
  walletConnectProvider = provider as unknown as Eip1193Provider;
  return walletConnectProvider;
}

/** Existing WalletConnect provider instance, if one was already created. */
export function peekWalletConnectProvider(): Eip1193Provider | undefined {
  return walletConnectProvider;
}

export function forgetWalletConnectProvider() {
  walletConnectProvider = undefined;
}
