import { useEffect, useMemo, useState } from 'react';
import { createPublicClient, createWalletClient, custom, defineChain, erc20Abi, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, parseEventLogs, parseUnits, zeroAddress } from 'viem';
import { ALMMClient, ALMMFactoryClient, almmFactoryAbi, almmPositionManagerAbi, buildRegisterStandardToken, getALMMBinIdFromPriceX128, planERC20Approvals, minOutFromSlippage } from '@ammora-protocol/sdk';
import { ArrowDownUp, ArrowLeftRight, BarChart3, ChevronDown, CircleHelp, Clock3, Compass, Droplets, Globe2, LayoutGrid, LockKeyhole, PieChart, Search, Settings2, ShieldCheck, Wallet, X } from 'lucide-react';
import { READY_TOKEN_ADDRESS, GIWA_WETH_ADDRESS, TOKEN_REGISTRY } from './tokenRegistry';
import { ammoraClientOptions, ammoraDeployment, ammoraRegistryAddress } from './ammoraDeployment';

type Eip1193Provider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, cb: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, cb: (...args: unknown[]) => void) => void;
  providers?: Eip1193Provider[];
  isOkxWallet?: boolean;
  isOKEx?: boolean;
  isMetaMask?: boolean;
  isRabby?: boolean;
  isTrust?: boolean;
};
declare global {
  interface Window {
    ethereum?: Eip1193Provider;
    okxwallet?: Eip1193Provider;
    rabby?: Eip1193Provider;
  }
}
let activeWalletProvider: Eip1193Provider | undefined;
function getWalletProvider(): Eip1193Provider | undefined {
  const ethereum = window.ethereum;
  const candidates = [
    window.okxwallet,
    ...(ethereum?.providers ?? []),
    window.rabby,
    ethereum,
  ].filter((provider, index, all): provider is Eip1193Provider =>
    Boolean(provider) && all.indexOf(provider) === index,
  );
  return activeWalletProvider
    ?? candidates.find(provider => provider.isOkxWallet || provider.isOKEx)
    ?? candidates.find(provider => provider.isRabby)
    ?? candidates.find(provider => provider.isMetaMask)
    ?? candidates[0];
}
const GIWA_TESTNET_CHAIN_ID = 91342;
const GIWA_TESTNET_HEX = `0x${GIWA_TESTNET_CHAIN_ID.toString(16)}`;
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
type Tab = 'Explore' | 'Swap' | 'Pools' | 'Create' | 'Portfolio' | 'More';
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

