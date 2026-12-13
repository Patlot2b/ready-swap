import { useEffect, useMemo, useRef, useState } from 'react';
import { createPublicClient, createWalletClient, custom, defineChain, erc20Abi, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, parseEventLogs, parseUnits, zeroAddress } from 'viem';
import { ALMMClient, ALMMFactoryClient, almmBinPoolAbi, almmFactoryAbi, almmPositionManagerAbi, buildRegisterStandardToken, getALMMBinIdFromPriceX128, planERC20Approvals, minOutFromSlippage } from '@ammora-protocol/sdk';
import { ArrowDownUp, ArrowLeftRight, ArrowRight, BarChart3, ChevronDown, CircleHelp, Clock3, Coins, Compass, Droplets, ExternalLink, Globe2, History, LayoutGrid, LockKeyhole, Moon, PieChart, PiggyBank, Search, Settings2, ShieldCheck, Sun, TrendingUp, Wallet, X } from 'lucide-react';
import { READY_TOKEN_ADDRESS, GIWA_WETH_ADDRESS, TOKEN_REGISTRY } from './tokenRegistry';
import { ammoraClientOptions, ammoraDeployment, ammoraRegistryAddress } from './ammoraDeployment';
import { BinScale } from './components/BinScale';
import {
  GIWATER_CONTRACTS, GIWATER_TOKENS, buildGiwaterSwapCalldata, fetchGiwaterUsdPrices,
  isGiwaterSymbol, permit2Abi, quoteGiwaterRoute, type GiwaterSymbol,
} from './giwater';
import {
  ensureGiwaChain, forgetWalletConnectProvider, friendlyWalletError,
  getWalletConnectProvider, legacyWalletOptions, peekWalletConnectProvider,
  requestEip6963Providers, walletConnectProjectId,
  WALLET_CHOICE_STORAGE_KEY, WALLET_DISCONNECTED_STORAGE_KEY,
  type Eip1193Provider, type WalletOption,
} from './wallet';
import { SwapTxLifecycle } from './components/SwapTxLifecycle';

// The provider the user explicitly picked in the wallet modal (or silently
// restored from their last choice). All handlers read it via getWalletProvider.
let activeWalletProvider: Eip1193Provider | undefined;
function getWalletProvider(): Eip1193Provider | undefined {
  return activeWalletProvider;
}
const GIWA_TESTNET_CHAIN_ID = 91342;
const giwaPublicClient = createPublicClient({
  chain: defineChain({
    id: ammoraDeployment.chain.id,
    name: ammoraDeployment.chain.name,
    nativeCurrency: ammoraDeployment.chain.nativeCurrency,
    rpcUrls: { default: { http: ammoraDeployment.chain.rpcUrls } },
  }),
  transport: http('https://sepolia-rpc.giwa.io', { retryCount: 0 }),
});
const ammoraRegistryAbi = parseAbi([
  'function isPoolTokenSupported(address token) view returns (bool)',
]);
const readyRegistrationAbi = parseAbi([
  'event StandardTokenRegistered(address indexed token,address indexed prover,uint256 probeAmount)',
  'function policy(address) view returns (uint8,bool,bool,bool)',
  'function ownerPolicyConfigured(address) view returns (bool)',
]);
async function readAmmoraTokenPolicy(baseToken: `0x${string}`, quoteToken: `0x${string}`) {
  const [baseSupported, quoteSupported] = await Promise.all([
    giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: ammoraRegistryAbi, functionName: 'isPoolTokenSupported', args: [baseToken] }),
    giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: ammoraRegistryAbi, functionName: 'isPoolTokenSupported', args: [quoteToken] }),
  ]);
  return { baseSupported, quoteSupported };
}
async function requireAmmoraTokenPolicy(baseToken: `0x${string}`, quoteToken: `0x${string}`) {
  const policy = await readAmmoraTokenPolicy(baseToken, quoteToken);
  if (!policy.baseSupported || !policy.quoteSupported) {
    throw new Error('The Ammora Registry does not support both tokens for pool trading. Check token policies; do not bypass this check.');
  }
  return policy;
}
type Tab = 'Explore' | 'Swap' | 'Pools' | 'Earn' | 'Faucet' | 'Create' | 'Portfolio' | 'More';
type SwapReview = {
  pool: string;
  inputToken: string;
  outputToken: string;
  input: string;
  output: string;
  minimum: string;
  inputRaw: string;
  outputRaw: string;
  minimumRaw: string;
  approvals: { token: string; spender: string; amount: string }[];
};

function shortAddress(value: string) { return `${value.slice(0, 6)}…${value.slice(-4)}`; }

function formatPoolSpotPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: value >= 1 ? 4 : 10,
    minimumFractionDigits: value >= 1 ? 2 : 0,
  }).format(value);
}

const LIQUIDITY_ADMIN_ADDRESSES = new Set([
  '0x1924bbe55dca0715d25f8e5c07528ecade8e725b',
  '0x4df840e837363ae6cc6f23dd9916ba25673af5c7',
]);

export default function App() {
  const [tab, setTab] = useState<Tab>('Swap');
  const [theme, setTheme] = useState<'dark' | 'light'>(() => { try { return window.localStorage.getItem('ready-swap-theme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } });
  const [exploreSearch, setExploreSearch] = useState('');
  const [poolSearch, setPoolSearch] = useState('');
  const [poolDetailsOpen, setPoolDetailsOpen] = useState(false);
  const [poolSortDescending, setPoolSortDescending] = useState(true);
  const [tokenPickerTarget, setTokenPickerTarget] = useState<'base' | 'quote' | null>(null);
  const [tokenPickerSearch, setTokenPickerSearch] = useState('');
  const [account, setAccount] = useState('');
  const canManageLiquidity = LIQUIDITY_ADMIN_ADDRESSES.has(account.toLowerCase());
  const [chainId, setChainId] = useState<number | null>(null);
  const [nativeBalance, setNativeBalance] = useState('—');
  const [exploreBalances, setExploreBalances] = useState<Record<string, string>>({});
  const [ethUsdPrice, setEthUsdPrice] = useState<number | null>(null);
  const [inputTokenBalance, setInputTokenBalance] = useState('—');
  const [outputTokenBalance, setOutputTokenBalance] = useState('—');
  const [swapQuotePreview, setSwapQuotePreview] = useState('');
  const [swapQuotePreviewStatus, setSwapQuotePreviewStatus] = useState('');
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const connecting = connectingId !== null;
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [announcedWallets, setAnnouncedWallets] = useState<WalletOption[]>([]);
  const [walletError, setWalletError] = useState('');
  const [providerVersion, setProviderVersion] = useState(0);
  const walletRestoreStarted = useRef(false);
  const announcedWalletsRef = useRef<WalletOption[]>([]);
  useEffect(() => { announcedWalletsRef.current = announcedWallets; }, [announcedWallets]);
  const [fromAmount, setFromAmount] = useState('');
  const [slippage, setSlippage] = useState('0.5');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [swapPickerTarget, setSwapPickerTarget] = useState<'input' | 'output' | null>(null);
  const [swapInSymbol, setSwapInSymbol] = useState('WETH');
  const [swapOutSymbol, setSwapOutSymbol] = useState('READY');
  const [giwaterPrices, setGiwaterPrices] = useState<Record<GiwaterSymbol, number | null>>({ USDC: 1, BTC: null, AAPL: null, SKHY: null, SPCX: null });
  const [giwaterRouteLabel, setGiwaterRouteLabel] = useState('');
  const [swapPickerSearch, setSwapPickerSearch] = useState('');
  const [heroWordIndex, setHeroWordIndex] = useState(0);
  const [portfolioTab, setPortfolioTab] = useState<'positions' | 'liquidity' | 'transactions'>('positions');
  const [poolGroup, setPoolGroup] = useState<'all' | 'verified' | 'positions'>('all');
  const [notice, setNotice] = useState('Connect your wallet to get started on GIWA Testnet.');
  const [poolAddress, setPoolAddress] = useState('');
  const [poolLoading, setPoolLoading] = useState(false);
  const [poolResult, setPoolResult] = useState<{ pair: string; binStep: string; activeBin: string; fee: string; status: string; baseToken: `0x${string}`; quoteToken: `0x${string}`; baseSymbol: string; quoteSymbol: string; baseDecimals: number; quoteDecimals: number; activeBaseReserve: string; activeQuoteReserve: string; totalBaseBalance: string; totalQuoteBalance: string; activeBinShares: string; spotPriceQuotePerBase: number; spotPriceBasePerQuote: number } | null>(null);
  const [poolError, setPoolError] = useState('');
  // Canonical ALMM order: GIWA WETH (0x42...) is below READY (0xcd...).
  const [marketBase, setMarketBase] = useState<string>(GIWA_WETH_ADDRESS);
  const [marketQuote, setMarketQuote] = useState<string>(READY_TOKEN_ADDRESS);
  const [marketBinStep, setMarketBinStep] = useState('10');
  const [marketInitialPrice, setMarketInitialPrice] = useState('');
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState('');
  const [marketResult, setMarketResult] = useState<{ route: string; existingPool: string; predictedPool: string; issues: string[]; baseSymbol: string; quoteSymbol: string; baseDecimals: number; quoteDecimals: number; basePolicySupported: boolean; quotePolicySupported: boolean; initialBinId: number | null } | null>(null);
  const [createPoolLoading, setCreatePoolLoading] = useState(false);
  const [createdPoolTx, setCreatedPoolTx] = useState('');
  const [readyProbeAmountRaw, setReadyProbeAmountRaw] = useState('1');
  const [readyRegistrationLoading, setReadyRegistrationLoading] = useState<'idle' | 'approve' | 'register'>('idle');
  const [readyRegistrationTx, setReadyRegistrationTx] = useState('');
  const [readyTokenSupported, setReadyTokenSupported] = useState<boolean | null>(null);
  const [readyWalletAllowance, setReadyWalletAllowance] = useState<bigint | null>(null);
  const [positionBaseAmount, setPositionBaseAmount] = useState('');
  const [positionQuoteAmount, setPositionQuoteAmount] = useState('');
  const [positionWidth, setPositionWidth] = useState('2');
  const [createPositionLoading, setCreatePositionLoading] = useState(false);
  const [createdPosition, setCreatedPosition] = useState<{ tokenId: string; tx: string } | null>(null);
  const [topUpTokenId, setTopUpTokenId] = useState('');
  const [topUpBaseAmount, setTopUpBaseAmount] = useState('');
  const [topUpQuoteAmount, setTopUpQuoteAmount] = useState('');
  const [topUpLoading, setTopUpLoading] = useState(false);
  const [topUpTx, setTopUpTx] = useState('');
  const [, setQuoteResult] = useState<unknown>(null);
  const [quoteDirection, setQuoteDirection] = useState<'quote-to-base' | 'base-to-quote'>('base-to-quote');
  const [quoteError, setQuoteError] = useState('');
  const [swapReview, setSwapReview] = useState<SwapReview | null>(null);
  const [swapActionLoading, setSwapActionLoading] = useState(false);
  const [swapTxHash, setSwapTxHash] = useState('');
  const [swapTxFailed, setSwapTxFailed] = useState(false);
  const [lpPositions, setLpPositions] = useState<{ tokenId: string; pool: string; lowerBinId: string; upperBinId: string; pair: string; binStep: string }[]>([]);
  const [lpLoading, setLpLoading] = useState(false);
  const [lpError, setLpError] = useState('');
  const [withdrawTokenId, setWithdrawTokenId] = useState('');
  const [withdrawSharePercent, setWithdrawSharePercent] = useState('100');
  const [withdrawLoading, setWithdrawLoading] = useState(false);
  const [withdrawTx, setWithdrawTx] = useState('');


  useEffect(() => {
    let cancelled = false;
    setReadyRegistrationTx('');
    setReadyRegistrationLoading('idle');
    setReadyWalletAllowance(null);
    setReadyTokenSupported(null);
    setLpPositions([]);
    setLpError('');
    setLpLoading(false);
    setCreatedPosition(null);
    setTopUpTx('');
    setMarketError('');
    async function refreshReadyRegistryState() {
      try {
        const token = getAddress(READY_TOKEN_ADDRESS);
        const supported = await giwaPublicClient.readContract({
          address: ammoraRegistryAddress, abi: ammoraRegistryAbi,
          functionName: 'isPoolTokenSupported', args: [token],
        });
        const allowance = account ? await giwaPublicClient.readContract({
          address: token, abi: erc20Abi, functionName: 'allowance',
          args: [getAddress(account), ammoraRegistryAddress],
        }) : null;
        if (!cancelled) {
          setReadyTokenSupported(supported);
          setReadyWalletAllowance(allowance);
        }
      } catch {
        if (!cancelled) {
          setReadyTokenSupported(null);
          setReadyWalletAllowance(null);
        }
      }
    }
    void refreshReadyRegistryState();
    return () => { cancelled = true; };
  }, [account]);
  
  useEffect(() => {
    const timer = window.setInterval(() => setHeroWordIndex(value => (value + 1) % 3), 2400);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { try { window.localStorage.setItem('ready-swap-theme', theme); } catch { /* Keep the selected theme for this session. */ } }, [theme]);

  // USD reference: ETH mid price from Hyperliquid public market data.
  // READY USD is derived from the verified WETH/READY ALMM pool spot price.
  useEffect(() => {
    let cancelled = false;
    async function refreshEthUsdPrice() {
      try {
        const response = await fetch('https://api.hyperliquid.xyz/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'allMids' }),
        });
        if (!response.ok) throw new Error('ETH price source returned HTTP ' + response.status);
        const mids = await response.json() as Record<string, string>;
        const price = Number(mids.ETH);
        if (!Number.isFinite(price) || price <= 0) throw new Error('ETH/USD mid price is unavailable.');
        if (!cancelled) setEthUsdPrice(price);
      } catch {
        // Keep the last valid quote visible during a temporary source outage.
      }
    }
    void refreshEthUsdPrice();
    const interval = window.setInterval(() => void refreshEthUsdPrice(), 30000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, []);

  // Giwater token USD prices are pool-implied: mock USDC is the $1 reference
  // and each token is quoted into USDC through its best seeded pool.
  useEffect(() => {
    let cancelled = false;
    async function refreshGiwaterPrices() {
      try {
        const prices = await fetchGiwaterUsdPrices(giwaPublicClient);
        if (!cancelled) setGiwaterPrices(prices);
      } catch { /* Keep last known prices; quotes still come from CLQuoter. */ }
    }
    void refreshGiwaterPrices();
    const interval = window.setInterval(() => void refreshGiwaterPrices(), 60000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, []);


  const isTestnet = chainId === GIWA_TESTNET_CHAIN_ID;
  const readyProbeAmountValue = /^[1-9]\d*$/.test(readyProbeAmountRaw.trim()) ? BigInt(readyProbeAmountRaw.trim()) : 0n;
  const chainLabel = chainId === null ? 'Network not connected' : isTestnet ? 'GIWA Testnet' : `Unsupported network (${chainId})`;

  // Pools now uses automatic discovery and a read-only inspector. Keep the
  // legacy market/LP handlers dormant while the separate Portfolio workflow
  // is retained; these references satisfy noUnusedLocals without exposing
  // market creation controls on the Pools page.
  void [
    nativeBalance, chainLabel,
    BarChart3, setMarketBase, setMarketQuote, setMarketBinStep, setMarketInitialPrice,
    marketLoading, marketError, createPoolLoading, createdPoolTx, setReadyProbeAmountRaw,
    readyRegistrationLoading, readyRegistrationTx, readyTokenSupported, readyWalletAllowance,
    setPositionBaseAmount, setPositionQuoteAmount, setPositionWidth, createPositionLoading,
    createdPosition, setTopUpTokenId, setTopUpBaseAmount, setTopUpQuoteAmount, topUpLoading,
    topUpTx, readyProbeAmountValue, discoverMarket, approveReadyRegistry, registerReadyToken,
    createAlmmPool, createAlmmPosition, addLiquidityToPosition,
  ];

  async function refreshWallet() {
    try {
      if (window.sessionStorage.getItem(WALLET_DISCONNECTED_STORAGE_KEY) === '1') {
        setAccount('');
        setChainId(null);
        setNativeBalance('—');
        return;
      }
    } catch { /* Continue with wallet state if session storage is unavailable. */ }
    const provider = getWalletProvider();
    if (!provider) { setAccount(''); setChainId(null); setNativeBalance('—'); return; }
    try {
      const [accounts, chain] = await Promise.all([
        provider.request({ method: 'eth_accounts' }) as Promise<string[]>,
        provider.request({ method: 'eth_chainId' }) as Promise<string>,
      ]);
      setAccount(accounts[0] ?? '');
      setChainId(Number.parseInt(chain, 16));
      if (accounts[0] && Number.parseInt(chain, 16) === GIWA_TESTNET_CHAIN_ID) {
        const rawBalance = await provider.request({ method: 'eth_getBalance', params: [accounts[0], 'latest'] }) as string;
        setNativeBalance(`${Number(formatEther(BigInt(rawBalance))).toFixed(5)} ETH`);
      } else {
        setNativeBalance('—');
      }
    } catch { setNativeBalance('—'); setNotice('Unable to read wallet state. Please check your wallet.'); }
  }

  useEffect(() => {
    if (!walletModalOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setWalletModalOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [walletModalOpen]);

  // EIP-6963 discovery: collect announced wallets for the picker modal.
  useEffect(() => {
    const onAnnounce = (event: WindowEventMap['eip6963:announceProvider']) => {
      const { info, provider } = event.detail;
      if (!info?.rdns || !provider) return;
      setAnnouncedWallets(previous => {
        const option: WalletOption = { id: info.rdns, name: info.name, icon: info.icon, rdns: info.rdns, kind: 'injected', provider };
        const existing = previous.findIndex(item => item.rdns === info.rdns);
        if (existing === -1) return [...previous, option];
        const next = [...previous];
        next[existing] = option;
        return next;
      });
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce);
    requestEip6963Providers();
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce);
  }, []);

  // Silently restore the last wallet choice (eth_accounts only, never a
  // prompt), unless the user explicitly disconnected this session.
  useEffect(() => {
    if (walletRestoreStarted.current) return;
    walletRestoreStarted.current = true;
    void (async () => {
      try {
        if (window.sessionStorage.getItem(WALLET_DISCONNECTED_STORAGE_KEY) === '1') return;
      } catch { /* Continue if storage is unavailable. */ }
      let storedChoice = '';
      try { storedChoice = window.localStorage.getItem(WALLET_CHOICE_STORAGE_KEY) ?? ''; } catch { /* ignore */ }
      // Give EIP-6963 wallets a moment to announce before matching the choice.
      await new Promise(resolve => window.setTimeout(resolve, 350));
      try {
        if (storedChoice === 'walletconnect') {
          if (!walletConnectProjectId()) return;
          const provider = await getWalletConnectProvider();
          const accounts = await provider.request({ method: 'eth_accounts' }) as string[];
          if (!accounts[0]) return;
          activeWalletProvider = provider;
          setProviderVersion(version => version + 1);
          await refreshWallet();
          return;
        }
        const options = [...announcedWalletsRef.current, ...legacyWalletOptions(announcedWalletsRef.current)];
        const ordered = storedChoice
          ? [...options.filter(option => option.id === storedChoice), ...options.filter(option => option.id !== storedChoice)]
          : options;
        for (const option of ordered) {
          if (!option.provider) continue;
          // With a stored choice, only restore that wallet; without one,
          // fall back to any already-authorized injected wallet.
          if (storedChoice && option.id !== storedChoice) continue;
          try {
            const accounts = await option.provider.request({ method: 'eth_accounts' }) as string[];
            if (!accounts[0]) continue;
            activeWalletProvider = option.provider;
            setProviderVersion(version => version + 1);
            await refreshWallet();
            return;
          } catch { /* Try the next candidate. */ }
        }
      } catch { /* Silent restore is best-effort; the picker still works. */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Bind account/chain/disconnect listeners to the ACTIVE provider only;
  // rebinding on providerVersion change cleans up the previous provider.
  useEffect(() => {
    const provider = getWalletProvider();
    if (!provider) return;
    const onAccounts = () => void refreshWallet();
    const onChain = () => void refreshWallet();
    const onDisconnect = () => {
      activeWalletProvider = undefined;
      setProviderVersion(version => version + 1);
      setAccount('');
      setChainId(null);
      setNativeBalance('—');
      setNotice('Wallet disconnected. Reconnect whenever you are ready.');
    };
    provider.on?.('accountsChanged', onAccounts);
    provider.on?.('chainChanged', onChain);
    provider.on?.('disconnect', onDisconnect);
    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
      provider.removeListener?.('disconnect', onDisconnect);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerVersion]);

  useEffect(() => {
    let cancelled = false;
    async function refreshExploreBalances() {
      if (!account || chainId !== GIWA_TESTNET_CHAIN_ID) {
        setExploreBalances({});
        return;
      }
      const entries = await Promise.all(TOKEN_REGISTRY.filter(token => token.address && token.decimals !== null).map(async token => {
        try {
          const balance = await giwaPublicClient.readContract({
            address: getAddress(token.address!),
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [getAddress(account)],
          });
          const formatted = Number(formatUnits(balance, token.decimals!)).toLocaleString(undefined, {
            maximumFractionDigits: 6,
          });
          return [token.symbol, formatted] as const;
        } catch {
          return [token.symbol, '—'] as const;
        }
      }));
      if (!cancelled) setExploreBalances(Object.fromEntries(entries));
    }
    void refreshExploreBalances();
    return () => { cancelled = true; };
  }, [account, chainId]);

  useEffect(() => {
    let cancelled = false;
    async function refreshInputTokenBalance() {
      if (!account || !isTestnet) {
        setInputTokenBalance('—');
        return;
      }
      const inputToken = TOKEN_REGISTRY.find(token => token.symbol === swapInSymbol);
      if (!inputToken?.address) { setInputTokenBalance('—'); return; }
      const inputTokenAddress = getAddress(inputToken.address);
      try {
        const [balance, decimals, symbol] = await Promise.all([
          giwaPublicClient.readContract({ address: inputTokenAddress, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(account)] }),
          giwaPublicClient.readContract({ address: inputTokenAddress, abi: erc20Abi, functionName: 'decimals' }),
          giwaPublicClient.readContract({ address: inputTokenAddress, abi: erc20Abi, functionName: 'symbol' }),
        ]);
        if (!cancelled) setInputTokenBalance(`${formatUnits(balance, decimals)} ${symbol}`);
      } catch {
        if (!cancelled) setInputTokenBalance('—');
      }
    }
    void refreshInputTokenBalance();
    return () => { cancelled = true; };
  }, [account, isTestnet, swapInSymbol]);

  useEffect(() => {
    let cancelled = false;
    async function refreshOutputTokenBalance() {
      if (!account || !isTestnet) {
        setOutputTokenBalance('—');
        return;
      }
      const outputToken = TOKEN_REGISTRY.find(token => token.symbol === swapOutSymbol);
      if (!outputToken?.address) { setOutputTokenBalance('—'); return; }
      const outputTokenAddress = getAddress(outputToken.address);
      try {
        const [balance, decimals, symbol] = await Promise.all([
          giwaPublicClient.readContract({ address: outputTokenAddress, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(account)] }),
          giwaPublicClient.readContract({ address: outputTokenAddress, abi: erc20Abi, functionName: 'decimals' }),
          giwaPublicClient.readContract({ address: outputTokenAddress, abi: erc20Abi, functionName: 'symbol' }),
        ]);
        if (!cancelled) setOutputTokenBalance(`${formatUnits(balance, decimals)} ${symbol}`);
      } catch {
        if (!cancelled) setOutputTokenBalance('—');
      }
    }
    void refreshOutputTokenBalance();
    return () => { cancelled = true; };
  }, [account, isTestnet, swapOutSymbol]);

  useEffect(() => {
    let cancelled = false;
    const amountText = fromAmount.trim();
    const giwaterPair = isGiwaterSymbol(swapInSymbol) && isGiwaterSymbol(swapOutSymbol) && swapInSymbol !== swapOutSymbol;
    const ammoraPair = (swapInSymbol === 'WETH' && swapOutSymbol === 'READY')
      || (swapInSymbol === 'READY' && swapOutSymbol === 'WETH');
    if (!ammoraPair && !giwaterPair) {
      setSwapQuotePreview('');
      setGiwaterRouteLabel('');
      setSwapQuotePreviewStatus(amountText ? 'No verified route for this pair.' : '');
      return;
    }
    if (giwaterPair) {
      if (!/^\d+(\.\d+)?$/.test(amountText) || Number(amountText) <= 0) {
        setSwapQuotePreview('');
        setSwapQuotePreviewStatus('');
        return;
      }
      setSwapQuotePreview('');
      setSwapQuotePreviewStatus('Calculating estimate…');
      const timer = setTimeout(async () => {
        try {
          const inToken = GIWATER_TOKENS[swapInSymbol as GiwaterSymbol];
          const outToken = GIWATER_TOKENS[swapOutSymbol as GiwaterSymbol];
          const amountIn = parseUnits(amountText, inToken.decimals);
          const quote = await quoteGiwaterRoute(
            giwaPublicClient, swapInSymbol as GiwaterSymbol, swapOutSymbol as GiwaterSymbol, amountIn,
          );
          if (cancelled) return;
          setGiwaterRouteLabel(quote.routeLabel);
          setSwapQuotePreview(formatUnits(quote.amountOut, outToken.decimals));
          setSwapQuotePreviewStatus(`Estimated receive: ${swapOutSymbol}`);
        } catch (error) {
          if (!cancelled) {
            setSwapQuotePreview('');
            setSwapQuotePreviewStatus(error instanceof Error ? error.message : 'Quote unavailable.');
          }
        }
      }, 450);
      return () => { cancelled = true; clearTimeout(timer); };
    }
    if (!poolResult || !isAddress(poolAddress)
      || !/^\d+(\.\d+)?$/.test(amountText) || Number(amountText) <= 0) {
      setSwapQuotePreview('');
      setSwapQuotePreviewStatus('');
      return;
    }
    setSwapQuotePreview('');
    setSwapQuotePreviewStatus('Calculating estimate…');
    const timer = setTimeout(async () => {
      try {
        const pool = getAddress(poolAddress);
        const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
        const canonical = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
        if (!canonical) throw new Error('Pool is not verified by the ALMM Factory.');
        const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
        const baseForQuote = quoteDirection === 'base-to-quote';
        const inputDecimals = baseForQuote ? poolResult.baseDecimals : poolResult.quoteDecimals;
        const outputDecimals = baseForQuote ? poolResult.quoteDecimals : poolResult.baseDecimals;
        const outputSymbol = baseForQuote ? poolResult.quoteSymbol : poolResult.baseSymbol;
        const amountIn = parseUnits(amountText, inputDecimals);
        const plan = await sdk.planSwapExactInput({
          includedAmountIn: amountIn,
          baseForQuote,
          allowPartialFill: false,
          slippageBps: Math.round(Number(slippage) * 100),
          recipient: account ? getAddress(account) : getAddress('0x000000000000000000000000000000000000dEaD'),
          deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
        });
        if (cancelled) return;
        if (plan.quote.amountInLeft > 0n) {
          setSwapQuotePreview('');
          setSwapQuotePreviewStatus('Insufficient pool liquidity for the full amount.');
        } else {
          setSwapQuotePreview(formatUnits(plan.quote.amountOut, outputDecimals));
          setSwapQuotePreviewStatus(`Estimated receive: ${outputSymbol}`);
        }
      } catch (error) {
        if (!cancelled) {
          setSwapQuotePreview('');
          setSwapQuotePreviewStatus(error instanceof Error ? error.message : 'Quote unavailable.');
        }
      }
    }, 450);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [account, isTestnet, poolResult, poolAddress, quoteDirection, fromAmount, slippage, swapInSymbol, swapOutSymbol]);

  async function disconnectWallet() {
    const provider = getWalletProvider();
    try { window.sessionStorage.setItem(WALLET_DISCONNECTED_STORAGE_KEY, '1'); } catch { /* Local UI disconnect still applies for this render. */ }
    try { window.localStorage.removeItem(WALLET_CHOICE_STORAGE_KEY); } catch { /* ignore */ }
    activeWalletProvider = undefined;
    setProviderVersion(version => version + 1);
    setAccount('');
    setChainId(null);
    setNativeBalance('—');
    setExploreBalances({});
    setInputTokenBalance('—');
    setOutputTokenBalance('—');
    setLpPositions([]);
    setLpError('');
    setSwapReview(null);
    setQuoteResult(null);
    setSwapQuotePreview('');
    setSwapQuotePreviewStatus('');
    setNotice('Wallet disconnected from READY SWAP. Reconnect whenever you are ready.');
    // End the WalletConnect session too, so the next connect starts fresh.
    if (provider && provider === peekWalletConnectProvider()) {
      forgetWalletConnectProvider();
      try { await provider.disconnect?.(); } catch { /* Session may already be gone. */ }
    } else if (provider?.disconnect && provider.isWalletConnect) {
      try { await provider.disconnect(); } catch { /* ignore */ }
    }
  }

  function openWalletModal() {
    setWalletError('');
    setWalletModalOpen(true);
    requestEip6963Providers();
  }

  // Every "Connect wallet" button opens the picker instead of silently
  // choosing a provider.
  function connectWallet() {
    openWalletModal();
  }

  async function connectWithOption(option: WalletOption) {
    if (connectingId) return;
    if (option.kind === 'walletconnect' && !walletConnectProjectId()) {
      setWalletError('WalletConnect needs a project ID before QR connections can work. Set VITE_WALLETCONNECT_PROJECT_ID (free at cloud.reown.com) in the deployment environment, then redeploy.');
      return;
    }
    setWalletError('');
    setConnectingId(option.id);
    try { window.sessionStorage.removeItem(WALLET_DISCONNECTED_STORAGE_KEY); } catch { /* Continue if storage is unavailable. */ }
    try {
      const provider = option.provider ?? await getWalletConnectProvider();
      const accounts = (option.kind === 'walletconnect' && provider.enable
        ? await provider.enable()
        : await provider.request({ method: 'eth_requestAccounts' })) as string[];
      if (!accounts?.[0]) throw new Error('No account was returned by the wallet. Unlock it and try again.');
      activeWalletProvider = provider;
      setProviderVersion(version => version + 1);
      try { window.localStorage.setItem(WALLET_CHOICE_STORAGE_KEY, option.id); } catch { /* ignore */ }
      setWalletModalOpen(false);
      try {
        await ensureGiwaChain(provider);
        setNotice('Wallet connected to GIWA Sepolia.');
      } catch (chainError) {
        setNotice(`${friendlyWalletError(chainError, 'Could not switch networks automatically.')} Transactions stay disabled until you switch to GIWA Sepolia.`);
      }
      await refreshWallet();
    } catch (error) {
      setWalletError(friendlyWalletError(error, 'Wallet connection was cancelled or failed.'));
    } finally {
      setConnectingId(null);
    }
  }

  async function requestTestnetSwitch() {
    const provider = getWalletProvider();
    if (!provider) { openWalletModal(); return; }
    try {
      await ensureGiwaChain(provider);
      await refreshWallet();
      setNotice('Wallet switched to GIWA Sepolia.');
    } catch (error) {
      setNotice(friendlyWalletError(error, 'Could not switch automatically. Add GIWA Sepolia using its official network details in your wallet, then reconnect.'));
    }
  }

  async function inspectPool(requestedPoolAddress?: string): Promise<boolean> {
    setPoolError('');
    setPoolResult(null);
    setSwapReview(null);
    setQuoteResult(null);
    const targetPoolAddress = requestedPoolAddress ?? poolAddress;
    if (!isAddress(targetPoolAddress)) {
      setPoolError('Enter a valid pool contract address.');
      return false;
    }
    setPoolLoading(true);
    try {
      const pool = getAddress(targetPoolAddress);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      const isCanonicalPool = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!isCanonicalPool) throw new Error('This address is not registered with the ALMM factory on the selected GIWA deployment.');
      const state = await sdk.getPoolState();
      const [baseSymbol, quoteSymbol, baseDecimals, quoteDecimals, activeBin, totalBaseRaw, totalQuoteRaw] = await Promise.all([
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: pool, abi: almmBinPoolAbi, functionName: 'bins', args: [state.activeId] }),
        // Pool contract balances aggregate token holdings across every bin, not just the active bin.
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'balanceOf', args: [pool] }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'balanceOf', args: [pool] }),
      ]);
      const [activeBaseRaw, activeQuoteRaw, , activeSharesRaw] = activeBin as readonly [bigint, bigint, bigint, bigint, ...unknown[]];
      setPoolResult({
        pair: `${baseSymbol} / ${quoteSymbol}`,
        binStep: String(state.binStepBps),
        activeBin: String(state.activeId),
        fee: `${state.currentFeeBps} bps`,
        status: `${String(state.status)} · factory verified`,
        baseToken: state.baseToken,
        quoteToken: state.quoteToken,
        baseSymbol,
        quoteSymbol,
        baseDecimals,
        quoteDecimals,
        activeBaseReserve: formatUnits(activeBaseRaw, baseDecimals),
        activeQuoteReserve: formatUnits(activeQuoteRaw, quoteDecimals),
        totalBaseBalance: formatUnits(totalBaseRaw, baseDecimals),
        totalQuoteBalance: formatUnits(totalQuoteRaw, quoteDecimals),
        activeBinShares: activeSharesRaw.toString(),
        spotPriceQuotePerBase: Math.pow(1 + state.binStepBps / 10_000, state.activeId) * Math.pow(10, baseDecimals - quoteDecimals),
        spotPriceBasePerQuote: 1 / (Math.pow(1 + state.binStepBps / 10_000, state.activeId) * Math.pow(10, baseDecimals - quoteDecimals)),
      });
      setQuoteResult(null);
      setQuoteError('');
      return true;
    } catch (error) {
      setPoolError(error instanceof Error ? error.message : 'Unable to read this pool as an ALMM pool.');
      return false;
    } finally {
      setPoolLoading(false);
    }
  }

  // Discover and inspect the WETH/READY 10 bps pool on page load.
  // Public reads do not require a connected wallet; write actions remain chain-guarded.
  useEffect(() => {
    let cancelled = false;
    async function autoDiscoverReadyPool() {
      try {
        const baseToken = getAddress(GIWA_WETH_ADDRESS);
        const quoteToken = getAddress(READY_TOKEN_ADDRESS);
        const factoryAddress = ammoraDeployment.contracts.liquidityMarketMaker.factory;
        const factory = new ALMMFactoryClient(giwaPublicClient, factoryAddress, ammoraClientOptions);
        const preflight = await factory.getPoolCreationPreflight({
          baseToken,
          quoteToken,
          binStepBps: 10,
          activeId: 0,
        });
        const discoveredPool = preflight.existingPool;
        if (discoveredPool.toLowerCase() === zeroAddress.toLowerCase()) {
          if (!cancelled) setNotice('WETH / READY 10 bps pool was not found in the configured ALMM Factory. No transaction was sent.');
          return;
        }
        const canonical = await giwaPublicClient.readContract({
          address: factoryAddress,
          abi: almmFactoryAbi,
          functionName: 'isPool',
          args: [discoveredPool],
        });
        if (!canonical) throw new Error('Factory returned a pool address that failed the membership check.');
        if (cancelled) return;
        setPoolAddress(discoveredPool);
        const inspected = await inspectPool(discoveredPool);
        if (!cancelled) {
          setNotice(inspected
            ? ''
            : 'WETH / READY pool was found in the Factory, but its state could not be loaded. Open Pools to see the read error.');
        }
      } catch (error) {
        if (!cancelled) setNotice(error instanceof Error
          ? `Automatic WETH / READY pool discovery failed: ${error.message}`
          : 'Automatic WETH / READY pool discovery failed. Open Pools and run Find market.');
      }
    }
    void autoDiscoverReadyPool();
    return () => { cancelled = true; };
  }, []);

  async function discoverMarket() {
    setMarketError('');
    setMarketResult(null);
    setPoolResult(null);
    setSwapReview(null);
    setQuoteResult(null);
    if (!isAddress(marketBase) || !isAddress(marketQuote)) {
      setMarketError('Enter valid ERC-20 addresses for both tokens.');
      return;
    }
    const binStepBps = Number(marketBinStep);
    if (!Number.isInteger(binStepBps) || binStepBps < 1 || binStepBps > 400) {
      setMarketError('Bin step must be an integer between 1 and 400 bps.');
      return;
    }
    const baseToken = getAddress(marketBase);
    const quoteToken = getAddress(marketQuote);
    if (BigInt(baseToken) >= BigInt(quoteToken)) {
      setMarketError('For a canonical ALMM pair, the Base address must be lower than the Quote address.');
      return;
    }
    setMarketLoading(true);
    try {
      // Verify both supplied addresses are live ERC-20 contracts before asking the ALMM factory.
      const [baseCode, quoteCode] = await Promise.all([
        giwaPublicClient.getBytecode({ address: baseToken }),
        giwaPublicClient.getBytecode({ address: quoteToken }),
      ]);
      if (!baseCode || baseCode === '0x' || !quoteCode || quoteCode === '0x') {
        throw new Error('One of the addresses has no contract bytecode on GIWA Sepolia.');
      }
      const [baseSymbol, quoteSymbol, baseDecimals, quoteDecimals] = await Promise.all([
        giwaPublicClient.readContract({ address: baseToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: quoteToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: baseToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: quoteToken, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      if (!baseSymbol.trim() || !quoteSymbol.trim() || baseDecimals > 36 || quoteDecimals > 36) {
        throw new Error('ERC-20 metadata is invalid or decimals are outside the supported validation range.');
      }
      const { baseSupported: basePolicySupported, quoteSupported: quotePolicySupported } = await readAmmoraTokenPolicy(baseToken, quoteToken);
      let initialBinId: number | null = null;
      if (/^(0|[1-9]\d*)(\.\d{1,18})?$/.test(marketInitialPrice) && Number(marketInitialPrice) > 0) {
        const initialPriceX128 = parseUnits(marketInitialPrice, 18) * 2n ** 128n * 10n ** BigInt(quoteDecimals) / (10n ** 18n * 10n ** BigInt(baseDecimals));
        initialBinId = getALMMBinIdFromPriceX128(initialPriceX128, binStepBps);
      }
      const factoryAddress = ammoraDeployment.contracts.liquidityMarketMaker.factory;
      const factory = new ALMMFactoryClient(giwaPublicClient, factoryAddress, ammoraClientOptions);
      const preflight = await factory.getPoolCreationPreflight({ baseToken, quoteToken, binStepBps, activeId: initialBinId ?? 0 });
      const existing = preflight.existingPool.toLowerCase() !== zeroAddress.toLowerCase();
      if (existing) {
        const canonical = await giwaPublicClient.readContract({ address: factoryAddress, abi: almmFactoryAbi, functionName: 'isPool', args: [preflight.existingPool] });
        if (!canonical) throw new Error('A factory key was found, but the pool address failed the factory membership check.');
        setPoolAddress(preflight.existingPool);
      }
      setMarketResult({
        route: existing ? 'existing-pool' : 'no-existing-pool',
        existingPool: existing ? preflight.existingPool : 'Not found',
        predictedPool: preflight.predictedPool,
        issues: [
          ...preflight.issues,
          ...(!basePolicySupported ? [`The Ammora Registry does not support Base token ${baseSymbol}.`] : []),
          ...(!quotePolicySupported ? [`The Ammora Registry does not support Quote token ${quoteSymbol}.`] : []),
        ],
        baseSymbol,
        quoteSymbol,
        baseDecimals,
        quoteDecimals,
        basePolicySupported,
        quotePolicySupported,
        initialBinId,
      });
    } catch (error) {
      setMarketError(error instanceof Error ? error.message : 'Market discovery failed.');
    } finally {
      setMarketLoading(false);
    }
  }

  async function approveReadyRegistry() {
    setMarketError('');
    setReadyRegistrationTx('');
    if (!account || !isTestnet || !getWalletProvider()) { setMarketError('Connect your wallet to GIWA Sepolia before approving the Registry.'); return; }
    if (!/^[1-9]\d*$/.test(readyProbeAmountRaw.trim())) { setMarketError('READY probe amount must be a positive raw-unit integer.'); return; }
    setReadyRegistrationLoading('approve');
    try {
      const token = getAddress(READY_TOKEN_ADDRESS);
      const caller = getAddress(account);
      const amount = BigInt(readyProbeAmountRaw.trim());
      const [supported, ownerConfigured, currentPolicy] = await Promise.all([
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: ammoraRegistryAbi, functionName: 'isPoolTokenSupported', args: [token] }),
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: readyRegistrationAbi, functionName: 'ownerPolicyConfigured', args: [token] }),
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: readyRegistrationAbi, functionName: 'policy', args: [token] }),
      ]);
      if (supported) { setNotice('READY is already supported by the Registry. No additional approval is required.'); return; }
      if (ownerConfigured || Number(currentPolicy[0]) !== 0) throw new Error('READY has a custom policy; standard registration approval is blocked.');
      const balance = await giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [caller] });
      if (balance < amount) throw new Error('Insufficient READY balance for the selected probe amount.');
      const allowance = await giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [caller, ammoraRegistryAddress] });
      if (allowance >= amount) { setNotice('The READY allowance for the Ammora Registry is sufficient. Continue with Register READY.'); return; }
      const plans = await planERC20Approvals(giwaPublicClient, caller, [{ token, spender: ammoraRegistryAddress, amount }]);
      const transactions = plans.flatMap(plan => plan.transactions);
      if (transactions.length === 0) { setNotice('No approval is required; the READY allowance is already sufficient.'); return; }
      if (transactions.length !== 1) throw new Error('The SDK requested more than one approval. Review or reset the allowance separately; no transaction was sent.');
      const tx = transactions[0]!;
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const [activeChain, activeAccounts] = await Promise.all([
        getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
        getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
      ]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID || activeAccounts[0]?.toLowerCase() !== caller.toLowerCase()) throw new Error('The wallet account or network changed. Reconnect before approving.');
      await giwaPublicClient.call({ account: caller, to: tx.to, data: tx.data, value: tx.value ?? 0n });
      const hash = await wallet.sendTransaction({ account: caller, chain: giwaPublicClient.chain, to: tx.to, data: tx.data, value: tx.value ?? 0n });
      setReadyRegistrationTx(hash);
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('READY approval failed. Registration was not started.');
      const confirmedAllowance = await giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [caller, ammoraRegistryAddress] });
      if (confirmedAllowance < amount) throw new Error('The approval receipt succeeded, but the Registry allowance is insufficient. Do not proceed with registration.');
      setNotice('READY approval to the Ammora Registry succeeded. Registration requires a separate action.');
    } catch (error) {
      setMarketError(error instanceof Error ? error.message : 'READY approval was cancelled or failed.');
    } finally {
      setReadyRegistrationLoading('idle');
    }
  }

  async function registerReadyToken() {
    setMarketError('');
    setReadyRegistrationTx('');
    if (!account || !isTestnet || !getWalletProvider()) { setMarketError('Connect your wallet to GIWA Sepolia before registering READY.'); return; }
    if (!/^[1-9]\d*$/.test(readyProbeAmountRaw.trim())) { setMarketError('READY probe amount must be a positive raw-unit integer.'); return; }
    setReadyRegistrationLoading('register');
    try {
      const token = getAddress(READY_TOKEN_ADDRESS);
      const caller = getAddress(account);
      const amount = BigInt(readyProbeAmountRaw.trim());
      const [supported, ownerConfigured, currentPolicy] = await Promise.all([
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: ammoraRegistryAbi, functionName: 'isPoolTokenSupported', args: [token] }),
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: readyRegistrationAbi, functionName: 'ownerPolicyConfigured', args: [token] }),
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: readyRegistrationAbi, functionName: 'policy', args: [token] }),
      ]);
      if (supported) { setNotice('READY is already supported by the Registry. No re-registration is needed.'); return; }
      if (ownerConfigured || Number(currentPolicy[0]) !== 0) throw new Error('READY already has a custom classification/policy. Standard registration is blocked to avoid overwriting that policy.');
      const balance = await giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [caller] });
      if (balance < amount) throw new Error('Insufficient READY balance for the selected probe amount.');
      const allowance = await giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [caller, ammoraRegistryAddress] });
      if (allowance < amount) throw new Error('READY approval to the Registry is insufficient. Run Approve READY first.');
      const transaction = { to: ammoraRegistryAddress, ...buildRegisterStandardToken(token, amount), value: 0n };
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const [activeChain, activeAccounts] = await Promise.all([
        getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
        getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
      ]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID || activeAccounts[0]?.toLowerCase() !== caller.toLowerCase()) throw new Error('The wallet account or network changed. Reconnect before registration.');
      await giwaPublicClient.call({ account: caller, to: transaction.to, data: transaction.data, value: transaction.value });
      const hash = await wallet.sendTransaction({ account: caller, chain: giwaPublicClient.chain, to: transaction.to, data: transaction.data, value: transaction.value });
      setReadyRegistrationTx(hash);
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success' || receipt.logs.some(log => log.removed)) throw new Error('The READY registration receipt failed or is invalid. Check the transaction; do not resubmit.');
      const canonicalBlock = await giwaPublicClient.getBlock({ blockNumber: receipt.blockNumber });
      if (canonicalBlock.hash !== receipt.blockHash) throw new Error('The registration block is not canonical. Do not resubmit until it has been reconciled.');
      const events = parseEventLogs({ abi: readyRegistrationAbi, eventName: 'StandardTokenRegistered', logs: receipt.logs }).filter(log => log.address.toLowerCase() === ammoraRegistryAddress.toLowerCase());
      if (events.length !== 1 || events[0]!.args.token.toLowerCase() !== token.toLowerCase()
        || events[0]!.args.prover.toLowerCase() !== caller.toLowerCase() || events[0]!.args.probeAmount !== amount) {
        throw new Error('The receipt does not contain a matching StandardTokenRegistered event. Do not resubmit.');
      }
      const transfers = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: receipt.logs }).filter(log => log.address.toLowerCase() === token.toLowerCase());
      if (transfers.length !== 2
        || transfers.filter(log => log.args.from.toLowerCase() === caller.toLowerCase() && log.args.to.toLowerCase() === ammoraRegistryAddress.toLowerCase() && log.args.value === amount).length !== 1
        || transfers.filter(log => log.args.from.toLowerCase() === ammoraRegistryAddress.toLowerCase() && log.args.to.toLowerCase() === caller.toLowerCase() && log.args.value === amount).length !== 1) {
        throw new Error('The READY probe transfer path does not match. Registration is not verified.');
      }
      const [callerBefore, callerAfter, registryBefore, registryAfter, policy] = await Promise.all([
        giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [caller], blockNumber: receipt.blockNumber - 1n }),
        giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [caller], blockNumber: receipt.blockNumber }),
        giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [ammoraRegistryAddress], blockNumber: receipt.blockNumber - 1n }),
        giwaPublicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [ammoraRegistryAddress], blockNumber: receipt.blockNumber }),
        giwaPublicClient.readContract({ address: ammoraRegistryAddress, abi: readyRegistrationAbi, functionName: 'policy', args: [token], blockNumber: receipt.blockNumber }),
      ]);
      if (callerBefore !== callerAfter || registryBefore !== registryAfter
        || Number(policy[0]) !== 1 || !policy[1] || !policy[2] || !policy[3]) {
        throw new Error('Registration occurred, but the exact-transfer round trip or Standard policy did not pass verification.');
      }
      setNotice('READY is registered and verified as an exact-transfer token. Run Find market again to re-check the WETH/READY pair.');
      setMarketResult(null);
      setPoolResult(null);
    } catch (error) {
      setMarketError(error instanceof Error ? error.message : 'READY registration was cancelled or failed.');
    } finally {
      setReadyRegistrationLoading('idle');
    }
  }

  async function createAlmmPool() {
    setMarketError('');
    if (!LIQUIDITY_ADMIN_ADDRESSES.has(account.toLowerCase())) { setMarketError('Pool creation is restricted to the two authorized READY SWAP liquidity wallets.'); return; }

    setCreatedPoolTx('');
    if (!account || !isTestnet || !getWalletProvider()) { setMarketError('Connect your wallet to GIWA Sepolia before creating a pool.'); return; }
    const pairTokens = [marketBase.toLowerCase(), marketQuote.toLowerCase()];
    const inactiveTokens = pairTokens.filter(address => !TOKEN_REGISTRY.some(token => token.enabled && token.address?.toLowerCase() === address));
    if (inactiveTokens.length > 0) {
      setMarketError('Pool creation is blocked: at least one token is still marked planned/disabled in the READY SWAP registry. Run Find market for read-only diagnostics; enable a token only after its Ammora policy has been verified.');
      return;
    }
    if (!marketResult || marketResult.route !== 'no-existing-pool' || marketResult.issues.length > 0) { setMarketError('Run Find market and ensure the factory preflight reports no issues.'); return; }
    setCreatePoolLoading(true);
    try {
      const [activeChain, activeAccounts] = await Promise.all([getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>, getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID || activeAccounts[0]?.toLowerCase() !== account.toLowerCase()) throw new Error('The wallet account or network changed. Reconnect to GIWA Sepolia.');
      const baseToken = getAddress(marketBase);
      const quoteToken = getAddress(marketQuote);
      if (BigInt(baseToken) >= BigInt(quoteToken)) throw new Error('The ALMM token order is not canonical. The Base address must be lower than the Quote address.');
      await requireAmmoraTokenPolicy(baseToken, quoteToken);
      const [baseCode, quoteCode] = await Promise.all([giwaPublicClient.getBytecode({ address: baseToken }), giwaPublicClient.getBytecode({ address: quoteToken })]);
      if (!baseCode || baseCode === '0x' || !quoteCode || quoteCode === '0x') throw new Error('Token bytecode was not found. Pool creation was cancelled.');
      if (!/^(0|[1-9]\d*)(\.\d{1,18})?$/.test(marketInitialPrice) || Number(marketInitialPrice) <= 0) throw new Error('Enter a valid initial price: the amount of Quote tokens per 1 Base token. Use an independent price reference.');
      const [baseDecimals, quoteDecimals] = await Promise.all([
        giwaPublicClient.readContract({ address: baseToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: quoteToken, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      const priceX128 = parseUnits(marketInitialPrice, 18) * 2n ** 128n * 10n ** BigInt(quoteDecimals) / (10n ** 18n * 10n ** BigInt(baseDecimals));
      const activeId = getALMMBinIdFromPriceX128(priceX128, Number(marketBinStep));
      if (marketResult.initialBinId === null || marketResult.initialBinId !== activeId) throw new Error('The initial price/bin changed since Find market was run. Run Find market again and review the bin before creating the pool.');
      const factoryAddress = ammoraDeployment.contracts.liquidityMarketMaker.factory;
      const factory = new ALMMFactoryClient(giwaPublicClient, factoryAddress, ammoraClientOptions);
      const creation = await factory.planCreatePool({ baseToken, quoteToken, binStepBps: Number(marketBinStep), activeId });
      if (creation.predictedPool.toLowerCase() !== marketResult.predictedPool.toLowerCase()) throw new Error('The predicted pool address changed since preflight. Run Find market again.');
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const walletAccount = getAddress(account);
      await giwaPublicClient.call({ account: walletAccount, to: creation.transaction.to, data: creation.transaction.data });
      const hash = await wallet.sendTransaction({ account: walletAccount, chain: giwaPublicClient.chain, to: creation.transaction.to, data: creation.transaction.data });
      setCreatedPoolTx(hash);
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Pool creation failed. Check transaction: ' + hash);
      const isPool = await giwaPublicClient.readContract({ address: factoryAddress, abi: almmFactoryAbi, functionName: 'isPool', args: [getAddress(creation.predictedPool)] });
      if (!isPool) throw new Error('The receipt succeeded, but the factory has not confirmed the pool. Do not resubmit. Tx: ' + hash);
      setPoolAddress(creation.predictedPool);
      setMarketResult({ ...marketResult, route: 'existing-pool', existingPool: creation.predictedPool });
      setNotice('ALMM pool created and verified by the factory. Tx: ' + hash);
    } catch (error) { setMarketError(error instanceof Error ? error.message : 'Pool creation was cancelled or failed.'); }
    finally { setCreatePoolLoading(false); }
  }

  async function createAlmmPosition() {
    setMarketError('');
    if (!LIQUIDITY_ADMIN_ADDRESSES.has(account.toLowerCase())) { setMarketError('Creating liquidity positions is restricted to the two authorized READY SWAP liquidity wallets.'); return; }

    setCreatedPosition(null);
    if (!account || !isTestnet || !getWalletProvider() || !isAddress(poolAddress)) { setMarketError('Connect your wallet to GIWA Sepolia and provide a pool address.'); return; }
    if (!/^\d+(\.\d+)?$/.test(positionBaseAmount) || !/^\d+(\.\d+)?$/.test(positionQuoteAmount) || (Number(positionBaseAmount) <= 0 && Number(positionQuoteAmount) <= 0)) { setMarketError('Enter a valid Base and/or Quote amount.'); return; }
    const width = Number(positionWidth);
    if (!Number.isInteger(width) || width < 1 || width > 32) { setMarketError('Position width must be an integer from 1 to 32 bins.'); return; }
    setCreatePositionLoading(true);
    try {
      const [activeChain, activeAccounts] = await Promise.all([getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>, getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID || activeAccounts[0]?.toLowerCase() !== account.toLowerCase()) throw new Error('The wallet account or network changed. Reconnect to GIWA Sepolia.');
      const pool = getAddress(poolAddress);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const canonical = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!canonical) throw new Error('The pool is no longer registered with the ALMM factory.');
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      const state = await sdk.getPoolState();
      await requireAmmoraTokenPolicy(state.baseToken, state.quoteToken);
      const [baseDecimals, quoteDecimals, baseSymbol, quoteSymbol] = await Promise.all([
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'symbol' }),
      ]);
      const totalBaseAmount = parseUnits(positionBaseAmount || '0', baseDecimals);
      const totalQuoteAmount = parseUnits(positionQuoteAmount || '0', quoteDecimals);
      const plan = await sdk.planCreateStrategyPosition({
        lowerBinId: state.activeId - width,
        upperBinId: state.activeId + width,
        totalBaseAmount,
        totalQuoteAmount,
        strategy: 0,
        shareSlippageBps: 100,
        maxActiveBinSlippage: 5,
        recipient: getAddress(account),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const walletAccount = getAddress(account);
      for (const requirement of plan.approvalRequirements) {
        const allowance = await giwaPublicClient.readContract({ address: requirement.token, abi: erc20Abi, functionName: 'allowance', args: [walletAccount, requirement.spender] });
        if (allowance < requirement.amount) {
          const approvalHash = await wallet.writeContract({ account: walletAccount, chain: giwaPublicClient.chain, address: requirement.token, abi: erc20Abi, functionName: 'approve', args: [requirement.spender, requirement.amount] });
          const approvalReceipt = await giwaPublicClient.waitForTransactionReceipt({ hash: approvalHash });
          if (approvalReceipt.status !== 'success') throw new Error('Token approval failed. The position was not created.');
        }
      }
      await giwaPublicClient.call({ account: walletAccount, to: plan.transaction.to, data: plan.transaction.data });
      const hash = await wallet.sendTransaction({ account: walletAccount, chain: giwaPublicClient.chain, to: plan.transaction.to, data: plan.transaction.data });
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Liquidity position creation failed. Tx: ' + hash);
      const transferAbi = [{ type: 'event', name: 'Transfer', inputs: [{ indexed: true, name: 'from', type: 'address' }, { indexed: true, name: 'to', type: 'address' }, { indexed: true, name: 'tokenId', type: 'uint256' }] }] as const;
      const minted = parseEventLogs({ abi: transferAbi, eventName: 'Transfer', logs: receipt.logs }).find(log => log.address.toLowerCase() === contracts.positionManager.toLowerCase() && log.args.from === zeroAddress && log.args.to.toLowerCase() === walletAccount.toLowerCase());
      if (!minted) throw new Error('The receipt succeeded, but the position NFT was not found. Do not resubmit. Tx: ' + hash);
      const tokenId = (minted.args as { tokenId: bigint }).tokenId.toString();
      setCreatedPosition({ tokenId, tx: hash });
      setNotice('Ammora liquidity position created and NFT verified. ' + baseSymbol + '/' + quoteSymbol + ' · ID ' + tokenId);
    } catch (error) { setMarketError(error instanceof Error ? error.message : 'Liquidity position creation failed or was cancelled.'); }
    finally { setCreatePositionLoading(false); }
  }

  async function addLiquidityToPosition() {
    setMarketError('');
    if (!LIQUIDITY_ADMIN_ADDRESSES.has(account.toLowerCase())) { setMarketError('Adding liquidity is restricted to the two authorized READY SWAP liquidity wallets.'); return; }

    setTopUpTx('');
    if (!account || !isTestnet || !getWalletProvider() || !isAddress(poolAddress)) { setMarketError('Connect your wallet to GIWA Sepolia and check the pool address.'); return; }
    if (!/^\d+$/.test(topUpTokenId) || BigInt(topUpTokenId || '0') <= 0n) { setMarketError('Enter a valid position NFT ID.'); return; }
    if (!/^\d+(\.\d+)?$/.test(topUpBaseAmount) || !/^\d+(\.\d+)?$/.test(topUpQuoteAmount) || (Number(topUpBaseAmount) <= 0 && Number(topUpQuoteAmount) <= 0)) { setMarketError('Enter a valid Base and/or Quote amount.'); return; }
    setTopUpLoading(true);
    try {
      const [activeChain, activeAccounts] = await Promise.all([getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>, getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID || activeAccounts[0]?.toLowerCase() !== account.toLowerCase()) throw new Error('The wallet account or network changed. Reconnect to GIWA Sepolia.');
      const pool = getAddress(poolAddress);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const registered = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!registered) throw new Error('The pool is not registered with the ALMM factory.');
      const tokenId = BigInt(topUpTokenId);
      const ownerAbi = [{ type: 'function', name: 'ownerOf', stateMutability: 'view', inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [{ name: '', type: 'address' }] }] as const;
      const owner = await giwaPublicClient.readContract({ address: contracts.positionManager, abi: ownerAbi, functionName: 'ownerOf', args: [tokenId] });
      const walletAccount = getAddress(account);
      if (owner.toLowerCase() !== walletAccount.toLowerCase()) throw new Error('This position NFT is not owned by the connected wallet.');
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      const [state, context] = await Promise.all([sdk.getPoolState(), sdk.getPositionContext(tokenId, walletAccount)]);
      await requireAmmoraTokenPolicy(state.baseToken, state.quoteToken);
      const binCount = Number(context.upperBinId - context.lowerBinId + 1);
      if (!Number.isInteger(binCount) || binCount < 1 || binCount > 64) throw new Error('The position range contains ' + binCount + ' bins. The SDK limits each transaction to a maximum of 64 bins.');
      const [baseDecimals, quoteDecimals] = await Promise.all([
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      const totalBaseAmount = parseUnits(topUpBaseAmount || '0', baseDecimals);
      const totalQuoteAmount = parseUnits(topUpQuoteAmount || '0', quoteDecimals);
      const weights = Array.from({ length: binCount }, (_, index) => ({
        binId: context.lowerBinId + index,
        baseWeight: 1n,
        quoteWeight: 1n,
      }));
      const plan = await sdk.planAddLiquidityByWeight({
        tokenId,
        caller: walletAccount,
        totalBaseAmount,
        totalQuoteAmount,
        weights,
        shareSlippageBps: 100,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      for (const requirement of plan.approvalRequirements) {
        const allowance = await giwaPublicClient.readContract({ address: requirement.token, abi: erc20Abi, functionName: 'allowance', args: [walletAccount, requirement.spender] });
        if (allowance < requirement.amount) {
          const approvalHash = await wallet.writeContract({ account: walletAccount, chain: giwaPublicClient.chain, address: requirement.token, abi: erc20Abi, functionName: 'approve', args: [requirement.spender, requirement.amount] });
          const approvalReceipt = await giwaPublicClient.waitForTransactionReceipt({ hash: approvalHash });
          if (approvalReceipt.status !== 'success') throw new Error('Token approval failed. Liquidity was not added.');
        }
      }
      await giwaPublicClient.call({ account: walletAccount, to: plan.transaction.to, data: plan.transaction.data });
      const hash = await wallet.sendTransaction({ account: walletAccount, chain: giwaPublicClient.chain, to: plan.transaction.to, data: plan.transaction.data });
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Adding liquidity failed. Tx: ' + hash);
      setTopUpTx(hash);
      setNotice('Liquidity successfully added to NFT position #' + topUpTokenId + '. Tx: ' + hash);
    } catch (error) { setMarketError(error instanceof Error ? error.message : 'Adding liquidity was cancelled or failed.'); }
    finally { setTopUpLoading(false); }
  }


  async function loadOwnedAlmmPositions() {
    setLpError('');
    if (!account || !isTestnet) { setLpError('Connect your wallet to GIWA Sepolia to read LP positions.'); return; }
    setLpLoading(true);
    try {
      const owner = getAddress(account);
      const manager = ammoraDeployment.contracts.liquidityMarketMaker.positionManager;
      const head = await giwaPublicClient.getBlockNumber({ cacheTime: 0 });
      const received = new Set<bigint>();
      const chunkSize = 9_000n; // Keep eth_getLogs ranges safely below GIWA RPC's 10,000-block limit.
      for (let fromBlock = ammoraDeployment.startBlock; fromBlock <= head; fromBlock += chunkSize) {
        const toBlock = fromBlock + chunkSize - 1n > head ? head : fromBlock + chunkSize - 1n;
        const logs = await giwaPublicClient.getContractEvents({
          address: manager,
          abi: [{ type: 'event', name: 'Transfer', inputs: [
            { indexed: true, name: 'from', type: 'address' },
            { indexed: true, name: 'to', type: 'address' },
            { indexed: true, name: 'tokenId', type: 'uint256' },
          ] }] as const,
          eventName: 'Transfer',
          args: { to: owner },
          fromBlock,
          toBlock,
        });
        for (const log of logs) if (log.args.tokenId !== undefined) received.add(log.args.tokenId);
      }
      const owned: { tokenId: string; pool: string; lowerBinId: string; upperBinId: string; pair: string; binStep: string }[] = [];
      for (const tokenId of [...received].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) {
        const currentOwner = await giwaPublicClient.readContract({
          address: manager, abi: almmPositionManagerAbi, functionName: 'ownerOf', args: [tokenId], blockNumber: head,
        });
        if (currentOwner.toLowerCase() !== owner.toLowerCase()) continue;
        const position = await giwaPublicClient.readContract({
          address: manager, abi: almmPositionManagerAbi, functionName: 'positions', args: [tokenId], blockNumber: head,
        });
        const poolAddress = getAddress(position[0]);
        const poolClient = new ALMMClient(giwaPublicClient, poolAddress, manager, ammoraDeployment.contracts.liquidityMarketMaker.binLens, ammoraClientOptions);
        const poolState = await poolClient.getPoolState();
        const [baseSymbol, quoteSymbol] = await Promise.all([
          giwaPublicClient.readContract({ address: poolState.baseToken, abi: erc20Abi, functionName: 'symbol', blockNumber: head }),
          giwaPublicClient.readContract({ address: poolState.quoteToken, abi: erc20Abi, functionName: 'symbol', blockNumber: head }),
        ]);
        owned.push({
          tokenId: tokenId.toString(),
          pool: poolAddress,
          lowerBinId: position[1].toString(),
          upperBinId: position[2].toString(),
          pair: `${baseSymbol} / ${quoteSymbol}`,
          binStep: String(poolState.binStepBps),
        });
      }
      setLpPositions(owned);
      setNotice(owned.length ? `Found ${owned.length} ALMM position(s) owned by this wallet.` : 'This wallet does not currently own any ALMM position NFTs.');
    } catch (error) {
      setLpError(error instanceof Error ? error.message : 'Failed to read position NFT transfer history.');
    } finally { setLpLoading(false); }
  }

  async function withdrawAlmmLiquidity() {
    setLpError('');
    setWithdrawTx('');
    if (!account || !isTestnet || !getWalletProvider()) { setLpError('Connect your wallet to GIWA Sepolia first.'); return; }
    if (!/^\d+$/.test(withdrawTokenId) || BigInt(withdrawTokenId || '0') <= 0n) { setLpError('Enter a valid position NFT ID.'); return; }
    const sharePercent = Number(withdrawSharePercent);
    if (!Number.isFinite(sharePercent) || sharePercent <= 0 || sharePercent > 100) { setLpError('Withdrawal percentage must be greater than 0% and no more than 100%.'); return; }
    setWithdrawLoading(true);
    try {
      const [activeChain, activeAccounts] = await Promise.all([
        getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
        getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
      ]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID || activeAccounts[0]?.toLowerCase() !== account.toLowerCase()) {
        throw new Error('The wallet account or network changed. Reconnect to GIWA Sepolia.');
      }
      const walletAccount = getAddress(account);
      const tokenId = BigInt(withdrawTokenId);
      const position = lpPositions.find(item => item.tokenId === withdrawTokenId);
      if (!position) throw new Error('This NFT is not in the wallet position list. Refresh Portfolio and select a listed ID.');
      const manager = ammoraDeployment.contracts.liquidityMarketMaker.positionManager;
      const owner = await giwaPublicClient.readContract({ address: manager, abi: almmPositionManagerAbi, functionName: 'ownerOf', args: [tokenId] });
      if (owner.toLowerCase() !== walletAccount.toLowerCase()) throw new Error('The connected wallet does not own this position NFT.');
      const pool = getAddress(position.pool);
      const registered = await giwaPublicClient.readContract({
        address: ammoraDeployment.contracts.liquidityMarketMaker.factory,
        abi: almmFactoryAbi, functionName: 'isPool', args: [pool],
      });
      if (!registered) throw new Error('The position pool is not registered with this ALMM factory deployment.');
      const sdk = new ALMMClient(giwaPublicClient, pool, manager, ammoraDeployment.contracts.liquidityMarketMaker.binLens, ammoraClientOptions);
      const plan = await sdk.planRemovePositionLiquidity({
        tokenId,
        shareBps: Math.round(sharePercent * 100),
        caller: walletAccount,
        recipient: walletAccount,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      if (!plan.transactions.length) throw new Error('The SDK did not generate a withdrawal transaction. No transaction was sent.');
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      for (const transaction of plan.transactions) {
        await giwaPublicClient.call({
          account: walletAccount,
          to: transaction.to,
          data: transaction.data,
          value: transaction.value ?? 0n,
        });
        const hash = await wallet.sendTransaction({
          account: walletAccount,
          chain: giwaPublicClient.chain,
          to: transaction.to,
          data: transaction.data,
          value: transaction.value ?? 0n,
        });
        const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') throw new Error('Liquidity withdrawal failed. Check the transaction and do not resubmit automatically: ' + hash);
        setWithdrawTx(hash);
      }
      setNotice(`The ${sharePercent}% withdrawal request for NFT position #${withdrawTokenId} was confirmed.`);
      await loadOwnedAlmmPositions();
    } catch (error) {
      setLpError(error instanceof Error ? error.message : 'Liquidity withdrawal was cancelled or failed.');
    } finally { setWithdrawLoading(false); }
  }


  // Giwater exact-input swap through its seeded pools (UniversalRouter +
  // Permit2). Mirrors the Ammora flow: fresh quote, balance check, exact
  // approvals, wallet simulation, explicit confirmations, receipt check.
  async function prepareGiwaterSwap() {
    const from = swapInSymbol as GiwaterSymbol;
    const to = swapOutSymbol as GiwaterSymbol;
    const inToken = GIWATER_TOKENS[from];
    const outToken = GIWATER_TOKENS[to];
    const amountIn = parseUnits(fromAmount, inToken.decimals);
    const balance = await giwaPublicClient.readContract({
      address: inToken.address, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(account)],
    });
    if (balance < amountIn) throw new Error(`Insufficient ${from} balance for the entered amount.`);
    const slippageBps = Math.round(Number(slippage) * 100);
    if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10000) throw new Error('Invalid slippage value.');
    const quote = await quoteGiwaterRoute(giwaPublicClient, from, to, amountIn);
    const minimumOut = (quote.amountOut * BigInt(10000 - slippageBps)) / 10000n;
    const review: SwapReview = {
      pool: GIWATER_CONTRACTS.universalRouter,
      inputToken: inToken.address,
      outputToken: outToken.address,
      input: `${formatUnits(amountIn, inToken.decimals)} ${from}`,
      output: `${formatUnits(quote.amountOut, outToken.decimals)} ${to}`,
      minimum: `${formatUnits(minimumOut, outToken.decimals)} ${to}`,
      inputRaw: amountIn.toString(),
      outputRaw: quote.amountOut.toString(),
      minimumRaw: minimumOut.toString(),
      approvals: [
        { token: inToken.address, spender: GIWATER_CONTRACTS.permit2, amount: amountIn.toString() },
        { token: inToken.address, spender: GIWATER_CONTRACTS.universalRouter, amount: amountIn.toString() },
      ],
    };
    setGiwaterRouteLabel(quote.routeLabel);
    setSwapReview(review);
    await executeGiwaterSwap(review);
  }

  async function executeGiwaterSwap(review: SwapReview) {
    const from = swapInSymbol as GiwaterSymbol;
    const to = swapOutSymbol as GiwaterSymbol;
    const inToken = GIWATER_TOKENS[from];
    const amountIn = BigInt(review.inputRaw);
    const walletAccount = getAddress(account);
    const [activeChain, activeAccounts] = await Promise.all([
      getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
      getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
    ]);
    if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID
      || activeAccounts[0]?.toLowerCase() !== account.toLowerCase()) {
      throw new Error('Wallet account or network changed. Reconnect to GIWA Sepolia and prepare the swap again.');
    }
    // Re-quote immediately before signing; abort if output fell below the
    // reviewed minimum.
    const quote = await quoteGiwaterRoute(giwaPublicClient, from, to, amountIn);
    if (quote.amountOut < BigInt(review.minimumRaw)) {
      setSwapReview(null);
      throw new Error('The price moved below your reviewed minimum. Prepare a new quote and review the latest details.');
    }
    const slippageBps = Math.round(Number(slippage) * 100);
    const minimumOut = (quote.amountOut * BigInt(10000 - slippageBps)) / 10000n;
    const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
    // 1) Exact ERC-20 allowance to Permit2.
    const erc20Allowance = await giwaPublicClient.readContract({
      address: inToken.address, abi: erc20Abi, functionName: 'allowance',
      args: [walletAccount, GIWATER_CONTRACTS.permit2],
    });
    if (erc20Allowance < amountIn) {
      const hash = await wallet.writeContract({
        account: walletAccount, chain: giwaPublicClient.chain,
        address: inToken.address, abi: erc20Abi, functionName: 'approve',
        args: [GIWATER_CONTRACTS.permit2, amountIn],
      });
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Permit2 approval transaction failed. Swap was not submitted.');
    }
    // 2) Exact Permit2 allowance for the UniversalRouter, short expiry.
    const [permitAmount, permitExpiration] = await giwaPublicClient.readContract({
      address: GIWATER_CONTRACTS.permit2, abi: permit2Abi, functionName: 'allowance',
      args: [walletAccount, inToken.address, GIWATER_CONTRACTS.universalRouter],
    });
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (permitAmount < amountIn || Number(permitExpiration) <= nowSeconds + 60) {
      const hash = await wallet.writeContract({
        account: walletAccount, chain: giwaPublicClient.chain,
        address: GIWATER_CONTRACTS.permit2, abi: permit2Abi, functionName: 'approve',
        args: [inToken.address, GIWATER_CONTRACTS.universalRouter, amountIn, nowSeconds + 1800],
      });
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Permit2 allowance transaction failed. Swap was not submitted.');
    }
    const [chainBeforeSwap, accountsBeforeSwap] = await Promise.all([
      getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
      getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
    ]);
    if (Number.parseInt(chainBeforeSwap, 16) !== GIWA_TESTNET_CHAIN_ID
      || accountsBeforeSwap[0]?.toLowerCase() !== account.toLowerCase()) {
      throw new Error('The wallet changed after approval. Swap cancelled; check the network and account before preparing again.');
    }
    const call = buildGiwaterSwapCalldata({
      from, to, quote, amountOutMinimum: minimumOut,
      deadline: BigInt(nowSeconds + 1200),
    });
    // Wallet-side simulation before anything is sent.
    await giwaPublicClient.call({ account: walletAccount, to: call.to, data: call.data });
    const hash = await wallet.sendTransaction({
      account: walletAccount, chain: giwaPublicClient.chain, to: call.to, data: call.data,
    });
    setSwapTxHash(hash);
    const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Swap transaction reverted: ${hash}`);
    setSwapTxFailed(false);
    setNotice(`Swap successful. Tx: ${hash}`);
    setSwapReview(null);
    await refreshWallet();
  }

  async function prepareSwap() {
    setQuoteError('');
    setSwapReview(null);
    setSwapTxHash('');
    setSwapTxFailed(false);
    if (!account || !isTestnet) { setQuoteError('Connect your wallet to GIWA Sepolia first.'); return; }
    if (!/^\d+(\.\d+)?$/.test(fromAmount) || Number(fromAmount) <= 0) { setQuoteError('Enter a valid token amount.'); return; }
    const giwaterPair = isGiwaterSymbol(swapInSymbol) && isGiwaterSymbol(swapOutSymbol) && swapInSymbol !== swapOutSymbol;
    const ammoraPair = (swapInSymbol === 'WETH' && swapOutSymbol === 'READY')
      || (swapInSymbol === 'READY' && swapOutSymbol === 'WETH');
    if (!ammoraPair && !giwaterPair) { setQuoteError('No verified route for this pair. WETH/READY trades on Ammora; BTC, USDC, AAPL, SKHY and SPCX trade on Giwater pools.'); return; }
    if (giwaterPair) {
      setSwapActionLoading(true);
      try {
        await prepareGiwaterSwap();
      } catch (error) {
        setSwapTxFailed(true);
        setQuoteError(error instanceof Error ? error.message : 'Unable to prepare the Giwater swap.');
      } finally {
        setSwapActionLoading(false);
      }
      return;
    }
    if (!poolResult || !isAddress(poolAddress)) { setQuoteError('Find and inspect an ALMM pool in the Pools tab first.'); return; }
    setSwapActionLoading(true);
    try {
      const pool = getAddress(poolAddress);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const canonical = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!canonical) throw new Error('The pool is not registered with the selected ALMM Factory.');
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      const livePoolState = await sdk.getPoolState();
      if (livePoolState.baseToken.toLowerCase() !== poolResult.baseToken.toLowerCase()
        || livePoolState.quoteToken.toLowerCase() !== poolResult.quoteToken.toLowerCase()) {
        throw new Error('The pool token pair changed or the pool address does not match the inspection result. Inspect the pool again.');
      }
      const baseForQuote = quoteDirection === 'base-to-quote';
      const inputDecimals = baseForQuote ? poolResult.baseDecimals : poolResult.quoteDecimals;
      const outputDecimals = baseForQuote ? poolResult.quoteDecimals : poolResult.baseDecimals;
      const inputSymbol = baseForQuote ? poolResult.baseSymbol : poolResult.quoteSymbol;
      const outputSymbol = baseForQuote ? poolResult.quoteSymbol : poolResult.baseSymbol;
      const includedAmountIn = parseUnits(fromAmount, inputDecimals);
      const inputTokenAddress = baseForQuote ? poolResult.baseToken : poolResult.quoteToken;
      const outputTokenAddress = baseForQuote ? poolResult.quoteToken : poolResult.baseToken;
      const inputBalance = await giwaPublicClient.readContract({
        address: inputTokenAddress, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(account)],
      });
      if (inputBalance < includedAmountIn) throw new Error(`Insufficient ${inputSymbol} balance for the entered amount.`);
      const slippageBps = Math.round(Number(slippage) * 100);
      if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10000) throw new Error('Invalid slippage value.');
      const plan = await sdk.planSwapExactInput({
        includedAmountIn,
        baseForQuote,
        allowPartialFill: false,
        slippageBps,
        recipient: getAddress(account),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      if (plan.quote.amountInLeft > 0n) throw new Error('Pool liquidity is insufficient to fill the entire amount. The full swap was cancelled.');
      const minimumOut = minOutFromSlippage(plan.quote.amountOut, BigInt(slippageBps));
      const review: SwapReview = {
        pool,
        inputToken: inputTokenAddress,
        outputToken: outputTokenAddress,
        input: `${formatUnits(includedAmountIn, inputDecimals)} ${inputSymbol}`,
        output: `${formatUnits(plan.quote.amountOut, outputDecimals)} ${outputSymbol}`,
        minimum: `${formatUnits(minimumOut, outputDecimals)} ${outputSymbol}`,
        inputRaw: includedAmountIn.toString(),
        outputRaw: plan.quote.amountOut.toString(),
        minimumRaw: minimumOut.toString(),
        approvals: plan.approvalRequirements.map((item) => ({
          token: item.token,
          spender: item.spender,
          amount: item.amount.toString(),
        })),
      };
      setSwapReview(review);
      await executeSwap(review);
    } catch (error) {
      setQuoteError(error instanceof Error ? error.message : 'Unable to prepare the swap.');
    } finally {
      setSwapActionLoading(false);
    }
  }

  async function executeSwap(reviewOverride?: SwapReview) {
    const activeReview = reviewOverride ?? swapReview;
    setQuoteError('');
    if (!activeReview || !account || !isTestnet || !getWalletProvider()) {
      setQuoteError('Swap review is unavailable or the wallet is not connected to GIWA Sepolia.');
      return;
    }
    setSwapActionLoading(true);
    try {
      const [activeChain, activeAccounts] = await Promise.all([
        getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
        getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
      ]);
      if (Number.parseInt(activeChain, 16) !== GIWA_TESTNET_CHAIN_ID
        || activeAccounts[0]?.toLowerCase() !== account.toLowerCase()) {
        throw new Error('Wallet account atau network berubah. Sambungkan kembali ke GIWA Sepolia dan siapkan ulang swap.');
      }
      const pool = getAddress(activeReview.pool);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const canonical = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!canonical) throw new Error('The pool is no longer registered with the factory.');
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      const livePoolState = await sdk.getPoolState();
      await requireAmmoraTokenPolicy(livePoolState.baseToken, livePoolState.quoteToken);
      const expectedInputToken = quoteDirection === 'base-to-quote' ? livePoolState.baseToken : livePoolState.quoteToken;
      const expectedOutputToken = quoteDirection === 'base-to-quote' ? livePoolState.quoteToken : livePoolState.baseToken;
      if (expectedInputToken.toLowerCase() !== activeReview.inputToken.toLowerCase()
        || expectedOutputToken.toLowerCase() !== activeReview.outputToken.toLowerCase()) {
        setSwapReview(null);
        throw new Error('The pool token pair does not match the review. Swap cancelled; inspect the pool again and prepare a new quote.');
      }
      const baseForQuote = quoteDirection === 'base-to-quote';
      const slippageBps = Math.round(Number(slippage) * 100);
      const plan = await sdk.planSwapExactInput({
        includedAmountIn: BigInt(activeReview.inputRaw),
        baseForQuote,
        allowPartialFill: false,
        slippageBps,
        recipient: getAddress(account),
        deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
      });
      const freshMinimum = minOutFromSlippage(plan.quote.amountOut, BigInt(slippageBps));
      const freshApprovals = plan.approvalRequirements.map((item) => ({
        token: item.token.toLowerCase(), spender: item.spender.toLowerCase(), amount: item.amount.toString(),
      }));
      const reviewedApprovals = activeReview.approvals.map((item) => ({
        token: item.token.toLowerCase(), spender: item.spender.toLowerCase(), amount: item.amount,
      }));
      if (plan.quote.amountInLeft > 0n || plan.quote.amountOut.toString() !== activeReview.outputRaw
        || freshMinimum.toString() !== activeReview.minimumRaw
        || JSON.stringify(freshApprovals) !== JSON.stringify(reviewedApprovals)) {
        setSwapReview(null);
        throw new Error('The price, minimum output, or approval changed. Prepare a new quote and review the latest details.');
      }
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const walletAccount = getAddress(account);
      for (const requirement of plan.approvalRequirements) {
        const allowance = await giwaPublicClient.readContract({
          address: requirement.token,
          abi: erc20Abi,
          functionName: 'allowance',
          args: [walletAccount, requirement.spender],
        });
        if (allowance < requirement.amount) {
          const hash = await wallet.writeContract({
            account: walletAccount,
            chain: giwaPublicClient.chain,
            address: requirement.token,
            abi: erc20Abi,
            functionName: 'approve',
            args: [requirement.spender, requirement.amount],
          });
          const approvalReceipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
          if (approvalReceipt.status !== 'success') throw new Error('Approval transaction failed. Swap was not submitted.');
        }
      }
      const [chainBeforeSwap, accountsBeforeSwap] = await Promise.all([
        getWalletProvider()!.request({ method: 'eth_chainId' }) as Promise<string>,
        getWalletProvider()!.request({ method: 'eth_accounts' }) as Promise<string[]>,
      ]);
      if (Number.parseInt(chainBeforeSwap, 16) !== GIWA_TESTNET_CHAIN_ID
        || accountsBeforeSwap[0]?.toLowerCase() !== account.toLowerCase()) {
        throw new Error('The wallet changed after approval. Swap cancelled; check the network and account before preparing again.');
      }
      await giwaPublicClient.call({
        account: walletAccount,
        to: plan.transaction.to,
        data: plan.transaction.data,
      });
      const hash = await wallet.sendTransaction({
        account: walletAccount,
        chain: giwaPublicClient.chain,
        to: plan.transaction.to,
        data: plan.transaction.data,
      });
      setSwapTxHash(hash);
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`Swap transaction reverted: ${hash}`);
      // The ALMM exact-input transaction encodes the reviewed minimum output.
      // A successful on-chain receipt means the contract accepted that minimum;
      // avoid extra historical balanceOf calls because GIWA RPC may not serve
      // eth_call at a specific block and can falsely return "block not found".
      setSwapTxFailed(false);
      setNotice(`Swap successful. Tx: ${hash}`);
      setSwapReview(null);
      await refreshWallet();
    } catch (error) {
      setSwapTxFailed(true);
      setQuoteError(error instanceof Error ? error.message : 'Swap failed or was cancelled in the wallet.');
    } finally {
      setSwapActionLoading(false);
    }
  }

  function switchSwapDirection() {
    setSwapInSymbol(swapOutSymbol);
    setSwapOutSymbol(swapInSymbol);
    setQuoteDirection((current) => current === 'base-to-quote' ? 'quote-to-base' : 'base-to-quote');
    setSwapReview(null);
    setQuoteResult(null);
    setQuoteError('');
    setFromAmount('');
  }


  const injectedWalletOptions = useMemo(
    () => [...announcedWallets, ...legacyWalletOptions(announcedWallets)],
    [announcedWallets, walletModalOpen],
  );
  const walletOptions: WalletOption[] = [
    ...injectedWalletOptions,
    { id: 'walletconnect', name: 'WalletConnect', kind: 'walletconnect' },
  ];
  const navItems: { name: Tab; icon: typeof ArrowLeftRight }[] = [
    { name: 'Explore', icon: Compass }, { name: 'Swap', icon: ArrowLeftRight }, { name: 'Pools', icon: Droplets }, { name: 'Earn', icon: PiggyBank }, { name: 'Faucet', icon: Coins },
  ];
  const bottomNavItems: { name: Tab; icon: typeof ArrowLeftRight }[] = [
    { name: 'Swap', icon: ArrowLeftRight }, { name: 'Pools', icon: Droplets }, { name: 'Portfolio', icon: PieChart }, { name: 'Earn', icon: PiggyBank }, { name: 'Faucet', icon: Coins },
  ];
  const heroWords = ['READY', 'liquidity', 'everything on GIWA'];
  const filteredSwapPickerTokens = TOKEN_REGISTRY.filter(token => token.enabled && token.address
    && `${token.name} ${token.symbol} ${token.address}`.toLowerCase().includes(swapPickerSearch.trim().toLowerCase()));
  const selectSwapToken = (symbol: string) => {
    // WETH/READY trades on the Ammora ALMM pool (direction state); Giwater
    // tokens trade on Giwater seeded pools. Cross pairs have no verified
    // route and are shown as such instead of quoting a fake price.
    let nextIn = swapInSymbol;
    let nextOut = swapOutSymbol;
    if (swapPickerTarget === 'input') {
      nextIn = symbol;
      if (symbol === swapOutSymbol) nextOut = swapInSymbol;
    } else {
      nextOut = symbol;
      if (symbol === swapInSymbol) nextIn = swapOutSymbol;
    }
    setSwapInSymbol(nextIn);
    setSwapOutSymbol(nextOut);
    if (nextIn === 'WETH' && nextOut === 'READY') setQuoteDirection('base-to-quote');
    if (nextIn === 'READY' && nextOut === 'WETH') setQuoteDirection('quote-to-base');
    setSwapReview(null);
    setQuoteError('');
    setSwapPickerTarget(null);
  };
  const tradeToken = (symbol: string) => {
    if (isGiwaterSymbol(symbol)) {
      setSwapInSymbol(symbol);
      setSwapOutSymbol(symbol === 'USDC' ? 'BTC' : 'USDC');
    } else if (symbol === 'READY') {
      setSwapInSymbol('READY'); setSwapOutSymbol('WETH'); setQuoteDirection('quote-to-base');
    } else {
      setSwapInSymbol('WETH'); setSwapOutSymbol('READY'); setQuoteDirection('base-to-quote');
    }
    setSwapReview(null);
    setQuoteError('');
    setTab('Swap');
  };
  const filteredExploreTokens = useMemo(() => TOKEN_REGISTRY.filter(token => `${token.name} ${token.symbol} ${token.address ?? ''}`.toLowerCase().includes(exploreSearch.trim().toLowerCase())), [exploreSearch]);
  const filteredPoolMatches = !poolResult || `${poolResult.pair} ${poolAddress}`.toLowerCase().includes(poolSearch.trim().toLowerCase());
  const filteredPickerTokens = TOKEN_REGISTRY.filter(token => token.enabled && token.source === 'ammora' && token.address && `${token.name} ${token.symbol} ${token.address}`.toLowerCase().includes(tokenPickerSearch.trim().toLowerCase()));
  const swapInputSymbol = swapInSymbol;
  const swapOutputSymbol = swapOutSymbol;
  const isGiwaterPair = isGiwaterSymbol(swapInSymbol) && isGiwaterSymbol(swapOutSymbol) && swapInSymbol !== swapOutSymbol;
  const isAmmoraPair = (swapInSymbol === 'WETH' && swapOutSymbol === 'READY')
    || (swapInSymbol === 'READY' && swapOutSymbol === 'WETH');
  const hasVerifiedRoute = isAmmoraPair || isGiwaterPair;
  const swapRouteLabel = isGiwaterPair
    ? (giwaterRouteLabel || 'Giwater · seeded pools')
    : isAmmoraPair ? 'ALMM · Exact-input' : 'No verified route';

  const hasVerifiedReadyPool = Boolean(poolResult
    && poolResult.baseToken.toLowerCase() === GIWA_WETH_ADDRESS.toLowerCase()
    && poolResult.quoteToken.toLowerCase() === READY_TOKEN_ADDRESS.toLowerCase()
    && Number.isFinite(poolResult.spotPriceQuotePerBase)
    && poolResult.spotPriceQuotePerBase > 0);
  const readyUsdPrice = hasVerifiedReadyPool && ethUsdPrice
    ? ethUsdPrice / poolResult!.spotPriceQuotePerBase
    : null;
  const formatUsdPrice = (value: number | null) => value !== null && Number.isFinite(value) && value > 0
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: value >= 1 ? 2 : 8 }).format(value)
    : '—';
  // Whole-pool estimate from the pool contract's on-chain ERC-20 balances (all bins).
  const wholePoolLockedUsd = hasVerifiedReadyPool && ethUsdPrice && readyUsdPrice && poolResult
    ? Number(poolResult.totalBaseBalance) * ethUsdPrice + Number(poolResult.totalQuoteBalance) * readyUsdPrice
    : null;
  // Keep the active-bin subtotal separate so it is not confused with the full pool.
  const activeBinLockedUsd = hasVerifiedReadyPool && ethUsdPrice && readyUsdPrice && poolResult
    ? Number(poolResult.activeBaseReserve) * ethUsdPrice + Number(poolResult.activeQuoteReserve) * readyUsdPrice
    : null;
  const tokenUsdPrice = (symbol: string) => symbol === 'WETH' ? ethUsdPrice
    : symbol === 'READY' ? readyUsdPrice
    : isGiwaterSymbol(symbol) ? giwaterPrices[symbol] : null;

  // --- Rebuild derived UI values (display only; no transaction logic) ---
  const inputBalanceNumeric = /^\d+(\.\d+)?/.test(inputTokenBalance)
    ? inputTokenBalance.match(/^\d+(\.\d+)?/)![0] : '';
  const applyPercentOfBalance = (percent: number) => {
    if (!inputBalanceNumeric) return;
    const decimals = TOKEN_REGISTRY.find(token => token.symbol === swapInSymbol)?.decimals ?? 18;
    try {
      const raw = parseUnits(inputBalanceNumeric, decimals);
      const portion = percent >= 100 ? raw : (raw * BigInt(percent)) / 100n;
      setFromAmount(formatUnits(portion, decimals));
      setSwapReview(null);
      setQuoteError('');
    } catch { /* Unparseable balance string; leave the amount unchanged. */ }
  };
  const priceImpactPct = (() => {
    const amountIn = Number(fromAmount);
    const amountOut = Number(swapQuotePreview);
    if (!(amountIn > 0) || !(amountOut > 0)) return null;
    if (isGiwaterPair) {
      const inUsd = tokenUsdPrice(swapInSymbol);
      const outUsd = tokenUsdPrice(swapOutSymbol);
      if (!inUsd || !outUsd) return null;
      return (1 - (amountOut * outUsd) / (amountIn * inUsd)) * 100;
    }
    if (!poolResult) return null;
    const spotRate = quoteDirection === 'base-to-quote'
      ? poolResult.spotPriceQuotePerBase : poolResult.spotPriceBasePerQuote;
    if (!(spotRate > 0)) return null;
    return (1 - (amountOut / amountIn) / spotRate) * 100;
  })();
  const priceImpactClass = priceImpactPct === null ? ''
    : priceImpactPct < 1 ? 'impact-good' : priceImpactPct < 3 ? 'impact-warn' : 'impact-bad';
  const estimatedMinimumReceive = swapQuotePreview && Number(swapQuotePreview) > 0
    ? String(parseFloat((Number(swapQuotePreview) * (1 - Number(slippage) / 100)).toPrecision(8)))
    : '';
  const binScaleProps = poolResult ? {
    activeBin: Number(poolResult.activeBin),
    binStepBps: Number(poolResult.binStep),
    spotPriceQuotePerBase: poolResult.spotPriceQuotePerBase,
    baseSymbol: poolResult.baseSymbol,
    quoteSymbol: poolResult.quoteSymbol,
    activeBaseReserve: poolResult.activeBaseReserve,
    activeQuoteReserve: poolResult.activeQuoteReserve,
  } : null;



  return (
    <div className={`app-shell theme-${theme} tab-${tab.toLowerCase()}`}>
      <div className="bg-glow" aria-hidden="true" />
      <header className="topbar">
        <a className="brand" href="#top" aria-label="READY SWAP home" onClick={(e) => { e.preventDefault(); setTab('Swap'); }}>
          <span className="brand-mark"><ArrowLeftRight size={20} /></span>
          <span className="brand-text">READY<span className="brand-light"> SWAP</span><small>GIWA · ALMM DEX</small></span>
        </a>
        <nav className="top-nav" aria-label="Main navigation">
          {navItems.map(({ name, icon: Icon }) => (
            <button key={name} type="button" className={`top-nav-item ${tab === name || (name === 'Pools' && tab === 'Create') || (name === 'Earn' && tab === 'Portfolio') ? 'active' : ''}`}
              onClick={() => setTab(name)} aria-current={tab === name ? 'page' : undefined}>
              <Icon size={15} /><span>{name}</span>
            </button>
          ))}
        </nav>
        <div className="top-actions">
          <button type="button" className="theme-toggle" onClick={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <span className={`network-pill ${account && !isTestnet ? 'warn' : ''}`}><span className="pulse-dot" />{account && !isTestnet ? 'Wrong network' : 'GIWA Sepolia'}</span>
          {account ? (
            <>
              <button type="button" className="wallet-button" onClick={() => setNotice(`Connected wallet: ${account}`)}>
                <Wallet size={15} />{shortAddress(account)}
              </button>
              <button type="button" className="wallet-disconnect" onClick={disconnectWallet}>Disconnect</button>
            </>
          ) : (
            <button type="button" className="wallet-button" onClick={connectWallet} disabled={connecting}>
              <Wallet size={15} />{connecting ? 'Connecting…' : 'Connect wallet'}
            </button>
          )}
        </div>
      </header>

      <main id="top" className="main-content">
        {notice && tab !== 'Swap' && (
          <div className="notice" role="status">
            <CircleHelp size={16} /><span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} aria-label="Dismiss notice"><X size={15} /></button>
          </div>
        )}

        {tab === 'Swap' && (
          <>
          <section className="hero-band">
            <div className="eyebrow"><span className="eyebrow-line" />READY SWAP · GIWA SEPOLIA TESTNET</div>
            <h1>Swap into <span className="hero-rotator" key={heroWordIndex}>{heroWords[heroWordIndex]}</span><span className="heading-period">.</span></h1>
            <p>Trade WETH and READY on the factory-verified ALMM pool, or Giwater-verified BTC, USDC, AAPL, SKHY and SPCX on Giwater seeded pools — every quote, approval and minimum output shown before your wallet signs.</p>
            <div className="hero-ctas">
              <a className="primary-button hero-cta" href="#swap-card">Start swapping <ArrowRight size={16} /></a>
              <button type="button" className="secondary-button hero-cta" onClick={() => setTab('Pools')}>Explore pools</button>
              <button type="button" className="ghost-button hero-cta" onClick={() => setTab('Faucet')}><Coins size={15} /> Get test ETH</button>
            </div>
            <div className="hero-stats">
              <div><span>Pool price</span><b>{hasVerifiedReadyPool ? `1 WETH = ${formatPoolSpotPrice(poolResult!.spotPriceQuotePerBase)} READY` : poolLoading ? <span className="skeleton skeleton-text" aria-label="Loading pool price" /> : '—'}</b></div>
              <div><span>READY / USD</span><b>{readyUsdPrice ? formatUsdPrice(readyUsdPrice) : poolLoading ? <span className="skeleton skeleton-text" aria-label="Loading READY price" /> : '—'}</b></div>
              <div><span>Pool value (est.)</span><b>{wholePoolLockedUsd ? formatUsdPrice(wholePoolLockedUsd) : poolLoading ? <span className="skeleton skeleton-text" aria-label="Loading pool value" /> : '—'}</b></div>
              <div><span>Active bin</span><b>{poolResult ? `${poolResult.activeBin} · ${poolResult.binStep} bps` : poolLoading ? <span className="skeleton skeleton-text" aria-label="Loading active bin" /> : '—'}</b></div>
            </div>
          </section>
          <section className="swap-layout">
            <div className="swap-card" id="swap-card">
              <div className="card-top">
                <div><h2>Swap</h2><p>Sell one token, buy another</p></div>
                <button type="button" className="icon-button" onClick={() => setSettingsOpen(!settingsOpen)} aria-label="Swap settings" aria-expanded={settingsOpen}><Settings2 size={18} /></button>
              </div>
              {settingsOpen && (
                <div className="settings-panel">
                  <label>Slippage tolerance</label>
                  <div className="slippage-options">
                    {['0.1', '0.5', '1.0'].map(v => (
                      <button key={v} type="button" className={slippage === v ? 'selected' : ''} onClick={() => setSlippage(v)}>{v}%</button>
                    ))}
                    <label className="slippage-custom">
                      <input value={slippage} inputMode="decimal" aria-label="Custom slippage percent"
                        onChange={e => { const v = e.target.value; if (/^\d*(\.\d*)?$/.test(v)) setSlippage(v); }} />
                      <span>%</span>
                    </label>
                  </div>
                  <p>Your swap reverts if the price moves more than this before it fills. The minimum you receive is shown before signing.</p>
                </div>
              )}

              <div className="amount-panel">
                <div className="amount-label"><span>Sell</span><span>Balance {inputTokenBalance}</span></div>
                <div className="amount-row">
                  <input value={fromAmount} onChange={e => { setFromAmount(e.target.value); setSwapReview(null); setQuoteError(''); }} placeholder="0.0" inputMode="decimal" aria-label="Amount to swap" />
                  <button type="button" className="token-select" onClick={() => { setSwapPickerTarget('input'); setSwapPickerSearch(''); }} aria-haspopup="dialog">
                    <img className="swap-token-logo" src={swapInputSymbol === 'USDCR' ? '/logos/usdcr-v2.svg' : `/logos/${swapInputSymbol.toLowerCase()}.svg`} alt="" aria-hidden="true" />
                    {swapInputSymbol}<ChevronDown size={15} />
                  </button>
                </div>
                <div className="percent-row" aria-label="Amount as percentage of balance">
                  {[25, 50, 75, 100].map(pct => (
                    <button key={pct} type="button" className="percent-button" disabled={!inputBalanceNumeric} onClick={() => applyPercentOfBalance(pct)}>
                      {pct === 100 ? 'MAX' : `${pct}%`}
                    </button>
                  ))}
                </div>
                <div className="amount-foot"><span>Amount in</span><span>{isGiwaterPair ? 'Giwater verified' : isAmmoraPair ? 'Verified pool' : 'No verified route'}</span></div>
              </div>

              <div className="switch-wrap">
                <button type="button" className="switch-button" onClick={switchSwapDirection} aria-label="Switch tokens" title="Switch tokens" aria-pressed={quoteDirection === 'quote-to-base'}>
                  <ArrowDownUp size={17} />
                </button>
              </div>

              <div className="amount-panel">
                <div className="amount-label"><span>Buy</span><span>Balance {outputTokenBalance}</span></div>
                <div className="amount-row">
                  <input value={swapReview?.output ?? (swapQuotePreview ? swapQuotePreview : '')} readOnly placeholder="0.0" aria-label="Estimated receive amount" />
                  <button type="button" className="token-select muted" onClick={() => { setSwapPickerTarget('output'); setSwapPickerSearch(''); }} aria-haspopup="dialog">
                    <img className="swap-token-logo" src={swapOutputSymbol === 'USDCR' ? '/logos/usdcr-v2.svg' : `/logos/${swapOutputSymbol.toLowerCase()}.svg`} alt="" aria-hidden="true" />
                    {swapOutputSymbol}<ChevronDown size={15} />
                  </button>
                </div>
                <div className="amount-foot"><span>Estimated amount</span><span>{swapReview ? 'Review prepared' : swapQuotePreviewStatus || 'Enter amount for estimate'}</span></div>
              </div>

              <div className="trade-details">
                <div><span>Pool price</span><b>{isGiwaterPair ? swapRouteLabel : hasVerifiedReadyPool ? '1 WETH = ' + formatPoolSpotPrice(poolResult!.spotPriceQuotePerBase) + ' READY' : '—'}</b></div>
                <div><span>USD reference</span><b>{'1 ' + swapInputSymbol + ' ≈ ' + formatUsdPrice(tokenUsdPrice(swapInputSymbol)) + ' · 1 ' + swapOutputSymbol + ' ≈ ' + formatUsdPrice(tokenUsdPrice(swapOutputSymbol))}</b></div>
                <div><span>Price impact (vs spot, incl. fee)</span><b className={priceImpactClass}>{priceImpactPct === null ? '—' : priceImpactPct.toFixed(2) + '%'}</b></div>
                <div><span>Slippage tolerance</span><b>{slippage}%</b></div>
                <div><span>Network fee</span><b>—</b></div>
                <div><span>Route</span><b>{swapRouteLabel}</b></div>
              </div>

              {!swapReview && swapQuotePreview && (
                <div className="pre-sign-summary" aria-label="Review before signing">
                  <div className="pre-sign-title">Review before signing</div>
                  <div><span>You send</span><b>{fromAmount} {swapInputSymbol}</b></div>
                  <div><span>Estimated receive</span><b>{swapQuotePreview} {swapOutputSymbol}</b></div>
                  <div><span>Minimum receive ({slippage}% slippage)</span><b>{estimatedMinimumReceive} {swapOutputSymbol}</b></div>
                  <div><span>Route</span><b>{isGiwaterPair ? swapRouteLabel : 'ALMM · Exact-input · ' + (poolResult ? poolResult.pair : '—')}</b></div>
                  <p>Final quote, approvals and minimum output are rechecked in your wallet flow before anything is submitted.</p>
                </div>
              )}

              <button type="button" className="primary-button swap-cta" onClick={() => { if (!account) openWalletModal(); else if (!isTestnet) void requestTestnetSwitch(); else void prepareSwap(); }} disabled={swapActionLoading || connecting || Boolean(account && isTestnet && (!hasVerifiedRoute || (isAmmoraPair && !poolResult)))}>
                {swapActionLoading ? 'Preparing…' : !account ? 'Connect wallet to swap' : !isTestnet ? 'Switch to GIWA Sepolia' : !hasVerifiedRoute ? 'No verified route' : 'READY SWAP'}
              </button>

              <SwapTxLifecycle
                hasQuote={Boolean(swapQuotePreview || swapReview)}
                quoteCalculating={swapQuotePreviewStatus === 'Calculating estimate…'}
                actionLoading={swapActionLoading}
                txHash={swapTxHash}
                txFailed={swapTxFailed}
                hasError={Boolean(quoteError)}
              />
              {quoteError && <p className="pool-error" role="alert">{quoteError}</p>}

              {swapReview && (
                <div className="detail-list pre-sign-summary">
                  <div className="pre-sign-title">Review before signing</div>
                  <div><span>Pool</span><b>{shortAddress(swapReview.pool)}</b></div>
                  <div><span>Input</span><b>{swapReview.input}</b></div>
                  <div><span>Estimated output</span><b>{swapReview.output}</b></div>
                  <div><span>Minimum received</span><b>{swapReview.minimum}</b></div>
                  <div><span>Approval requirements</span><b>{swapReview.approvals.length ? swapReview.approvals.map(a => `${shortAddress(a.token)} → ${shortAddress(a.spender)} · ${a.amount}`).join('; ') : 'None'}</b></div>
                </div>
              )}

              {swapTxHash && (
                <div className="swap-transaction" role="status" aria-live="polite">
                  <div className="swap-transaction-heading"><b>{swapTxFailed ? 'Transaction failed' : swapActionLoading ? 'Transaction pending' : 'Transaction submitted'}</b><span>Hash</span></div>
                  <code className="swap-transaction-hash">{swapTxHash}</code>
                  <div className="swap-transaction-actions">
                    <button type="button" className="secondary-button" onClick={() => { void navigator.clipboard?.writeText(swapTxHash).then(() => setNotice('Transaction hash copied.')).catch(() => setNotice('Could not copy automatically. Select and copy the hash above.')); }}>Copy hash</button>
                    <a className="secondary-button" href={'https://sepolia-explorer.giwa.io/tx/' + swapTxHash} target="_blank" rel="noreferrer">View on explorer ↗</a>
                  </div>
                </div>
              )}
              {account && !isTestnet && <button type="button" className="secondary-button full" onClick={requestTestnetSwitch}>Switch wallet to GIWA Testnet</button>}
            </div>

            <aside className="price-panel" aria-label="Live prices and pool state">
              <div className="price-panel-head"><h2><TrendingUp size={17} /> Live prices</h2><span className="live-dot-label"><span className="pulse-dot" />GIWA Sepolia</span></div>
              {poolLoading && !poolResult ? (
                <div className="skeleton-stack" aria-label="Loading live prices">
                  <span className="skeleton skeleton-row" /><span className="skeleton skeleton-row" /><span className="skeleton skeleton-row" />
                </div>
              ) : (
                <ul className="price-list">
                  {TOKEN_REGISTRY.map(token => (
                    <li key={token.symbol}>
                      <button type="button" className="price-row" onClick={() => setTab('Explore')}>
                        <img className="token-avatar small" src={`/logos/${token.symbol.toLowerCase()}.svg`} alt="" loading="lazy" />
                        <span className="price-row-meta"><b>{token.symbol}</b><small>{token.name}</small></span>
                        <span className="price-row-value"><b>{formatUsdPrice(tokenUsdPrice(token.symbol))}</b><small>{token.address ? shortAddress(token.address) : 'Not configured'}</small></span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="price-panel-stats">
                <div><span>Pool</span><b>{poolResult ? poolResult.pair : 'Discovering…'}</b></div>
                <div><span>Pool value (est.)</span><b>{formatUsdPrice(wholePoolLockedUsd)}</b></div>
                <div><span>Active bin</span><b>{poolResult ? `${poolResult.activeBin} · ${poolResult.binStep} bps` : '—'}</b></div>
                <div><span>Route</span><b>{swapRouteLabel}</b></div>
              </div>
              {binScaleProps
                ? <BinScale {...binScaleProps} />
                : <div className="bin-scale bin-scale-empty">{poolLoading ? 'Discovering the verified WETH / READY pool…' : 'Bin scale appears once the verified pool state loads.'}</div>}
              <div className="safety-note"><LockKeyhole size={13} /> Only verified pools are supported: WETH/READY on Ammora ALMM, and Giwater-verified tokens on Giwater seeded pools via Permit2. Approvals are limited to the planned amounts, quotes are rechecked before submission, and the wallet requests confirmation for every transaction.</div>
            </aside>
          </section>
          {swapPickerTarget && (
            <div className="modal-backdrop" role="presentation" onClick={() => setSwapPickerTarget(null)}>
              <section className="modal" role="dialog" aria-modal="true" aria-label="Select a token" onClick={e => e.stopPropagation()}>
                <div className="modal-head">
                  <div><b>Select a token</b><small>Verified registry tokens on GIWA Sepolia</small></div>
                  <button type="button" onClick={() => setSwapPickerTarget(null)} aria-label="Close token selector">×</button>
                </div>
                <div className="quick-picks" aria-label="Quick picks">
                  {TOKEN_REGISTRY.filter(token => token.enabled).map(token => (
                    <button key={token.symbol} type="button" className="quick-pick" onClick={() => selectSwapToken(token.symbol)}>
                      <img src={`/logos/${token.symbol.toLowerCase()}.svg`} alt="" />{token.symbol}
                    </button>
                  ))}
                </div>
                <label className="search-box"><Search size={16} /><input autoFocus value={swapPickerSearch} onChange={e => setSwapPickerSearch(e.target.value)} placeholder="Search name, symbol or address" aria-label="Search tokens" /></label>
                <div className="modal-list">
                  {filteredSwapPickerTokens.map(token => (
                    <button type="button" className="modal-row" key={token.symbol} onClick={() => selectSwapToken(token.symbol)}>
                      <img src={`/logos/${token.symbol.toLowerCase()}.svg`} alt="" />
                      <span><b>{token.symbol}</b><small>{token.name} · {token.address ? shortAddress(token.address) : ''}</small></span>
                      <span className="modal-row-price"><b>{formatUsdPrice(tokenUsdPrice(token.symbol))}</b><small>{account ? `${exploreBalances[token.symbol] ?? '—'} ${token.symbol}` : 'GIWA Sepolia'}</small></span>
                    </button>
                  ))}
                  {filteredSwapPickerTokens.length === 0 && <p className="readonly-note">No verified tokens match your search.</p>}
                </div>
                <p className="readonly-note">Only verified tokens trade here: WETH/READY via Ammora policy, BTC/USDC/AAPL/SKHY/SPCX via Giwater's official deployment. Cross pairs without a verified pool show no route. Always check the contract address.</p>
              </section>
            </div>
          )}
          </>
        )}

        {tab === 'Explore' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />GIWA SEPOLIA</div><h1>Explore tokens<span className="heading-period">.</span></h1><p>Verified assets only: Ammora ALMM tokens plus Giwater-verified mock tokens (testnet, no real value).</p></div>
              <label className="search-box"><Search size={17} />
                <input value={exploreSearch} onChange={e => setExploreSearch(e.target.value)} placeholder="Search tokens" aria-label="Search tokens" />
                {exploreSearch && <button type="button" className="search-clear" onClick={() => setExploreSearch('')} aria-label="Clear token search"><X size={15} /></button>}
              </label>
            </div>
            <div className="stats-strip">
              <div><span>Pool value (est.)</span><b>{formatUsdPrice(wholePoolLockedUsd)}</b></div>
              <div><span>READY price</span><b>{formatUsdPrice(readyUsdPrice)}</b></div>
              <div><span>WETH price</span><b>{formatUsdPrice(ethUsdPrice)}</b></div>
              <div><span>24h volume</span><b>Not indexed yet</b></div>
            </div>
            <div className="explore-summary">
              <span>{filteredExploreTokens.length} of {TOKEN_REGISTRY.length} tokens</span>
              <span>USD: Hyperliquid ETH mid · READY from WETH/READY pool · Giwater tokens pool-implied vs mock USDC</span>
            </div>
            {filteredExploreTokens.length ? (
              <div className="token-grid">
                {filteredExploreTokens.map(token => (
                  <article className="token-card" key={token.symbol}>
                    <div className="token-card-top">
                      <img className="token-avatar" src={token.symbol === 'USDCR' ? '/logos/usdcr-v2.svg' : `/logos/${token.symbol.toLowerCase()}.svg`} alt={`${token.symbol} logo`} loading="lazy" />
                      <div className="token-meta"><b>{token.name}</b><span>{token.symbol}</span></div>
                      <span className={`status-pill ${token.enabled ? 'good' : ''}`}>{token.source === 'giwater' ? 'Giwater verified' : token.enabled ? 'Active' : 'Planned'}</span>
                    </div>
                    <div className="token-card-price"><span>Price USD</span><strong>{formatUsdPrice(tokenUsdPrice(token.symbol))}</strong></div>
                    <div className="token-card-rows">
                      <div><span>Balance</span><b>{!account ? '—' : chainId !== GIWA_TESTNET_CHAIN_ID ? 'Switch network' : `${exploreBalances[token.symbol] ?? 'Loading…'} ${token.symbol}`}</b></div>
                      <div><span>Contract</span><b>{token.address ? shortAddress(token.address) : 'Not configured'}</b></div>
                    </div>
                    <button type="button" className="secondary-button full" onClick={() => tradeToken(token.symbol)}>Trade {token.symbol}</button>
                  </article>
                ))}
              </div>
            ) : (
              <div className="empty-card">
                <Search size={22} /><b>No matching tokens</b>
                <span>Try another token name, symbol, or contract address.</span>
                <button type="button" className="secondary-button" onClick={() => setExploreSearch('')}>Clear search</button>
              </div>
            )}
            <div className="market-table-wrap">
              <h2>Markets</h2>
              <table className="market-table">
                <thead><tr><th>Token</th><th>Price</th><th>Pool value</th><th>24h volume</th><th>Your balance</th><th aria-label="Trade" /></tr></thead>
                <tbody>
                  {filteredExploreTokens.map(token => (
                    <tr key={token.symbol}>
                      <td><span className="market-token"><img className="token-avatar small" src={`/logos/${token.symbol.toLowerCase()}.svg`} alt="" loading="lazy" /><span><b>{token.symbol}</b><small>{token.name} · {token.address ? shortAddress(token.address) : 'Not configured'}</small></span></span></td>
                      <td>{formatUsdPrice(tokenUsdPrice(token.symbol))}</td>
                      <td>{token.symbol === 'READY' || token.symbol === 'WETH' ? formatUsdPrice(wholePoolLockedUsd) : '—'}</td>
                      <td>Not indexed yet</td>
                      <td>{account && isTestnet ? `${exploreBalances[token.symbol] ?? '—'} ${token.symbol}` : '—'}</td>
                      <td><button type="button" className="secondary-button" onClick={() => tradeToken(token.symbol)}>Trade</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === 'Pools' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />ALMM · FACTORY VERIFIED</div><h1>Liquidity pools<span className="heading-period">.</span></h1><p>Verified pools on GIWA Sepolia. Analytics appear only when reliable on-chain data exists.</p></div>
            </div>
            <div className="stats-grid">
              <div className="stat-card wide"><span>Total Pool Value (USD)</span><strong>{formatUsdPrice(wholePoolLockedUsd)}</strong><small>{wholePoolLockedUsd !== null ? 'Estimate from on-chain WETH + READY balances held by the pool contract' : 'Waiting for verified WETH/READY and USD prices'}</small></div>
              <div className="stat-card"><span>24h Volume</span><strong>—</strong><small>Not indexed yet</small></div>
              <div className="stat-card"><span>24h Fees</span><strong>—</strong><small>Not indexed yet</small></div>
              <div className="stat-card"><span>Pools</span><strong>{poolResult ? '1' : '—'}</strong><small>Factory verified</small></div>
              <div className="stat-card"><span>APR</span><strong>—</strong><small>Not indexed yet</small></div>
              <div className="stat-card"><span>Pool price</span><strong>{hasVerifiedReadyPool ? formatPoolSpotPrice(poolResult!.spotPriceQuotePerBase) : '—'}</strong><small>READY per 1 WETH</small></div>
              <div className="stat-card"><span>Active bin</span><strong>{poolResult ? poolResult.activeBin : '—'}</strong><small>{poolResult ? `${poolResult.binStep} bps bin step` : 'Waiting for pool state'}</small></div>
            </div>
            <div className="toolbar">
              <div className="group-chips" role="tablist" aria-label="Pool groups">
                {([['all', 'All pools'], ['verified', 'Verified'], ['positions', 'My positions']] as const).map(([value, label]) => (
                  <button key={value} type="button" role="tab" aria-selected={poolGroup === value} className={poolGroup === value ? 'selected' : ''} onClick={() => setPoolGroup(value)}>{label}</button>
                ))}
              </div>
              <label className="search-box grow"><Search size={17} /><input value={poolSearch} onChange={e => setPoolSearch(e.target.value)} placeholder="Search for pools" aria-label="Search pools" /></label>
              <button type="button" className="sort-button" onClick={() => setPoolSortDescending(value => !value)}>↕ TVL {poolSortDescending ? '↓' : '↑'}</button>
              <button type="button" className="primary-button create-pool-button" onClick={() => setTab('Create')}>+ Create Pool</button>
            </div>
            {poolGroup === 'positions' && lpPositions.length === 0 && (
              <div className="status-card">{account ? 'No LP positions loaded yet. Open Earn or Portfolio and refresh your positions.' : 'Connect your wallet to see pools where you hold a position.'} <button type="button" className="secondary-button" onClick={() => setTab('Earn')}>Go to Earn</button></div>
            )}
            {poolLoading && !poolResult && <div className="skeleton-stack" aria-label="Loading pools"><span className="skeleton skeleton-row tall" /><span className="skeleton skeleton-row tall" /></div>}
            {poolError && <p className="pool-error" role="alert">{poolError}</p>}
            {poolResult && filteredPoolMatches && poolGroup !== 'positions' && (
              <div className="pool-card">
                <button type="button" className="pool-row" onClick={() => setPoolDetailsOpen(value => !value)} aria-expanded={poolDetailsOpen} aria-label={`Show ${poolResult.pair} pool details`}>
                  <span className="pool-pair-logos">
                    <img src={poolResult.baseSymbol === 'WETH' ? '/logos/weth.svg' : `/logos/${poolResult.baseSymbol.toLowerCase()}.svg`} alt="" />
                    <img src={poolResult.quoteSymbol === 'READY' ? '/logos/ready.svg' : `/logos/${poolResult.quoteSymbol.toLowerCase()}.svg`} alt="" />
                  </span>
                  <span className="pool-row-main">
                    <b>{poolResult.pair}</b>
                    <small>ALMM · {poolResult.binStep} bps bin step · fee {poolResult.fee} · {shortAddress(poolAddress)}</small>
                  </span>
                  <span className="pool-row-metric"><small>Pool value</small><b>{formatUsdPrice(wholePoolLockedUsd)}</b></span>
                  <span className="pool-row-metric"><small>APR</small><b>—</b></span>
                  <ChevronDown size={18} className={poolDetailsOpen ? 'chev open' : 'chev'} />
                </button>
                {poolDetailsOpen && (
                  <section className="pool-detail" aria-label="Pool details">
                    <div className="detail-list">
                      <div className="pre-sign-title">WETH/READY pool details</div>
                      <div><span>Pool address</span><b>{poolAddress}</b></div>
                      <div><span>Active Bin</span><b>{poolResult.activeBin}</b></div>
                      <div><span>Bin Step</span><b>{poolResult.binStep} bps</b></div>
                      <div><span>Spot price</span><b>1 {poolResult.baseSymbol} = {formatPoolSpotPrice(poolResult.spotPriceQuotePerBase)} {poolResult.quoteSymbol}</b></div>
                      <div><span>Inverse price</span><b>1 {poolResult.quoteSymbol} = {formatPoolSpotPrice(poolResult.spotPriceBasePerQuote)} {poolResult.baseSymbol}</b></div>
                      <div><span>Current fee</span><b>{poolResult.fee}</b></div>
                      <div><span>WETH reserve in active bin</span><b>{poolResult.activeBaseReserve} {poolResult.baseSymbol}</b></div>
                      <div><span>READY reserve in active bin</span><b>{poolResult.activeQuoteReserve} {poolResult.quoteSymbol}</b></div>
                      <div><span>Active-bin liquidity shares</span><b>{poolResult.activeBinShares}</b></div>
                      <div><span>Total WETH held by pool (all bins)</span><b>{poolResult.totalBaseBalance} {poolResult.baseSymbol}</b></div>
                      <div><span>Total READY held by pool (all bins)</span><b>{poolResult.totalQuoteBalance} {poolResult.quoteSymbol}</b></div>
                      <div><span>Total pool-held value (USD)</span><b>{formatUsdPrice(wholePoolLockedUsd)}</b></div>
                      <div><span>Active-bin subtotal (USD)</span><b>{formatUsdPrice(activeBinLockedUsd)}</b></div>
                      <div><span>Value calculation</span><b>Pool WETH balance × ETH/USD + pool READY balance × READY/USD</b></div>
                    </div>
                    {binScaleProps && <BinScale {...binScaleProps} />}
                    <div className="button-row">
                      <button type="button" className="primary-button" onClick={() => { setTab('Swap'); setPoolDetailsOpen(false); }}>Open Swap</button>
                      <button type="button" className="secondary-button" onClick={() => setTab('Earn')}>Add liquidity / Earn</button>
                      <button type="button" className="secondary-button" onClick={() => setTab('Portfolio')}>Manage positions</button>
                      <button type="button" className="secondary-button" onClick={() => setPoolDetailsOpen(false)}>Close details</button>
                    </div>
                  </section>
                )}
              </div>
            )}
            {poolResult && !filteredPoolMatches && <div className="status-card">No pools match your search.</div>}
            {!poolLoading && !poolResult && !poolError && <div className="status-card">No verified pool found yet. Pool discovery is still running.</div>}
            <div className="footnote"><ShieldCheck size={14} /> Pool details are verified directly against the GIWA Sepolia ALMM factory. TVL and APR are shown only when reliable pool analytics are available.</div>
          </section>
        )}

        {tab === 'Create' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />ALMM FACTORY</div><h1>Create pool<span className="heading-period">.</span></h1><p>Create and manage ALMM liquidity pools on GIWA.</p></div>
            </div>
            <div className="create-grid">
              <div className="panel-card">
                <div className="panel-head"><span className="panel-icon"><Droplets size={22} /></span><div><h2>Create an ALMM pool</h2><p>Check the factory first — no duplicate pools, no policy bypass.</p></div></div>
                {!canManageLiquidity && (
                  <div className="access-notice"><LockKeyhole size={16} /><span><b>Liquidity controls are view-only for this wallet.</b><small>Pool creation is restricted to admin wallets. You can still inspect the verified pool in Pools and swap in Swap.</small></span></div>
                )}
                <div className="form-grid">
                  <label>Base token
                    <button type="button" className="picker-trigger" disabled={!canManageLiquidity} onClick={() => { setTokenPickerTarget('base'); setTokenPickerSearch(''); }}>Choose from enabled tokens <span>Browse ›</span></button>
                    <input disabled={!canManageLiquidity} value={marketBase} onChange={e => { setMarketBase(e.target.value.trim()); setMarketResult(null); }} placeholder="Paste any GIWA Sepolia ERC-20 address" spellCheck={false} />
                  </label>
                  <label>Quote token
                    <button type="button" className="picker-trigger" disabled={!canManageLiquidity} onClick={() => { setTokenPickerTarget('quote'); setTokenPickerSearch(''); }}>Choose from enabled tokens <span>Browse ›</span></button>
                    <input disabled={!canManageLiquidity} value={marketQuote} onChange={e => { setMarketQuote(e.target.value.trim()); setMarketResult(null); }} placeholder="Paste any GIWA Sepolia ERC-20 address" spellCheck={false} />
                  </label>
                  <label>Bin step (bps)<input disabled={!canManageLiquidity} value={marketBinStep} onChange={e => { setMarketBinStep(e.target.value); setMarketResult(null); }} inputMode="numeric" /></label>
                  <label>Initial price (Quote per 1 Base)<input disabled={!canManageLiquidity} value={marketInitialPrice} onChange={e => { setMarketInitialPrice(e.target.value); setMarketResult(null); }} inputMode="decimal" placeholder="Enter independently verified price" /></label>
                </div>
                <button type="button" className="secondary-button full" onClick={discoverMarket} disabled={marketLoading || !canManageLiquidity}>{marketLoading ? 'Checking factory…' : 'Check pool availability'}</button>
                {marketError && <p className="pool-error" role="alert">{marketError}</p>}
                {marketResult && (
                  <div className="detail-list">
                    <div><span>Pair</span><b>{marketResult.baseSymbol} / {marketResult.quoteSymbol}</b></div>
                    <div><span>Factory result</span><b>{marketResult.route === 'existing-pool' ? 'Pool already exists' : 'No existing pool'}</b></div>
                    <div><span>Predicted pool</span><b>{shortAddress(marketResult.predictedPool)}</b></div>
                    <div><span>Base / Quote policy</span><b>{marketResult.basePolicySupported ? 'Base supported' : 'Base unsupported'} · {marketResult.quotePolicySupported ? 'Quote supported' : 'Quote unsupported'}</b></div>
                    {marketResult.issues.map((issue, i) => <p className="pool-error" key={i}>{issue}</p>)}
                    {marketResult.route === 'existing-pool' && <p className="readonly-note">A pool already exists for this pair and bin step. Use Pools to inspect it; no duplicate will be created.</p>}
                    {canManageLiquidity ? (
                      <button type="button" className="primary-button" onClick={createAlmmPool} disabled={createPoolLoading || !account || !isTestnet || marketResult.route !== 'no-existing-pool' || marketResult.issues.length > 0 || !marketResult.basePolicySupported || !marketResult.quotePolicySupported}>
                        {createPoolLoading ? 'Waiting for wallet / confirmation…' : 'Create pool'}
                      </button>
                    ) : null}
                    {!account && <p className="readonly-note">Connect wallet to GIWA Sepolia to create a pool.</p>}
                    {account && !isTestnet && <button type="button" className="secondary-button full" onClick={requestTestnetSwitch}>Switch to GIWA Sepolia</button>}
                    {createdPoolTx && <p className="tx-line">Transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + createdPoolTx} target="_blank" rel="noreferrer">{createdPoolTx}</a></p>}
                  </div>
                )}
              </div>
              <aside className="panel-card info-card">
                <h3>Before you create</h3>
                <ul className="check-list">
                  <li><ShieldCheck size={15} /> Both tokens must pass the Ammora Registry policy — this check is never bypassed.</li>
                  <li><ShieldCheck size={15} /> Canonical order: the Base token address must be lower than the Quote address.</li>
                  <li><ShieldCheck size={15} /> Bin step sets the price granularity of every bin (1–400 bps).</li>
                  <li><ShieldCheck size={15} /> The initial price must come from an independently verified source.</li>
                  <li><LockKeyhole size={15} /> Every write is simulated first and confirmed explicitly in your wallet.</li>
                </ul>
                {binScaleProps && <BinScale {...binScaleProps} />}
              </aside>
            </div>
            {tokenPickerTarget && (
              <div className="modal-backdrop" role="presentation" onClick={() => setTokenPickerTarget(null)}>
                <section className="modal" role="dialog" aria-modal="true" aria-label="Select token" onClick={e => e.stopPropagation()}>
                  <div className="modal-head">
                    <button type="button" onClick={() => setTokenPickerTarget(null)} aria-label="Back">‹</button>
                    <div><b>Select token</b><small>Only enabled GIWA Sepolia assets are shown</small></div>
                    <button type="button" onClick={() => setTokenPickerTarget(null)} aria-label="Close">×</button>
                  </div>
                  <label className="search-box"><Search size={16} /><input value={tokenPickerSearch} onChange={e => setTokenPickerSearch(e.target.value)} placeholder="Search name or paste address" /></label>
                  <div className="modal-list">
                    {filteredPickerTokens.map(token => (
                      <button type="button" className="modal-row" key={token.symbol} onClick={() => { if (token.address) { if (tokenPickerTarget === 'base') setMarketBase(token.address); else setMarketQuote(token.address); setMarketResult(null); setTokenPickerTarget(null); } }}>
                        <img src={`/logos/${token.symbol.toLowerCase()}.svg`} alt="" />
                        <span><b>{token.symbol}</b><small>{token.name}</small></span>
                        <small>GIWA Sepolia</small>
                      </button>
                    ))}
                  </div>
                  <p className="readonly-note">Unverified or disabled assets cannot be selected for pool creation.</p>
                </section>
              </div>
            )}
          </section>
        )}

        {tab === 'Portfolio' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />ALMM POSITIONS</div><h1>Your portfolio<span className="heading-period">.</span></h1><p>Liquidity positions owned by your connected wallet.</p></div>
            </div>
            <div className="page-tabs" role="tablist" aria-label="Portfolio sections">
              {([['positions', 'Portfolio'], ['liquidity', 'Liquidity'], ['transactions', 'Transactions']] as const).map(([value, label]) => (
                <button key={value} type="button" role="tab" aria-selected={portfolioTab === value} className={portfolioTab === value ? 'selected' : ''} onClick={() => setPortfolioTab(value)}>{label}</button>
              ))}
            </div>
            {!account && (
              <div className="sign-in-gate">
                <span className="panel-icon"><Wallet size={24} /></span>
                <h2>Sign in to view your portfolio</h2>
                <p>Connect your wallet on GIWA Sepolia to see balances, ALMM liquidity positions and recent activity. READY SWAP never asks for your seed phrase or private key.</p>
                <button type="button" className="primary-button" onClick={connectWallet} disabled={connecting}>{connecting ? 'Connecting…' : 'Connect wallet'}</button>
                <button type="button" className="ghost-button" onClick={() => setTab('Faucet')}>Need test ETH first?</button>
              </div>
            )}
            {portfolioTab === 'transactions' && (
              <div className="panel-card">
                <div className="panel-head"><span className="panel-icon"><History size={22} /></span><div><h2>Recent transactions</h2><p>Your latest READY SWAP transaction from this session.</p></div></div>
                {swapTxHash ? (
                  <div className="detail-list">
                    <div><span>Latest swap</span><b>{swapTxFailed ? 'Failed' : swapActionLoading ? 'Pending' : 'Submitted'}</b></div>
                    <div><span>Hash</span><b className="mono-wrap">{swapTxHash}</b></div>
                    <a className="secondary-button" href={'https://sepolia-explorer.giwa.io/tx/' + swapTxHash} target="_blank" rel="noreferrer">View on explorer <ExternalLink size={14} /></a>
                  </div>
                ) : <p className="readonly-note">No transactions yet in this session. Completed swaps will appear here with an explorer link.</p>}
                {account && <a className="secondary-button" href={'https://sepolia-explorer.giwa.io/address/' + account} target="_blank" rel="noreferrer">Full history on explorer <ExternalLink size={14} /></a>}
              </div>
            )}
            {portfolioTab !== 'transactions' && (
            <div className="create-grid">
              {portfolioTab === 'positions' && (
              <div className="panel-card">
                <div className="panel-head"><span className="panel-icon"><LayoutGrid size={22} /></span><div><h2>Your liquidity positions</h2><p>Scans ALMM NFTs from ERC-721 Transfer history on GIWA Sepolia, then verifies ownerOf and position details directly on-chain. History is read in block ranges to respect RPC limits.</p></div></div>
                <button type="button" className="primary-button" onClick={loadOwnedAlmmPositions} disabled={lpLoading || !account || !isTestnet}>{lpLoading ? 'Scanning wallet positions…' : 'Refresh LP positions'}</button>
                {!account && <button type="button" className="secondary-button full" onClick={connectWallet}>Connect wallet</button>}
                {account && !isTestnet && <p className="pool-error">Switch your wallet to GIWA Sepolia to view positions.</p>}
                {lpError && <p className="pool-error" role="alert">{lpError}</p>}
                {lpPositions.length > 0 && (
                  <div className="position-list">
                    {lpPositions.map(position => (
                      <article className="position-card" key={position.tokenId}>
                        <div><span>ALMM Position NFT #{position.tokenId}</span><b>{position.pair}</b></div>
                        <div className="position-meta"><span>{position.binStep} bps</span><span>Bins {position.lowerBinId}–{position.upperBinId}</span><span>{shortAddress(position.pool)}</span></div>
                        <button type="button" className="secondary-button" onClick={() => { setWithdrawTokenId(position.tokenId); setPortfolioTab('liquidity'); }}>Withdraw this position</button>
                      </article>
                    ))}
                  </div>
                )}
                {account && isTestnet && lpPositions.length === 0 && !lpLoading && <p className="readonly-note">Select Refresh LP positions to scan NFTs owned by your wallet.</p>}
              </div>
              )}
              {portfolioTab === 'liquidity' && (
              <div className="panel-card">
                <div className="panel-head"><span className="panel-icon"><Droplets size={22} /></span><div><h2>Withdraw liquidity</h2><p>Withdrawals use the official Ammora SDK 0.3.9 plan. Enter an NFT shown in the list. Your wallet will request transaction confirmation.</p></div></div>
                <div className="form-grid single">
                  <label>Position NFT ID<input value={withdrawTokenId} onChange={e => setWithdrawTokenId(e.target.value)} inputMode="numeric" placeholder="e.g. 1" /></label>
                  <label>Withdraw share (%)<input value={withdrawSharePercent} onChange={e => setWithdrawSharePercent(e.target.value)} inputMode="decimal" placeholder="100" /></label>
                </div>
                <div className="percent-row" aria-label="Withdraw share presets">
                  {[25, 50, 75, 100].map(pct => (
                    <button key={pct} type="button" className="percent-button" onClick={() => setWithdrawSharePercent(String(pct))}>{pct === 100 ? 'MAX' : `${pct}%`}</button>
                  ))}
                </div>
                <button type="button" className="primary-button" onClick={withdrawAlmmLiquidity} disabled={withdrawLoading || !account || !isTestnet}>{withdrawLoading ? 'Preparing / confirming withdrawal…' : 'Withdraw liquidity'}</button>
                {withdrawTx && <p className="tx-line">Withdrawal transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + withdrawTx} target="_blank" rel="noreferrer">{withdrawTx}</a></p>}
                {lpError && <p className="pool-error" role="alert">{lpError}</p>}
              </div>
              )}
            </div>
            )}
          </section>
        )}

        {tab === 'Earn' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />LIQUIDITY · ALMM BINS</div><h1>Earn with liquidity<span className="heading-period">.</span></h1><p>Provide liquidity to the verified WETH / READY pool and earn a share of swap fees from the bins your position covers.</p></div>
              <button type="button" className="primary-button create-pool-button" onClick={() => setTab('Create')}>+ Create Pool</button>
            </div>
            <div className="stats-strip">
              <div><span>Pool value (est.)</span><b>{formatUsdPrice(wholePoolLockedUsd)}</b></div>
              <div><span>Pool APR</span><b>Not indexed yet</b></div>
              <div><span>Active bin</span><b>{poolResult ? `${poolResult.activeBin} · ${poolResult.binStep} bps` : '—'}</b></div>
              <div><span>Your positions</span><b>{account ? lpPositions.length : 'Connect wallet'}</b></div>
            </div>
            {!account ? (
              <div className="sign-in-gate">
                <span className="panel-icon"><PiggyBank size={24} /></span>
                <h2>Sign in to earn</h2>
                <p>Connect your wallet on GIWA Sepolia to see your ALMM positions. Fee earnings depend on real swap volume through your bins — READY SWAP does not promise a fixed APY.</p>
                <button type="button" className="primary-button" onClick={connectWallet} disabled={connecting}>{connecting ? 'Connecting…' : 'Connect wallet'}</button>
              </div>
            ) : (
              <div className="create-grid">
                <div className="panel-card">
                  <div className="panel-head"><span className="panel-icon"><PiggyBank size={22} /></span><div><h2>Your earning positions</h2><p>ALMM position NFTs owned by {shortAddress(account)}, verified on-chain.</p></div></div>
                  <button type="button" className="primary-button" onClick={loadOwnedAlmmPositions} disabled={lpLoading || !isTestnet}>{lpLoading ? 'Scanning wallet positions…' : 'Refresh positions'}</button>
                  {account && !isTestnet && <p className="pool-error">Switch your wallet to GIWA Sepolia to view positions.</p>}
                  {lpError && <p className="pool-error" role="alert">{lpError}</p>}
                  {lpPositions.length > 0 ? (
                    <div className="position-list">
                      {lpPositions.map(position => (
                        <article className="position-card" key={position.tokenId}>
                          <div><span>ALMM Position NFT #{position.tokenId}</span><b>{position.pair}</b></div>
                          <div className="position-meta"><span>{position.binStep} bps</span><span>Bins {position.lowerBinId}–{position.upperBinId}</span><span>{shortAddress(position.pool)}</span></div>
                          <button type="button" className="secondary-button" onClick={() => { setWithdrawTokenId(position.tokenId); setPortfolioTab('liquidity'); setTab('Portfolio'); }}>Manage / withdraw</button>
                        </article>
                      ))}
                    </div>
                  ) : <p className="readonly-note">No positions loaded yet. Refresh to scan your wallet, or add liquidity from Pools.</p>}
                  <div className="button-row">
                    <button type="button" className="secondary-button" onClick={() => setTab('Pools')}>View pools</button>
                    <button type="button" className="secondary-button" onClick={() => setTab('Portfolio')}>Open portfolio</button>
                  </div>
                </div>
                <aside className="panel-card info-card">
                  <h3>How earning works here</h3>
                  <ul className="check-list">
                    <li><ShieldCheck size={15} /> Liquidity sits in price bins; swaps through your bins pay fees to position holders.</li>
                    <li><ShieldCheck size={15} /> APR and fee history are not indexed yet, so we show real pool value instead of invented yield numbers.</li>
                    <li><LockKeyhole size={15} /> Adding or withdrawing liquidity is simulated first and confirmed explicitly in your wallet.</li>
                  </ul>
                  {binScaleProps && <BinScale {...binScaleProps} />}
                </aside>
              </div>
            )}
          </section>
        )}

        {tab === 'Faucet' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />GIWA SEPOLIA · CHAIN 91342</div><h1>Get test ETH<span className="heading-period">.</span></h1><p>Test ETH pays gas on GIWA Sepolia. It has no real-world value — never pay for it, and never enter a seed phrase on a faucet site.</p></div>
            </div>
            <div className="more-grid">
              <a className="more-card" href="https://faucet.giwa.io/" target="_blank" rel="noreferrer">
                <span className="panel-icon"><Droplets size={22} /></span><b>Official GIWA faucet</b><span>Claim test ETH for GIWA Sepolia gas, once every 24 hours.</span><small>faucet.giwa.io <ExternalLink size={12} /></small>
              </a>
              <a className="more-card" href="https://faucet.lambda256.io/giwa-sepolia" target="_blank" rel="noreferrer">
                <span className="panel-icon"><Coins size={22} /></span><b>Nodit faucet</b><span>Alternative GIWA Sepolia faucet by Nodit (Lambda256).</span><small>faucet.lambda256.io <ExternalLink size={12} /></small>
              </a>
              <a className="more-card" href="https://sepolia-bridge.giwa.io/" target="_blank" rel="noreferrer">
                <span className="panel-icon"><ArrowLeftRight size={22} /></span><b>Bridge from Sepolia</b><span>Already have Ethereum Sepolia ETH? Bridge it to GIWA Sepolia.</span><small>sepolia-bridge.giwa.io <ExternalLink size={12} /></small>
              </a>
              <div className="more-card static">
                <span className="panel-icon"><Globe2 size={22} /></span><b>Network details</b>
                <span>GIWA Sepolia · Chain ID 91342 · RPC sepolia-rpc.giwa.io · Currency ETH</span>
                <small>{account ? (isTestnet ? `Connected: ${shortAddress(account)} · ${nativeBalance} ETH` : 'Wallet is on an unsupported network') : 'No wallet connected yet'}</small>
              </div>
            </div>
            <div className="footnote"><ShieldCheck size={14} /> READY SWAP does not run its own faucet or claim on your behalf. Claims happen on the official faucet sites above with your wallet address only.</div>
          </section>
        )}

        {tab === 'More' && (
          <section className="page">
            <div className="page-head">
              <div><div className="eyebrow"><span className="eyebrow-line" />READY SWAP</div><h1>More options<span className="heading-period">.</span></h1><p>Portfolio, earn, bridge, and testnet faucet.</p></div>
            </div>
            <div className="more-grid">
              <button className="more-card" type="button" onClick={() => setTab('Portfolio')}>
                <span className="panel-icon"><PieChart size={22} /></span><b>Portfolio</b><span>View and manage your liquidity positions.</span><small>ALMM position NFTs</small>
              </button>
              <a className="more-card" href="https://sepolia-bridge.giwa.io/" target="_blank" rel="noreferrer">
                <span className="panel-icon"><ArrowLeftRight size={22} /></span><b>Bridge</b><span>Bridge ETH between Ethereum Sepolia and GIWA.</span><small>GIWA bridge · Superbridge ↗</small>
              </a>
              <a className="more-card" href="https://faucet.giwa.io/" target="_blank" rel="noreferrer">
                <span className="panel-icon"><Droplets size={22} /></span><b>Faucet</b><span>Get free ETH for gas on GIWA.</span><small>Official GIWA faucet ↗</small>
              </a>
              <div className="more-card static">
                <span className="panel-icon"><Globe2 size={22} /></span><b>Network</b>
                <span>{account ? (isTestnet ? 'Connected to GIWA Sepolia (91342).' : 'Wallet is on an unsupported network — writes are disabled.') : 'No wallet connected yet.'}</span>
                <small>{poolResult ? `Verified pool ${shortAddress(poolAddress)}` : 'Pool discovery runs automatically'}</small>
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="footer">
        <div className="footer-main">
          <a className="footer-brand" href="#top" onClick={(e) => { e.preventDefault(); setTab('Swap'); }}>READY SWAP</a>
          <span>Independent DEX interface for the verified WETH / READY ALMM pool on GIWA Sepolia testnet. Test funds only.</span>
          <span className="footer-powered">POWERED BY AMMORA SDK 0.3.9</span>
        </div>
        <nav className="footer-col" aria-label="Product">
          <b>Product</b>
          <button type="button" onClick={() => setTab('Swap')}>Swap</button>
          <button type="button" onClick={() => setTab('Pools')}>Pools</button>
          <button type="button" onClick={() => setTab('Earn')}>Earn</button>
          <button type="button" onClick={() => setTab('Explore')}>Explore</button>
        </nav>
        <nav className="footer-col" aria-label="Resources">
          <b>Resources</b>
          <a href="https://sepolia-explorer.giwa.io/" target="_blank" rel="noreferrer">GIWA Explorer <ExternalLink size={12} /></a>
          <button type="button" onClick={() => setTab('Faucet')}>Faucet</button>
          <button type="button" onClick={() => setTab('Portfolio')}>Portfolio</button>
        </nav>
        <div className="footer-col">
          <b>Appearance</b>
          <button type="button" className="theme-toggle footer-theme" onClick={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}>
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />} {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
          <span className="footer-right"><Clock3 size={13} /> Early development · testnet</span>
        </div>
      </footer>

      <nav className="bottom-nav" aria-label="Main navigation">
        {bottomNavItems.map(({ name, icon: Icon }) => (
          <button key={name} type="button" className={`bottom-nav-item ${tab === name ? 'active' : ''}`}
            onClick={() => setTab(name)} aria-current={tab === name ? 'page' : undefined}>
            <Icon size={20} /><span>{name}</span>
          </button>
        ))}
      </nav>

      {walletModalOpen && (
        <div className="modal-backdrop" role="presentation" onClick={() => setWalletModalOpen(false)}>
          <section className="modal wallet-modal" role="dialog" aria-modal="true" aria-label="Connect a wallet" onClick={event => event.stopPropagation()}>
            <div className="modal-head">
              <div><b>Connect a wallet</b><small>Choose how to connect to GIWA Sepolia testnet</small></div>
              <button type="button" onClick={() => setWalletModalOpen(false)} aria-label="Close wallet selector">×</button>
            </div>
            {walletError && <p className="pool-error" role="alert">{walletError}</p>}
            <div className="modal-list">
              {walletOptions.map(option => (
                <button type="button" className="modal-row" key={option.id}
                  onClick={() => void connectWithOption(option)}
                  disabled={connectingId !== null}
                  aria-busy={connectingId === option.id}>
                  {option.icon
                    ? <img src={option.icon} alt="" />
                    : <span className="wallet-option-icon"><Wallet size={18} /></span>}
                  <span>
                    <b>{option.name}</b>
                    <small>{option.kind === 'walletconnect'
                      ? (walletConnectProjectId() ? 'Scan a QR code with your mobile wallet' : 'QR code · project ID required, see below')
                      : (option.rdns ?? 'Browser extension wallet')}</small>
                  </span>
                  <span className="modal-row-price"><b>{connectingId === option.id ? 'Connecting…' : ''}</b></span>
                </button>
              ))}
            </div>
            {injectedWalletOptions.length === 0 && (
              <div className="wallet-install">
                <p className="readonly-note">No browser wallet detected. Install one, or connect a mobile wallet with WalletConnect:</p>
                <div className="wallet-install-links">
                  <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">MetaMask <ExternalLink size={12} /></a>
                  <a href="https://www.okx.com/web3" target="_blank" rel="noreferrer">OKX Wallet <ExternalLink size={12} /></a>
                  <a href="https://rabby.io/" target="_blank" rel="noreferrer">Rabby <ExternalLink size={12} /></a>
                </div>
              </div>
            )}
            {!walletConnectProjectId() && (
              <p className="readonly-note">WalletConnect QR is not configured yet: it needs a free project ID from cloud.reown.com set as VITE_WALLETCONNECT_PROJECT_ID in the deployment environment.</p>
            )}
            <p className="readonly-note">READY SWAP never asks for your seed phrase or private key. Every transaction still needs your wallet confirmation.</p>
          </section>
        </div>
      )}
    </div>
  );
}