export default function App() {
  const [tab, setTab] = useState<Tab>('Explore');
  const [exploreSearch, setExploreSearch] = useState('');
  const [poolSearch, setPoolSearch] = useState('');
  const [poolSortDescending, setPoolSortDescending] = useState(true);
  const [tokenPickerTarget, setTokenPickerTarget] = useState<'base' | 'quote' | null>(null);
  const [tokenPickerSearch, setTokenPickerSearch] = useState('');
  const [account, setAccount] = useState('');
  const [chainId, setChainId] = useState<number | null>(null);
  const [nativeBalance, setNativeBalance] = useState('—');
  const [exploreBalances, setExploreBalances] = useState<Record<string, string>>({});
  const [inputTokenBalance, setInputTokenBalance] = useState('—');
  const [outputTokenBalance, setOutputTokenBalance] = useState('—');
  const [swapQuotePreview, setSwapQuotePreview] = useState('');
  const [swapQuotePreviewStatus, setSwapQuotePreviewStatus] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [fromAmount, setFromAmount] = useState('');
  const [slippage, setSlippage] = useState('0.5');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState('Connect your wallet to get started on GIWA Testnet.');
  const [poolAddress, setPoolAddress] = useState('');
  const [poolLoading, setPoolLoading] = useState(false);
  const [poolResult, setPoolResult] = useState<{ pair: string; binStep: string; activeBin: string; fee: string; status: string; baseToken: `0x${string}`; quoteToken: `0x${string}`; baseSymbol: string; quoteSymbol: string; baseDecimals: number; quoteDecimals: number } | null>(null);
  const [poolError, setPoolError] = useState('');
  // Canonical ALMM order: GIWA WETH (0x42...) is below READY (0xcd...).
  const [marketBase, setMarketBase] = useState<string>(GIWA_WETH_ADDRESS);
  const [marketQuote, setMarketQuote] = useState<string>(READY_TOKEN_ADDRESS);
  const [marketBinStep, setMarketBinStep] = useState('10');
  const [marketInitialPrice, setMarketInitialPrice] = useState('');
  const [marketActiveBinId, setMarketActiveBinId] = useState<number | null>(null);
  const [createFlowStep, setCreateFlowStep] = useState<'range' | 'deposit'>('range');
  const [rangeLowerPercent, setRangeLowerPercent] = useState('10');
  const [rangeUpperPercent, setRangeUpperPercent] = useState('10');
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
    marketLoading, marketError, createPoolLoading, createdPoolTx, setReadyProbeAmountRaw, marketActiveBinId,
    readyRegistrationLoading, readyRegistrationTx, readyTokenSupported, readyWalletAllowance,
    setPositionBaseAmount, setPositionQuoteAmount, setPositionWidth, createPositionLoading, rangeLowerPercent, rangeUpperPercent, createFlowStep, setCreateFlowStep,
    createdPosition, setTopUpTokenId, setTopUpBaseAmount, setTopUpQuoteAmount, topUpLoading,
    topUpTx, readyProbeAmountValue, discoverMarket, approveReadyRegistry, registerReadyToken,
    createAlmmPool, createAlmmPosition, addLiquidityToPosition,
  ];

  async function refreshWallet() {
    try {
      if (window.sessionStorage.getItem('ready-swap-wallet-disconnected') === '1') {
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
    void refreshWallet();
    const provider = getWalletProvider();
    const onAccounts = () => void refreshWallet();
    const onChain = () => void refreshWallet();
    provider?.on?.('accountsChanged', onAccounts);
    provider?.on?.('chainChanged', onChain);
    return () => {
      provider?.removeListener?.('accountsChanged', onAccounts);
      provider?.removeListener?.('chainChanged', onChain);
    };
  }, []);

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
      const inputTokenAddress = getAddress(
        quoteDirection === 'base-to-quote'
          ? poolResult?.baseToken ?? GIWA_WETH_ADDRESS
          : poolResult?.quoteToken ?? READY_TOKEN_ADDRESS,
      );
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
  }, [account, isTestnet, poolResult, quoteDirection]);

  useEffect(() => {
    let cancelled = false;
    async function refreshOutputTokenBalance() {
      if (!account || !isTestnet) {
        setOutputTokenBalance('—');
        return;
      }
      const outputTokenAddress = getAddress(
        quoteDirection === 'base-to-quote'
          ? poolResult?.quoteToken ?? READY_TOKEN_ADDRESS
          : poolResult?.baseToken ?? GIWA_WETH_ADDRESS,
      );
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
  }, [account, isTestnet, poolResult, quoteDirection]);

  useEffect(() => {
    let cancelled = false;
    const amountText = fromAmount.trim();
    if (!account || !isTestnet || !poolResult || !isAddress(poolAddress)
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
          recipient: getAddress(account),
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
  }, [account, isTestnet, poolResult, poolAddress, quoteDirection, fromAmount, slippage]);

  function disconnectWallet() {
    try { window.sessionStorage.setItem('ready-swap-wallet-disconnected', '1'); } catch { /* Local UI disconnect still applies for this render. */ }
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
  }

  async function connectWallet() {
    try { window.sessionStorage.removeItem('ready-swap-wallet-disconnected'); } catch { /* Continue if storage is unavailable. */ }
    const provider = getWalletProvider();
    if (!provider) { setNotice('Wallet not detected. Open READY SWAP in a browser with the OKX Wallet extension enabled, or use the OKX wallet browser.'); return; }
    activeWalletProvider = provider;
    setConnecting(true);
    try {
      const accounts = await provider.request({ method: 'eth_requestAccounts' }) as string[];
      const chain = await provider.request({ method: 'eth_chainId' }) as string;
      setAccount(accounts[0] ?? '');
      setChainId(Number.parseInt(chain, 16));
      await refreshWallet();
      setNotice(Number.parseInt(chain, 16) === GIWA_TESTNET_CHAIN_ID ? 'Wallet connected to GIWA Testnet.' : 'Wallet connected, but transactions are disabled until you switch to GIWA Testnet.');
    } catch { setNotice('Wallet connection was cancelled or failed.'); }
    finally { setConnecting(false); }
  }

  async function requestTestnetSwitch() {
    const provider = getWalletProvider();
    if (!provider) return;
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: GIWA_TESTNET_HEX }] });
      await refreshWallet();
    } catch { setNotice('Could not switch automatically. Add GIWA Testnet using its official network details in your wallet, then reconnect.'); }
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
      const [baseSymbol, quoteSymbol, baseDecimals, quoteDecimals] = await Promise.all([
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: state.baseToken, abi: erc20Abi, functionName: 'decimals' }),
        giwaPublicClient.readContract({ address: state.quoteToken, abi: erc20Abi, functionName: 'decimals' }),
      ]);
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
    if (!/^(0|[1-9]\d*)(\.\d{1,18})?$/.test(marketInitialPrice) || Number(marketInitialPrice) <= 0) {
      setMarketError('Enter an independently verified initial price (Quote per 1 Base) before continuing.');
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
      let activeBinId = initialBinId;
      if (existing) {
        const canonical = await giwaPublicClient.readContract({ address: factoryAddress, abi: almmFactoryAbi, functionName: 'isPool', args: [preflight.existingPool] });
        if (!canonical) throw new Error('A factory key was found, but the pool address failed the factory membership check.');
        const existingPoolClient = new ALMMClient(giwaPublicClient, preflight.existingPool, ammoraDeployment.contracts.liquidityMarketMaker.positionManager, ammoraDeployment.contracts.liquidityMarketMaker.binLens, ammoraClientOptions);
        const existingPoolState = await existingPoolClient.getPoolState();
        activeBinId = existingPoolState.activeId;
        setPoolAddress(preflight.existingPool);
      }
      setMarketActiveBinId(activeBinId);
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
      if (existing) setCreateFlowStep('range');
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
      setMarketActiveBinId(marketResult.initialBinId);
      setMarketResult({ ...marketResult, route: 'existing-pool', existingPool: creation.predictedPool });
      setCreateFlowStep('range');
      setNotice('ALMM pool created and verified by the factory. Tx: ' + hash);
    } catch (error) { setMarketError(error instanceof Error ? error.message : 'Pool creation was cancelled or failed.'); }
    finally { setCreatePoolLoading(false); }
  }

  async function createAlmmPosition() {
    setMarketError('');
    setCreatedPosition(null);
    if (!account || !isTestnet || !getWalletProvider() || !isAddress(poolAddress)) { setMarketError('Connect your wallet to GIWA Sepolia and provide a pool address.'); return; }
    if (!/^\d+(\.\d+)?$/.test(positionBaseAmount) || !/^\d+(\.\d+)?$/.test(positionQuoteAmount) || (Number(positionBaseAmount) <= 0 && Number(positionQuoteAmount) <= 0)) { setMarketError('Enter a valid Base and/or Quote amount.'); return; }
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
      const lowerPercent = Number(rangeLowerPercent);
      const upperPercent = Number(rangeUpperPercent);
      if (!Number.isFinite(lowerPercent) || lowerPercent <= 0 || lowerPercent >= 100 || !Number.isFinite(upperPercent) || upperPercent <= 0 || upperPercent > 400) throw new Error('Price range must be greater than 0%; lower range must stay below 100% and upper range at or below 400%.');
      if (!marketResult || marketResult.initialBinId === null || !/^(0|[1-9]\d*)(\.\d{1,18})?$/.test(marketInitialPrice)) throw new Error('Run pool preflight again and verify the reference price before depositing.');
      const referencePriceX128 = parseUnits(marketInitialPrice, 18) * 2n ** 128n * 10n ** BigInt(quoteDecimals) / (10n ** 18n * 10n ** BigInt(baseDecimals));
      const binDelta = state.activeId - marketResult.initialBinId;
      const binNumerator = BigInt(10_000 + state.binStepBps);
      const binDenominator = 10_000n;
      let exponent = Math.abs(binDelta);
      let numeratorPower = 1n;
      let denominatorPower = 1n;
      let numeratorBase = binNumerator;
      let denominatorBase = binDenominator;
      while (exponent > 0) {
        if (exponent % 2 === 1) { numeratorPower *= numeratorBase; denominatorPower *= denominatorBase; }
        numeratorBase *= numeratorBase;
        denominatorBase *= denominatorBase;
        exponent = Math.floor(exponent / 2);
      }
      const currentPriceX128 = binDelta >= 0
        ? referencePriceX128 * numeratorPower / denominatorPower
        : referencePriceX128 * denominatorPower / numeratorPower;
      const lowerPriceX128 = currentPriceX128 * BigInt(Math.round((100 - lowerPercent) * 100)) / 10_000n;
      const upperPriceX128 = currentPriceX128 * BigInt(Math.round((100 + upperPercent) * 100)) / 10_000n;
      const lowerBinId = getALMMBinIdFromPriceX128(lowerPriceX128, state.binStepBps);
      const upperBinId = getALMMBinIdFromPriceX128(upperPriceX128, state.binStepBps);
      if (lowerBinId >= state.activeId || upperBinId <= state.activeId || lowerBinId >= upperBinId) throw new Error('The selected price range does not surround the current active bin. Adjust the range and try again.');
      const plan = await sdk.planCreateStrategyPosition({
        lowerBinId,
        upperBinId,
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
      setCreateFlowStep('deposit');
      setNotice('Ammora liquidity position created and NFT verified. ' + baseSymbol + '/' + quoteSymbol + ' · ID ' + tokenId);
    } catch (error) { setMarketError(error instanceof Error ? error.message : 'Liquidity position creation failed or was cancelled.'); }
    finally { setCreatePositionLoading(false); }
  }

  async function addLiquidityToPosition() {
    setMarketError('');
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

  async function wrapEthForSwap() {
    setQuoteError('');
    if (!account || !isTestnet || !getWalletProvider() || !poolResult
      || poolResult.baseToken.toLowerCase() !== GIWA_WETH_ADDRESS.toLowerCase()
      || quoteDirection !== 'base-to-quote') {
      setQuoteError('ETH wrapping is only available for WETH input on an inspected WETH/READY pair.');
      return;
    }
    if (!/^\d+(\.\d+)?$/.test(fromAmount) || Number(fromAmount) <= 0) {
      setQuoteError('Enter a valid ETH amount to wrap.');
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
        throw new Error('The wallet must remain on GIWA Sepolia with the same account.');
      }
      const weth = getAddress(GIWA_WETH_ADDRESS);
      const [code, symbol, decimals] = await Promise.all([
        giwaPublicClient.getBytecode({ address: weth }),
        giwaPublicClient.readContract({ address: weth, abi: erc20Abi, functionName: 'symbol' }),
        giwaPublicClient.readContract({ address: weth, abi: erc20Abi, functionName: 'decimals' }),
      ]);
      if (!code || code === '0x' || symbol !== 'WETH' || decimals !== poolResult.baseDecimals) {
        throw new Error('The WETH contract does not match the inspected pool metadata. Wrapping was cancelled.');
      }
      const amount = parseUnits(fromAmount, decimals);
      const nativeBalanceWei = await giwaPublicClient.getBalance({ address: getAddress(account) });
      if (nativeBalanceWei < amount) throw new Error('Insufficient ETH balance for this wrap amount, excluding gas.');
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const hash = await wallet.writeContract({
        account: getAddress(account),
        chain: giwaPublicClient.chain,
        address: weth,
        abi: [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }],
        functionName: 'deposit',
        value: amount,
      });
      const receipt = await giwaPublicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`ETH wrapping failed: ${hash}`);
      const wrappedBalance = await giwaPublicClient.readContract({
        address: weth, abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(account)],
      });
      setNotice(`ETH successfully wrapped. Current WETH balance: ${formatUnits(wrappedBalance, decimals)} WETH.`);
      await refreshWallet();
    } catch (error) {
      setQuoteError(error instanceof Error ? error.message : 'ETH wrapping was cancelled or failed.');
    } finally {
      setSwapActionLoading(false);
    }
  }

  async function prepareSwap() {
    setQuoteError('');
    setSwapReview(null);
    setSwapTxHash('');
    if (!account || !isTestnet) { setQuoteError('Connect your wallet to GIWA Sepolia first.'); return; }
    if (!poolResult || !isAddress(poolAddress)) { setQuoteError('Find and inspect an ALMM pool in the Pools tab first.'); return; }
    if (!/^\d+(\.\d+)?$/.test(fromAmount) || Number(fromAmount) <= 0) { setQuoteError('Enter a valid token amount.'); return; }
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
      const outputToken = getAddress(activeReview.outputToken);
      const outputBalanceBefore = await giwaPublicClient.readContract({
        address: outputToken, abi: erc20Abi, functionName: 'balanceOf', args: [walletAccount],
      });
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
      const outputBalanceAfter = await giwaPublicClient.readContract({
        address: outputToken, abi: erc20Abi, functionName: 'balanceOf', args: [walletAccount],
      });
      if (outputBalanceAfter - outputBalanceBefore < BigInt(activeReview.minimumRaw)) {
        throw new Error(`The receipt succeeded, but the output balance increase did not meet the reviewed minimum. Check transaction: ${hash}`);
      }
      setNotice(`Swap successful; output balance verified. Tx: ${hash}`);
      setSwapReview(null);
      await refreshWallet();
    } catch (error) {
      setQuoteError(error instanceof Error ? error.message : 'Swap failed or was cancelled in the wallet.');
    } finally {
      setSwapActionLoading(false);
    }
  }

  function switchSwapDirection() {
    setQuoteDirection((current) => current === 'base-to-quote' ? 'quote-to-base' : 'base-to-quote');
    setSwapReview(null);
    setQuoteResult(null);
    setQuoteError('');
    setFromAmount('');
  }


  const navItems: { name: Tab; icon: typeof ArrowLeftRight }[] = [
    { name: 'Explore', icon: Compass }, { name: 'Swap', icon: ArrowLeftRight }, { name: 'Pools', icon: Droplets }, { name: 'Create', icon: Droplets }, { name: 'More', icon: LayoutGrid },
  ];
  const pageTitle = useMemo(() => ({ Explore: 'Explore tokens', Swap: 'Swap tokens', Pools: 'Liquidity pools', Create: 'Create pool', Portfolio: 'Your portfolio', More: 'More options' })[tab], [tab]);
  const filteredExploreTokens = useMemo(() => TOKEN_REGISTRY.filter(token => `${token.name} ${token.symbol} ${token.address ?? ''}`.toLowerCase().includes(exploreSearch.trim().toLowerCase())), [exploreSearch]);
  const filteredPoolMatches = !poolResult || `${poolResult.pair} ${poolAddress}`.toLowerCase().includes(poolSearch.trim().toLowerCase());
  const filteredPickerTokens = TOKEN_REGISTRY.filter(token => token.enabled && token.address && `${token.name} ${token.symbol} ${token.address}`.toLowerCase().includes(tokenPickerSearch.trim().toLowerCase()));
  const swapInputSymbol = poolResult ? (quoteDirection === 'base-to-quote' ? poolResult.baseSymbol : poolResult.quoteSymbol) : (quoteDirection === 'base-to-quote' ? 'WETH' : 'READY');
  const swapOutputSymbol = poolResult ? (quoteDirection === 'base-to-quote' ? poolResult.quoteSymbol : poolResult.baseSymbol) : (quoteDirection === 'base-to-quote' ? 'READY' : 'WETH');
  const createCurrentPrice = marketResult && marketActiveBinId !== null && marketResult.initialBinId !== null
    ? Number(marketInitialPrice) * Math.pow(1 + Number(marketBinStep) / 10_000, marketActiveBinId - marketResult.initialBinId)
    : Number(marketInitialPrice);

  return <div className="app-shell">
    <header className="topbar">
      <a className="brand" href="#top" aria-label="READY SWAP home"><span className="brand-mark"><ArrowLeftRight size={21}/></span><span>READY<span className="brand-light"> SWAP</span><small>DECENTRALIZED EXCHANGE</small></span></a>
      <div className="top-actions"><span className="network-pill"><span className="pulse-dot"/>GIWA</span>{account ? <><button className="wallet-button" onClick={() => setNotice(`Connected wallet: ${account}`)}><Wallet size={16}/>{shortAddress(account)}</button><button className="wallet-disconnect" onClick={disconnectWallet}>Disconnect</button></> : <button className="wallet-button" onClick={connectWallet} disabled={connecting}><Wallet size={16}/>{connecting ? 'Connecting…' : 'Connect wallet'}</button>}</div>
    </header>
    <main id="top" className="main-content">
      <div className="eyebrow"><span className="eyebrow-line"/>THE GIWA ECOSYSTEM</div>
      <div className="page-heading"><div><h1>{pageTitle}<span className="heading-period">.</span></h1><p>Trade, provide liquidity, and explore tokens on GIWA.</p></div></div>
      {notice && tab !== 'Swap' && <div className="notice" role="status"><CircleHelp size={16}/><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss notice"><X size={15}/></button></div>}

      {tab === 'Explore' && <section className="explore-page"><div className="explore-toolbar"><div className="explore-network"><Globe2 size={16}/> GIWA Sepolia</div><label className="explore-search"><Search size={18}/><input value={exploreSearch} onChange={e => setExploreSearch(e.target.value)} placeholder="Search tokens" aria-label="Search tokens"/>{exploreSearch && <button type="button" className="search-clear" onClick={() => setExploreSearch('')} aria-label="Clear token search"><X size={15}/></button>}</label></div><div className="explore-summary"><span>{filteredExploreTokens.length} of {TOKEN_REGISTRY.length} tokens</span><span>Registry data only · no estimated prices</span></div>{filteredExploreTokens.length ? <div className="token-list">{filteredExploreTokens.map(token => <article className="token-row" key={token.symbol}><img className="token-avatar" src={token.symbol === 'USDCR' ? '/logos/usdcr-v2.svg' : `/logos/${token.symbol.toLowerCase()}.svg`} alt={`${token.symbol} logo`} loading="lazy"/><div className="token-meta"><b>{token.name}</b><span>{token.symbol}</span><small>{token.address ? shortAddress(token.address) : 'Address not configured'}</small></div><div className="token-state"><b className="good">Balance</b><span>{!account ? 'Connect wallet' : chainId !== GIWA_TESTNET_CHAIN_ID ? 'Switch to GIWA Sepolia' : `${exploreBalances[token.symbol] ?? 'Loading…'} ${token.symbol}`}</span></div></article>)}</div> : <div className="explore-empty"><Search size={22}/><b>No matching tokens</b><span>Try another token name, symbol, or contract address.</span><button className="secondary-button" onClick={() => setExploreSearch('')}>Clear search</button></div>}</section>}

      {tab === 'Swap' && <section className="swap-layout swap-only">
        <div className="swap-card">
          <div className="card-top"><div><h2>Swap</h2><p>Exchange tokens instantly</p></div><button className="icon-button" onClick={() => setSettingsOpen(!settingsOpen)} aria-label="Swap settings"><Settings2 size={19}/></button></div>
          {settingsOpen && <div className="settings-panel"><label>Slippage tolerance</label><div className="slippage-options">{['0.1','0.5','1.0'].map(v => <button key={v} className={slippage === v ? 'selected' : ''} onClick={() => setSlippage(v)}>{v}%</button>)}</div><p>Quotes and transaction settings will be supplied by the verified Ammora integration.</p></div>}
          <div className="amount-panel"><div className="amount-label"><span>You pay</span><span>Balance {inputTokenBalance}</span></div><div className="amount-row"><input value={fromAmount} onChange={e => {setFromAmount(e.target.value);setSwapReview(null);}} placeholder="0.0" inputMode="decimal" aria-label="Amount to swap"/><button className="token-select" onClick={() => setNotice('The token pair is determined by the ALMM pool inspected in the Pools tab.')}><img className="swap-token-logo" src={swapInputSymbol === 'USDCR' ? '/logos/usdcr-v2.svg' : `/logos/${swapInputSymbol.toLowerCase()}.svg`} alt="" aria-hidden="true"/>{swapInputSymbol}<ChevronDown size={16}/></button></div><div className="amount-foot"><span>Amount in</span><span>{poolResult ? 'Verified pool' : 'No pool selected'}</span></div></div>
          <div className="switch-wrap"><button type="button" className="switch-button" onClick={switchSwapDirection} aria-label="Switch tokens" title="Switch WETH and READY" aria-pressed={quoteDirection === 'quote-to-base'}><ArrowDownUp size={18}/></button></div>
          <div className="amount-panel"><div className="amount-label"><span>You receive</span><span>Balance {outputTokenBalance}</span></div><div className="amount-row"><input value={swapReview?.output ?? (swapQuotePreview ? swapQuotePreview : '')} readOnly placeholder="0.0" aria-label="Estimated receive amount"/><button className="token-select muted" onClick={() => setNotice('The token pair is determined by the ALMM pool inspected in the Pools tab.')}><img className="swap-token-logo" src={swapOutputSymbol === 'USDCR' ? '/logos/usdcr-v2.svg' : `/logos/${swapOutputSymbol.toLowerCase()}.svg`} alt="" aria-hidden="true"/>{swapOutputSymbol}<ChevronDown size={16}/></button></div><div className="amount-foot"><span>Estimated amount</span><span>{swapReview ? 'Review prepared' : swapQuotePreviewStatus || 'Enter amount for estimate'}</span></div></div>
          {poolResult && poolResult.baseToken.toLowerCase() === GIWA_WETH_ADDRESS.toLowerCase() && quoteDirection === 'base-to-quote' && <button className="secondary-button" onClick={wrapEthForSwap} disabled={swapActionLoading || !account || !isTestnet}>{swapActionLoading ? 'Wrapping…' : 'Wrap ETH → WETH'}</button>}
          <div className="trade-details"><div><span>Price</span><b>—</b></div><div><span>Slippage tolerance</span><b>{slippage}%</b></div><div><span>Network fee</span><b>—</b></div><div><span>Route</span><b>Awaiting Ammora SDK</b></div></div>
          <button className="primary-button" onClick={prepareSwap} disabled={swapActionLoading || !account || !isTestnet || !poolResult}>{swapActionLoading ? 'Preparing…' : 'READY SWAP'}</button>
          {quoteError && <p className="pool-error" role="alert">{quoteError}</p>}
          {swapReview && <div className="market-result">
            <div><span>Pool</span><b>{shortAddress(swapReview.pool)}</b></div>
            <div><span>Input</span><b>{swapReview.input}</b></div>
            <div><span>Estimated output</span><b>{swapReview.output}</b></div>
            <div><span>Minimum received</span><b>{swapReview.minimum}</b></div>
            <div><span>Approval requirements</span><b>{swapReview.approvals.length ? swapReview.approvals.map(a => `${shortAddress(a.token)} → ${shortAddress(a.spender)} · ${a.amount}`).join('; ') : 'None'}</b></div>
          </div>}
          {swapTxHash && <p className="safety-note">Transaction: {swapTxHash}</p>}
          {account && !isTestnet && <button className="secondary-button" onClick={requestTestnetSwitch}>Switch wallet to GIWA Testnet</button>}
          <div className="safety-note"><LockKeyhole size={13}/> Only verified ALMM pools are supported. Approvals are limited to the planned amounts, quotes are rechecked before submission, and the wallet requests confirmation for every transaction.</div>
        </div>
      </section>}

      {tab === 'Pools' && <section className="pool-page pools-directory">
        <div className="pools-stats-grid">
          <div className="pools-stat-wide"><span>Total Value Locked</span><strong>—</strong><small>Analytics unavailable</small></div>
          <div className="pools-stat"><span>24h Volume</span><strong>—</strong></div>
          <div className="pools-stat"><span>24h Fees</span><strong>—</strong></div>
          <div className="pools-stat"><span>Pools</span><strong>{poolResult ? '1' : '—'}</strong></div>
          <div className="pools-stat"><span>Transactions</span><strong>—</strong></div>
        </div>
        <div className="pools-toolbar">
          <label className="pools-search"><Search size={17}/><input value={poolSearch} onChange={e => setPoolSearch(e.target.value)} placeholder="Search for pools" aria-label="Search pools"/></label>
          <button type="button" className="pools-sort" onClick={() => setPoolSortDescending(value => !value)}><span>↕</span> TVL {poolSortDescending ? '↓' : '↑'}</button>
        </div>
        <div className="pools-heading"><div><h2>Liquidity pools</h2><p>Verified pools on GIWA Sepolia</p></div></div>
        {poolLoading && <div className="pools-status">Discovering verified pools…</div>}
        {poolError && <p className="pool-error" role="alert">{poolError}</p>}
        {poolResult && filteredPoolMatches && <div className="pool-list">
          <button type="button" className="pool-list-row" onClick={() => setTab('Swap')} aria-label={`Open ${poolResult.pair} swap`}>
            <div className="pool-pair-logos">
              <img src={poolResult.baseSymbol === 'WETH' ? '/logos/weth.svg' : `/logos/${poolResult.baseSymbol.toLowerCase()}.svg`} alt="" />
              <img src={poolResult.quoteSymbol === 'READY' ? '/logos/ready.svg' : `/logos/${poolResult.quoteSymbol.toLowerCase()}.svg`} alt="" />
            </div>
            <div className="pool-pair-info">
              <div className="pool-pair-title">{poolResult.baseSymbol}/{poolResult.quoteSymbol}<span className="pool-count-pill">Verified · {poolResult.binStep} bps</span></div>
              <div className="pool-pair-subtitle">TVL — <span>Pool {shortAddress(poolAddress)}</span></div>
            </div>
            <div className="pool-apr"><strong>—</strong><span>APR</span></div>
          </button>
        </div>}
        {poolResult && !filteredPoolMatches && <div className="pools-status">No pools match your search.</div>}
        {!poolLoading && !poolResult && !poolError && <div className="pools-status">No verified pool found yet. Pool discovery is still running.</div>}
        <div className="pools-footnote"><ShieldCheck size={14}/> Pool details are verified directly against the GIWA Sepolia ALMM factory. TVL and APR are shown only when reliable pool analytics are available.</div>
      </section>}

      {tab === 'Create' && <section className="pool-page create-page">
        <div className="empty-state market-discovery create-pool-panel">
          <div className="create-flow-heading">
            <div className="empty-icon"><Droplets size={25}/></div>
            <div><h2>Create liquidity pool</h2><p>Choose a token pair, verify the factory, then set a range and deposit liquidity.</p></div>
          </div>
          <div className="market-fields">
            <label>Base token<button type="button" className="pool-token-picker-trigger" onClick={() => {setTokenPickerTarget('base');setTokenPickerSearch('');}}>{TOKEN_REGISTRY.find(token => token.address?.toLowerCase() === marketBase.toLowerCase())?.symbol ?? shortAddress(marketBase)} <span>Choose token ›</span></button></label>
            <label>Quote token<button type="button" className="pool-token-picker-trigger" onClick={() => {setTokenPickerTarget('quote');setTokenPickerSearch('');}}>{TOKEN_REGISTRY.find(token => token.address?.toLowerCase() === marketQuote.toLowerCase())?.symbol ?? shortAddress(marketQuote)} <span>Choose token ›</span></button></label>
            <label>Bin step (bps)<input value={marketBinStep} onChange={e => {setMarketBinStep(e.target.value);setMarketResult(null);setMarketActiveBinId(null);setPoolAddress('');}} inputMode="numeric"/></label>
            <label>Reference price (Quote per 1 Base)<input value={marketInitialPrice} onChange={e => {setMarketInitialPrice(e.target.value);setMarketResult(null);setMarketActiveBinId(null);setPoolAddress('');}} inputMode="decimal" placeholder="Enter independently verified price"/></label>
          </div>
          <button className="secondary-button market-button" onClick={discoverMarket} disabled={marketLoading}>{marketLoading ? 'Checking factory…' : 'Check pool availability'}</button>
          {marketError && <p className="pool-error" role="alert">{marketError}</p>}
          {marketResult && <div className="market-result">
            <div><span>Pair</span><b>{marketResult.baseSymbol} / {marketResult.quoteSymbol}</b></div>
            <div><span>Factory</span><b>{marketResult.route === 'existing-pool' ? 'Existing pool verified' : 'New pool can be created'}</b></div>
            <div><span>Pool address</span><b>{shortAddress(marketResult.route === 'existing-pool' ? marketResult.existingPool : marketResult.predictedPool)}</b></div>
            <div><span>Token policy</span><b>{marketResult.basePolicySupported && marketResult.quotePolicySupported ? 'Both tokens supported' : 'Policy check failed'}</b></div>
            {marketResult.issues.map((issue,i)=><p className="pool-error" key={i}>{issue}</p>)}
            {marketResult.route === 'no-existing-pool' && <button className="primary-button market-button" onClick={createAlmmPool} disabled={createPoolLoading || !account || !isTestnet || marketResult.issues.length > 0 || !marketResult.basePolicySupported || !marketResult.quotePolicySupported}>{createPoolLoading ? 'Creating pool…' : 'Create pool'}</button>}
            {!account && <p>Connect your wallet to continue.</p>}
            {account && !isTestnet && <button className="secondary-button" onClick={requestTestnetSwitch}>Switch to GIWA Sepolia</button>}
            {createdPoolTx && <p>Pool transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + createdPoolTx} target="_blank" rel="noreferrer">{shortAddress(createdPoolTx)}</a></p>}
          </div>}
        </div>

        {marketResult?.route === 'existing-pool' && marketResult.basePolicySupported && marketResult.quotePolicySupported && marketActiveBinId !== null && <>
          <div className="create-pool-summary">
            <div className="create-pair-title"><div className="create-pair-icons"><img src={`/logos/${marketResult.baseSymbol.toLowerCase()}.svg`} alt=""/><img src={`/logos/${marketResult.quoteSymbol.toLowerCase()}.svg`} alt=""/></div><div><h2>{marketResult.baseSymbol}/{marketResult.quoteSymbol}</h2><span>ALMM · {marketBinStep} bps bin step</span></div></div>
            <div className="create-stat-grid"><div><span>Liquidity</span><b>—</b><small>Data unavailable</small></div><div><span>Volume 24h</span><b>—</b><small>Data unavailable</small></div><div><span>Fees 24h</span><b>—</b><small>Data unavailable</small></div></div>
          </div>
          <div className="create-step-tabs">
            <button className={createFlowStep === 'range' ? 'active' : ''} onClick={() => setCreateFlowStep('range')}>1. Price range</button>
            <button className={createFlowStep === 'deposit' ? 'active' : ''} onClick={() => setCreateFlowStep('deposit')}>2. Deposit</button>
          </div>
          {createFlowStep === 'range' && <div className="create-range-card">
            <h2>Set price range</h2>
            <p className="create-current-price">Current price: <b>{createCurrentPrice.toLocaleString(undefined,{maximumFractionDigits:8})}</b> {marketResult.quoteSymbol} per {marketResult.baseSymbol}</p>
            <div className="range-control-row">
              <div className="range-control"><span>Lower range</span><div><button type="button" onClick={() => setRangeLowerPercent(String(Math.max(1,Number(rangeLowerPercent)-1)))} aria-label="Decrease lower range">−</button><b>−{rangeLowerPercent}%</b><button type="button" onClick={() => setRangeLowerPercent(String(Math.min(99,Number(rangeLowerPercent)+1)))} aria-label="Increase lower range">+</button></div></div>
              <div className="range-control"><span>Upper range</span><div><button type="button" onClick={() => setRangeUpperPercent(String(Math.max(1,Number(rangeUpperPercent)-1)))} aria-label="Decrease upper range">−</button><b>+{rangeUpperPercent}%</b><button type="button" onClick={() => setRangeUpperPercent(String(Math.min(400,Number(rangeUpperPercent)+1)))} aria-label="Increase upper range">+</button></div></div>
            </div>
            <div className="range-visual" aria-label="Selected price range preview"><div className="range-band"/><div className="range-center-line"/><div className="range-edge range-edge-left"/><div className="range-edge range-edge-right"/><span className="range-current-label">Current reference</span></div>
            <div className="range-price-values"><div><span>Min price</span><b>{(createCurrentPrice*(1-Number(rangeLowerPercent)/100)).toLocaleString(undefined,{maximumFractionDigits:8})}</b><small>{marketResult.quoteSymbol} per {marketResult.baseSymbol}</small></div><div><span>Max price</span><b>{(createCurrentPrice*(1+Number(rangeUpperPercent)/100)).toLocaleString(undefined,{maximumFractionDigits:8})}</b><small>{marketResult.quoteSymbol} per {marketResult.baseSymbol}</small></div></div>
            <p className="create-range-note">The range is converted to ALMM bins from the pool's active bin before the position is prepared. No liquidity is deposited in this step.</p>
            <button className="primary-button market-button" onClick={() => setCreateFlowStep('deposit')}>Continue to deposit</button>
          </div>}
          {createFlowStep === 'deposit' && <div className="create-deposit-card">
            <h2>Deposit tokens</h2><p>Enter the amounts to add within your selected price range.</p>
            <label>{marketResult.baseSymbol} amount<input className="create-deposit-input" value={positionBaseAmount} onChange={e => setPositionBaseAmount(e.target.value)} inputMode="decimal" placeholder="0.0"/></label>
            <label>{marketResult.quoteSymbol} amount<input className="create-deposit-input" value={positionQuoteAmount} onChange={e => setPositionQuoteAmount(e.target.value)} inputMode="decimal" placeholder="0.0"/></label>
            <div className="deposit-range-summary"><span>Price range</span><b>{(Number(marketInitialPrice)*(1-Number(rangeLowerPercent)/100)).toLocaleString(undefined,{maximumFractionDigits:8})} – {(Number(marketInitialPrice)*(1+Number(rangeUpperPercent)/100)).toLocaleString(undefined,{maximumFractionDigits:8})} {marketResult.quoteSymbol}/{marketResult.baseSymbol}</b><button type="button" onClick={() => setCreateFlowStep('range')}>Edit range</button></div>
            {createdPosition && <div className="created-position-result"><b>Liquidity position created · NFT #{createdPosition.tokenId}</b><a href={'https://sepolia-explorer.giwa.io/tx/' + createdPosition.tx} target="_blank" rel="noreferrer">View transaction</a></div>}
            <button className="primary-button market-button" onClick={createAlmmPosition} disabled={createPositionLoading || !account || !isTestnet}>{createPositionLoading ? 'Preparing deposit / waiting for wallet…' : 'Approve & deposit liquidity'}</button>
            {!account && <p>Connect your wallet to deposit liquidity.</p>}
            {account && !isTestnet && <p className="pool-error">Switch to GIWA Sepolia before depositing.</p>}
          </div>}
        </>}
        {tokenPickerTarget && <div className="token-picker-backdrop" role="presentation" onClick={() => setTokenPickerTarget(null)}><section className="token-picker-modal" role="dialog" aria-modal="true" aria-label="Select token" onClick={e => e.stopPropagation()}><div className="token-picker-heading"><button type="button" onClick={() => setTokenPickerTarget(null)} aria-label="Back">‹</button><div><b>Select token</b><small>Only enabled GIWA Sepolia assets are shown</small></div><button type="button" onClick={() => setTokenPickerTarget(null)} aria-label="Close">×</button></div><label className="token-picker-search"><Search size={16}/><input value={tokenPickerSearch} onChange={e => setTokenPickerSearch(e.target.value)} placeholder="Search name or paste address"/></label><div className="token-picker-list">{filteredPickerTokens.map(token => <button type="button" className="token-picker-row" key={token.symbol} onClick={() => {if(token.address){if(tokenPickerTarget==='base')setMarketBase(token.address);else setMarketQuote(token.address);setMarketResult(null);setMarketActiveBinId(null);setPoolAddress('');setTokenPickerTarget(null);}}}><img src={`/logos/${token.symbol.toLowerCase()}.svg`} alt=""/><span><b>{token.symbol}</b><small>{token.name}</small></span><small>GIWA</small></button>)}</div><p className="token-picker-note">Only verified enabled assets can be used for pool creation.</p></section></div>}
      </section>}

            {tab === 'More' && <section className="more-page"><div className="more-grid">
        <button className="more-card" type="button" onClick={() => setTab('Portfolio')}><PieChart/><b>Portfolio</b><span>View and manage your liquidity positions.</span></button>
        <a className="more-card" href="https://sepolia-bridge.giwa.io/" target="_blank" rel="noreferrer"><ArrowLeftRight/><b>Bridge</b><span>Bridge ETH between Ethereum Sepolia and GIWA.</span><small>GIWA bridge · Superbridge</small></a>
        <a className="more-card" href="https://faucet.giwa.io/" target="_blank" rel="noreferrer"><Droplets/><b>Faucet</b><span>Get free ETH for gas on GIWA.</span><small>Official GIWA faucet</small></a>
      </div></section>}
      {tab === 'Portfolio' && <section className="pool-page"><div className="empty-state market-discovery"><div className="empty-icon"><LayoutGrid size={26}/></div><h2>Your liquidity positions.</h2><p>Portfolio scans ALMM NFTs from ERC-721 Transfer history on GIWA Sepolia, then verifies ownerOf and position details directly on-chain. History is read in block ranges to respect RPC limits.</p><button className="primary-button market-button" onClick={loadOwnedAlmmPositions} disabled={lpLoading || !account || !isTestnet}>{lpLoading ? 'Scanning wallet positions…' : 'Refresh LP positions'}</button>{!account && <button className="secondary-button" onClick={connectWallet}>Connect wallet</button>}{account && !isTestnet && <p className="pool-error">Switch your wallet to GIWA Sepolia to view positions.</p>}{lpError && <p className="pool-error" role="alert">{lpError}</p>}{lpPositions.length > 0 && <div className="market-result">{lpPositions.map(position => <div key={position.tokenId}><span>ALMM Position NFT #{position.tokenId}</span><b>{position.pair} · {position.binStep} bps · bins {position.lowerBinId}–{position.upperBinId}</b><small>{shortAddress(position.pool)}</small></div>)}</div>}{account && isTestnet && lpPositions.length === 0 && !lpLoading && <p>Select Refresh LP positions to scan NFTs owned by your wallet.</p>}</div><div className="empty-state market-discovery"><h2>Withdraw liquidity.</h2><p>Withdrawals use the official Ammora SDK 0.3.9 plan. Enter an NFT shown in the list above. Your wallet will request transaction confirmation.</p><div className="market-fields"><label>Position NFT ID<input value={withdrawTokenId} onChange={e => setWithdrawTokenId(e.target.value)} inputMode="numeric" placeholder="e.g. 1"/></label><label>Withdraw share (%)<input value={withdrawSharePercent} onChange={e => setWithdrawSharePercent(e.target.value)} inputMode="decimal" placeholder="100"/></label></div><button className="primary-button market-button" onClick={withdrawAlmmLiquidity} disabled={withdrawLoading || !account || !isTestnet}>{withdrawLoading ? 'Preparing / confirming withdrawal…' : 'Withdraw liquidity'}</button>{withdrawTx && <p>Withdrawal transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + withdrawTx} target="_blank" rel="noreferrer">{withdrawTx}</a></p>}{lpError && <p className="pool-error" role="alert">{lpError}</p>}</div></section>}

      
    </main>
    <footer><a className="footer-brand" href="#top">READY SWAP</a><span>Independent DEX interface · GIWA</span><span className="footer-right"><Clock3 size={13}/> Early development</span></footer>
    <nav className="bottom-nav" aria-label="Main navigation">{navItems.map(({name, icon: Icon}) => <button key={name} className={`bottom-nav-item ${tab === name ? 'active' : ''}`} onClick={() => setTab(name)} aria-current={tab === name ? 'page' : undefined}><Icon size={20}/><span>{name}</span></button>)}</nav>
  </div>;
}
