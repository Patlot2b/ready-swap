import { useEffect, useMemo, useState } from 'react';
import { createPublicClient, createWalletClient, custom, defineChain, erc20Abi, formatEther, formatUnits, getAddress, http, isAddress, parseAbi, parseEventLogs, parseUnits, zeroAddress } from 'viem';
import { ALMMClient, ALMMFactoryClient, almmFactoryAbi, almmPositionManagerAbi, buildRegisterStandardToken, getALMMBinIdFromPriceX128, planERC20Approvals, minOutFromSlippage } from '@ammora-protocol/sdk';
import { ArrowDownUp, ArrowLeftRight, BarChart3, ChevronDown, CircleHelp, Clock3, Compass, Droplets, ExternalLink, Globe2, LayoutGrid, LockKeyhole, PieChart, Search, Settings2, ShieldCheck, Wallet, X } from 'lucide-react';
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
type Tab = 'Explore' | 'Swap' | 'Pools' | 'Portfolio' | 'More';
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
  const [account, setAccount] = useState('');
  const [chainId, setChainId] = useState<number | null>(null);
  const [nativeBalance, setNativeBalance] = useState('—');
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
  const [quoteAmount, setQuoteAmount] = useState('');
  const [quoteDirection, setQuoteDirection] = useState<'quote-to-base' | 'base-to-quote'>('base-to-quote');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [quoteResult, setQuoteResult] = useState<{ input: string; output: string; minimum: string; unfilled: string; fee: string; partial: boolean } | null>(null);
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

  async function refreshWallet() {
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

  async function connectWallet() {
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
            ? 'WETH / READY pool found and verified. The Swap screen is now connected to this pool.'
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
    if (!/^\d+(\\.\d+)?$/.test(fromAmount) || Number(fromAmount) <= 0) {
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
    if (!/^\d+(\\.\d+)?$/.test(fromAmount) || Number(fromAmount) <= 0) { setQuoteError('Enter a valid token amount.'); return; }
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
      setSwapReview({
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
      });
    } catch (error) {
      setQuoteError(error instanceof Error ? error.message : 'Unable to prepare the swap.');
    } finally {
      setSwapActionLoading(false);
    }
  }

  async function executeSwap() {
    setQuoteError('');
    if (!swapReview || !account || !isTestnet || !getWalletProvider()) {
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
      const pool = getAddress(swapReview.pool);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const canonical = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!canonical) throw new Error('The pool is no longer registered with the factory.');
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      const livePoolState = await sdk.getPoolState();
      await requireAmmoraTokenPolicy(livePoolState.baseToken, livePoolState.quoteToken);
      const expectedInputToken = quoteDirection === 'base-to-quote' ? livePoolState.baseToken : livePoolState.quoteToken;
      const expectedOutputToken = quoteDirection === 'base-to-quote' ? livePoolState.quoteToken : livePoolState.baseToken;
      if (expectedInputToken.toLowerCase() !== swapReview.inputToken.toLowerCase()
        || expectedOutputToken.toLowerCase() !== swapReview.outputToken.toLowerCase()) {
        setSwapReview(null);
        throw new Error('The pool token pair does not match the review. Swap cancelled; inspect the pool again and prepare a new quote.');
      }
      const baseForQuote = quoteDirection === 'base-to-quote';
      const slippageBps = Math.round(Number(slippage) * 100);
      const plan = await sdk.planSwapExactInput({
        includedAmountIn: BigInt(swapReview.inputRaw),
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
      const reviewedApprovals = swapReview.approvals.map((item) => ({
        token: item.token.toLowerCase(), spender: item.spender.toLowerCase(), amount: item.amount,
      }));
      if (plan.quote.amountInLeft > 0n || plan.quote.amountOut.toString() !== swapReview.outputRaw
        || freshMinimum.toString() !== swapReview.minimumRaw
        || JSON.stringify(freshApprovals) !== JSON.stringify(reviewedApprovals)) {
        setSwapReview(null);
        throw new Error('The price, minimum output, or approval changed. Prepare a new quote and review the latest details.');
      }
      const wallet = createWalletClient({ chain: giwaPublicClient.chain, transport: custom(getWalletProvider()! as never) });
      const walletAccount = getAddress(account);
      const outputToken = getAddress(swapReview.outputToken);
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
      if (outputBalanceAfter - outputBalanceBefore < BigInt(swapReview.minimumRaw)) {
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

  async function getSwapQuote() {
    setQuoteError('');
    setQuoteResult(null);
    if (!poolResult || !isAddress(poolAddress)) {
      setQuoteError('Inspect an ALMM pool first.');
      return;
    }
    if (!/^\d+(\.\d+)?$/.test(quoteAmount) || Number(quoteAmount) <= 0) {
      setQuoteError('Enter a valid token amount greater than zero.');
      return;
    }
    setQuoteLoading(true);
    try {
      const pool = getAddress(poolAddress);
      const contracts = ammoraDeployment.contracts.liquidityMarketMaker;
      const isCanonicalPool = await giwaPublicClient.readContract({ address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [pool] });
      if (!isCanonicalPool) throw new Error('The pool is no longer verified by the ALMM Factory.');
      const sdk = new ALMMClient(giwaPublicClient, pool, contracts.positionManager, contracts.binLens, ammoraClientOptions);
      await requireAmmoraTokenPolicy(poolResult.baseToken, poolResult.quoteToken);
      const baseForQuote = quoteDirection === 'base-to-quote';
      const inputDecimals = baseForQuote ? poolResult.baseDecimals : poolResult.quoteDecimals;
      const outputDecimals = baseForQuote ? poolResult.quoteDecimals : poolResult.baseDecimals;
      const inputSymbol = baseForQuote ? poolResult.baseSymbol : poolResult.quoteSymbol;
      const outputSymbol = baseForQuote ? poolResult.quoteSymbol : poolResult.baseSymbol;
      const amountIn = parseUnits(quoteAmount, inputDecimals);
      const quoted = await sdk.quoteExactInput(amountIn, baseForQuote);
      const slippageBps = BigInt(Math.round(Number(slippage) * 100));
      const minimumOut = minOutFromSlippage(quoted.amountOut, slippageBps);
      setQuoteResult({
        input: `${formatUnits(amountIn - quoted.amountInLeft, inputDecimals)} ${inputSymbol}`,
        output: `${formatUnits(quoted.amountOut, outputDecimals)} ${outputSymbol}`,
        minimum: `${formatUnits(minimumOut, outputDecimals)} ${outputSymbol}`,
        unfilled: `${formatUnits(quoted.amountInLeft, inputDecimals)} ${inputSymbol}`,
        fee: `${String(poolResult.fee)} · slippage ${slippage}%`,
        partial: quoted.amountInLeft > 0n,
      });
    } catch (error) {
      setQuoteError(error instanceof Error ? error.message : 'Unable to read the ALMM quote. Try again.');
    } finally {
      setQuoteLoading(false);
    }
  }

  const navItems: { name: Tab; icon: typeof ArrowLeftRight }[] = [
    { name: 'Explore', icon: Compass }, { name: 'Swap', icon: ArrowLeftRight }, { name: 'Pools', icon: Droplets }, { name: 'Portfolio', icon: PieChart }, { name: 'More', icon: LayoutGrid },
  ];
  const pageTitle = useMemo(() => ({ Explore: 'Explore tokens', Swap: 'Swap tokens', Pools: 'Liquidity pools', Portfolio: 'Your portfolio', More: 'More options' })[tab], [tab]);
  const filteredExploreTokens = useMemo(() => TOKEN_REGISTRY.filter(token => `${token.name} ${token.symbol} ${token.address ?? ''}`.toLowerCase().includes(exploreSearch.trim().toLowerCase())), [exploreSearch]);

  return <div className="app-shell">
    <header className="topbar">
      <a className="brand" href="#top" aria-label="READY SWAP home"><span className="brand-mark"><ArrowLeftRight size={21}/></span><span>READY<span className="brand-light"> SWAP</span><small>DECENTRALIZED EXCHANGE</small></span></a>
      <div className="top-actions"><span className="network-pill"><span className="pulse-dot"/>GIWA TESTNET</span><button className="wallet-button" onClick={account ? () => setNotice(`Connected wallet: ${account}`) : connectWallet} disabled={connecting}><Wallet size={16}/>{connecting ? 'Connecting…' : account ? shortAddress(account) : 'Connect wallet'}</button></div>
    </header>
    <main id="top" className="main-content">
      <div className="eyebrow"><span className="eyebrow-line"/>THE GIWA ECOSYSTEM</div>
      <div className="page-heading"><div><h1>{pageTitle}<span className="heading-period">.</span></h1><p>Trade, provide liquidity, and explore tokens on GIWA.</p></div><div className="testnet-chip"><ShieldCheck size={15}/> TESTNET ENVIRONMENT</div></div>
      {notice && <div className="notice" role="status"><CircleHelp size={16}/><span>{notice}</span><button onClick={() => setNotice('')} aria-label="Dismiss notice"><X size={15}/></button></div>}

      {tab === 'Explore' && <section className="explore-page"><div className="explore-toolbar"><div className="explore-network"><Globe2 size={16}/> GIWA Sepolia</div><label className="explore-search"><Search size={18}/><input value={exploreSearch} onChange={e => setExploreSearch(e.target.value)} placeholder="Search tokens" aria-label="Search tokens"/>{exploreSearch && <button type="button" className="search-clear" onClick={() => setExploreSearch('')} aria-label="Clear token search"><X size={15}/></button>}</label></div><div className="explore-summary"><span>{filteredExploreTokens.length} of {TOKEN_REGISTRY.length} tokens</span><span>Registry data only · no estimated prices</span></div>{filteredExploreTokens.length ? <div className="token-list">{filteredExploreTokens.map(token => <article className="token-row" key={token.symbol}><div className="token-avatar">{token.symbol.slice(0,1)}</div><div className="token-meta"><b>{token.name}</b><span>{token.symbol}</span><small>{token.address ? shortAddress(token.address) : 'Address not configured'}</small></div><div className="token-state"><b className={token.enabled ? 'good' : ''}>{token.enabled ? 'Enabled in app' : 'Planned'}</b><span>{token.status === 'active' ? 'Registry entry active' : 'Not enabled for trading'}</span></div></article>)}</div> : <div className="explore-empty"><Search size={22}/><b>No matching tokens</b><span>Try another token name, symbol, or contract address.</span><button className="secondary-button" onClick={() => setExploreSearch('')}>Clear search</button></div>}<div className="explore-note"><ShieldCheck size={16}/><span>Token listing reflects the app registry only. On-chain Ammora policy and factory checks remain mandatory.</span></div><button className="primary-button explore-action" onClick={() => setTab('Pools')}>Explore ALMM pools <ExternalLink size={15}/></button></section>}

      {tab === 'Swap' && <section className="swap-layout">
        <div className="swap-card">
          <div className="card-top"><div><h2>Swap</h2><p>Exchange tokens instantly</p></div><button className="icon-button" onClick={() => setSettingsOpen(!settingsOpen)} aria-label="Swap settings"><Settings2 size={19}/></button></div>
          {settingsOpen && <div className="settings-panel"><label>Slippage tolerance</label><div className="slippage-options">{['0.1','0.5','1.0'].map(v => <button key={v} className={slippage === v ? 'selected' : ''} onClick={() => setSlippage(v)}>{v}%</button>)}</div><p>Quotes and transaction settings will be supplied by the verified Ammora integration.</p></div>}
          <div className="amount-panel"><div className="amount-label"><span>You pay</span><span>Balance {inputTokenBalance}</span></div><div className="amount-row"><input value={fromAmount} onChange={e => {setFromAmount(e.target.value);setSwapReview(null);}} placeholder="0.0" inputMode="decimal" aria-label="Amount to swap"/><button className="token-select" onClick={() => setNotice('The token pair is determined by the ALMM pool inspected in the Pools tab.')}>{poolResult ? (quoteDirection === 'base-to-quote' ? poolResult.baseSymbol : poolResult.quoteSymbol) : (quoteDirection === 'base-to-quote' ? 'WETH' : 'READY')}<ChevronDown size={16}/></button></div><div className="amount-foot"><span>Amount in</span><span>{poolResult ? 'Verified pool' : 'No pool selected'}</span></div></div>
          <div className="switch-wrap"><button type="button" className="switch-button" onClick={switchSwapDirection} aria-label="Switch tokens" title="Switch WETH and READY" aria-pressed={quoteDirection === 'quote-to-base'}><ArrowDownUp size={18}/></button></div>
          <div className="amount-panel"><div className="amount-label"><span>You receive</span><span>Balance {outputTokenBalance}</span></div><div className="amount-row"><input value={swapReview?.output ?? (swapQuotePreview ? swapQuotePreview : '')} readOnly placeholder="0.0" aria-label="Estimated receive amount"/><button className="token-select muted" onClick={() => setNotice('The token pair is determined by the ALMM pool inspected in the Pools tab.')}>{poolResult ? (quoteDirection === 'base-to-quote' ? poolResult.quoteSymbol : poolResult.baseSymbol) : (quoteDirection === 'base-to-quote' ? 'READY' : 'WETH')}<ChevronDown size={16}/></button></div><div className="amount-foot"><span>Estimated amount</span><span>{swapReview ? 'Review prepared' : swapQuotePreviewStatus || 'Enter amount for estimate'}</span></div></div>
          {poolResult && poolResult.baseToken.toLowerCase() === GIWA_WETH_ADDRESS.toLowerCase() && quoteDirection === 'base-to-quote' && <button className="secondary-button" onClick={wrapEthForSwap} disabled={swapActionLoading || !account || !isTestnet}>{swapActionLoading ? 'Wrapping…' : 'Wrap ETH → WETH'}</button>}
          <div className="trade-details"><div><span>Price</span><b>—</b></div><div><span>Slippage tolerance</span><b>{slippage}%</b></div><div><span>Network fee</span><b>—</b></div><div><span>Route</span><b>Awaiting Ammora SDK</b></div></div>
          <button className="primary-button" onClick={prepareSwap} disabled={swapActionLoading || !account || !isTestnet || !poolResult}>{swapActionLoading ? 'Preparing…' : 'Prepare swap'}</button>
          {quoteError && <p className="pool-error" role="alert">{quoteError}</p>}
          {swapReview && <div className="market-result">
            <div><span>Pool</span><b>{shortAddress(swapReview.pool)}</b></div>
            <div><span>Input</span><b>{swapReview.input}</b></div>
            <div><span>Estimated output</span><b>{swapReview.output}</b></div>
            <div><span>Minimum received</span><b>{swapReview.minimum}</b></div>
            <div><span>Approval requirements</span><b>{swapReview.approvals.length ? swapReview.approvals.map(a => `${shortAddress(a.token)} → ${shortAddress(a.spender)} · ${a.amount}`).join('; ') : 'None'}</b></div>
            <button className="primary-button" onClick={executeSwap} disabled={swapActionLoading}>{swapActionLoading ? 'Waiting for wallet…' : 'Approve & Swap'}</button>
          </div>}
          {swapTxHash && <p className="safety-note">Transaction: {swapTxHash}</p>}
          {account && !isTestnet && <button className="secondary-button" onClick={requestTestnetSwitch}>Switch wallet to GIWA Testnet</button>}
          <div className="safety-note"><LockKeyhole size={13}/> Only verified ALMM pools are supported. Approvals are limited to the planned amounts, quotes are rechecked before submission, and the wallet requests confirmation for every transaction.</div>
        </div>
        <aside className="side-column"><div className="info-card"><div className="info-icon"><Globe2 size={19}/></div><h3>Built for GIWA</h3><p>A focused trading experience for the GIWA ecosystem, starting on testnet.</p><div className="info-divider"/><div className="info-row"><span>Network</span><b>GIWA Testnet</b></div><div className="info-row"><span>Chain ID</span><b>{GIWA_TESTNET_CHAIN_ID}</b></div><div className="info-row"><span>Native gas balance</span><b>{nativeBalance}</b></div><div className="info-row"><span>Wallet status</span><b className={account ? 'good' : ''}>{account ? 'Connected' : 'Not connected'}</b></div><div className="info-row"><span>Network status</span><b className={isTestnet ? 'good' : ''}>{chainLabel}</b></div></div><div className="info-card feature-card"><div className="feature-heading"><Droplets size={18}/><span>Liquidity tools</span></div><p>Create ALMM pools, add liquidity to owned NFT positions, inspect wallet positions, and prepare withdrawals on GIWA Sepolia.</p><button className="text-button" onClick={() => setTab('Pools')}>Explore pools <ExternalLink size={14}/></button></div></aside>
      </section>}

      {tab === 'Pools' && <section className="pool-page"><div className="empty-state market-discovery"><div className="empty-icon"><BarChart3 size={26}/></div><h2>Find an ALMM market.</h2><p>READY SWAP supports two target pairs: WETH / READY as the primary market and WETH / TAMM for policy diagnostics. ALMM requires ERC-20 assets, so native ETH must be represented by WETH. Find market checks bytecode, metadata, and factory preflight. TAMM remains read-only until its EIP-1167 implementation is independently verified and supported by the Ammora Registry.</p><div className="market-preset-row"><button type="button" className="secondary-button" onClick={() => {setMarketBase(GIWA_WETH_ADDRESS);setMarketQuote(READY_TOKEN_ADDRESS);setMarketInitialPrice('');setMarketResult(null);setMarketError('');setPoolResult(null);setSwapReview(null);}}>WETH / READY · Primary</button><button type="button" className="secondary-button" onClick={() => {setMarketBase('0x10B3Cc2fc981277Ada576891CF649D0ABA768B06');setMarketQuote(GIWA_WETH_ADDRESS);setMarketInitialPrice('');setMarketResult(null);setMarketError('');setPoolResult(null);setSwapReview(null);}}>WETH / TAMM · Policy test</button></div><div className="pool-readonly-note">READY registration has been confirmed on-chain. Run Find market to re-check current Ammora Registry support for WETH / READY. Explorer verification is not a security audit. The default probe amount is 1 raw unit (0.000000000000000001 READY).</div><div className="market-fields"><label>READY probe amount (raw, 18 decimals)<input value={readyProbeAmountRaw} onChange={e => setReadyProbeAmountRaw(e.target.value)} inputMode="numeric"/></label></div><div className="pool-readonly-note">Connected wallet: {account ? shortAddress(account) : 'Not connected'}. Registry registration: {readyTokenSupported === true ? 'READY is already supported globally; no wallet needs to register it again.' : readyTokenSupported === false ? 'READY is not yet supported by the Registry.' : 'Checking Registry status…'} {account && readyWalletAllowance !== null ? 'This wallet allowance: ' + readyWalletAllowance.toString() + ' raw units.' : ''}</div>{readyTokenSupported !== true && <div className="market-preset-row"><button type="button" className="secondary-button" onClick={approveReadyRegistry} disabled={!account || !isTestnet || readyRegistrationLoading !== 'idle' || readyWalletAllowance !== null && readyWalletAllowance >= readyProbeAmountValue}>{readyRegistrationLoading === 'approve' ? 'Waiting for approval…' : readyWalletAllowance !== null && readyWalletAllowance >= readyProbeAmountValue ? 'READY already approved by this wallet' : 'Approve READY to Registry'}</button><button type="button" className="secondary-button" onClick={registerReadyToken} disabled={!account || !isTestnet || readyRegistrationLoading !== 'idle' || readyWalletAllowance === null || readyWalletAllowance < readyProbeAmountValue}>{readyRegistrationLoading === 'register' ? 'Registering READY…' : 'Register READY'}</button></div>}{readyRegistrationTx && <p>Registration/approval transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + readyRegistrationTx} target="_blank" rel="noreferrer">{readyRegistrationTx}</a></p>}<div className="market-fields"><label>Base token address<input value={marketBase} onChange={e => {setMarketBase(e.target.value);setMarketInitialPrice('');setMarketResult(null);}} placeholder="GIWA WETH address (Base)"/></label><label>Quote token address<input value={marketQuote} onChange={e => {setMarketQuote(e.target.value);setMarketInitialPrice('');setMarketResult(null);}} placeholder="READY token address (Quote)"/></label><label>Bin step (bps)<input value={marketBinStep} onChange={e => {setMarketBinStep(e.target.value);setMarketResult(null);}} inputMode="numeric"/></label><label>Initial price (Quote per 1 Base)<input value={marketInitialPrice} onChange={e => {setMarketInitialPrice(e.target.value);setMarketResult(null);}} inputMode="decimal" placeholder="Use independent price reference"/></label></div><button className="primary-button market-button" onClick={discoverMarket} disabled={marketLoading}>{marketLoading ? 'Searching factory…' : 'Find market'}</button>{marketError && <p className="pool-error" role="alert">{marketError}</p>}{marketResult && <div className="market-result"><div><span>Verified ERC-20 pair</span><b>{marketResult.baseSymbol} ({marketResult.baseDecimals}) / {marketResult.quoteSymbol} ({marketResult.quoteDecimals})</b></div><div><span>Discovery result</span><b>{marketResult.route === 'existing-pool' ? 'Existing pool found' : 'No existing pool for this key'}</b></div><div><span>Existing pool</span><b>{marketResult.existingPool}</b></div><div><span>Predicted address (not deployed)</span><b>{marketResult.predictedPool}</b></div><div><span>Proposed initial active bin</span><b>{marketResult.initialBinId === null ? 'Set price and run Find market' : marketResult.initialBinId}</b></div><div><span>Ammora Registry — Base</span><b>{marketResult.basePolicySupported ? 'SUPPORTED' : 'NOT SUPPORTED'}</b></div><div><span>Ammora Registry — Quote</span><b>{marketResult.quotePolicySupported ? 'SUPPORTED' : 'NOT SUPPORTED'}</b></div><div><span>Factory / Registry issues</span><b>{marketResult.issues.length ? marketResult.issues.join(', ') : 'None reported'}</b></div>{marketResult.route === 'existing-pool' ? <p>The pool address has been entered in the inspector below. Select Inspect pool to read its state and request a quote.</p> : <><p>Preflight found no pool for this pair and bin step. Enter the initial price in Quote per 1 Base, run Find market again, then review the active bin and token policies before creating a pool.</p><button className="primary-button" onClick={createAlmmPool} disabled={createPoolLoading || !account || !isTestnet || marketResult.issues.length > 0 || marketResult.initialBinId === null}>{createPoolLoading ? 'Waiting for wallet confirmation…' : 'Create pool with Ammora SDK'}</button>{!account && <p>Connect your wallet first. Transactions are submitted only after you approve them in your wallet.</p>}{account && !isTestnet && <p>Switch your wallet to GIWA Sepolia to enable pool creation.</p>}</>}{createdPoolTx && <p>Transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + createdPoolTx} target="_blank" rel="noreferrer">{createdPoolTx}</a></p>}{marketResult.route === 'existing-pool' && isAddress(poolAddress) && <div className="position-create"><h3>Provide initial liquidity</h3><p>Open a new balanced ALMM position across bins around the current active price. Token approvals and position creation are separate wallet confirmations.</p><div className="market-fields"><label>Base amount ({marketResult.baseSymbol})<input value={positionBaseAmount} onChange={e => setPositionBaseAmount(e.target.value)} inputMode="decimal" placeholder="0.0"/></label><label>Quote amount ({marketResult.quoteSymbol})<input value={positionQuoteAmount} onChange={e => setPositionQuoteAmount(e.target.value)} inputMode="decimal" placeholder="0.0"/></label><label>Range width (bins each side)<input value={positionWidth} onChange={e => setPositionWidth(e.target.value)} inputMode="numeric"/></label></div><button className="primary-button market-button" onClick={createAlmmPosition} disabled={createPositionLoading || !account || !isTestnet}>{createPositionLoading ? 'Preparing / confirming position…' : 'Create liquidity position'}</button>{createdPosition && <p>Position NFT #{createdPosition.tokenId} · <a href={'https://sepolia-explorer.giwa.io/tx/' + createdPosition.tx} target="_blank" rel="noreferrer">View transaction</a></p>}<div className="position-topup"><h3>Add liquidity to an existing position</h3><p>Only the connected wallet that owns the position NFT can add liquidity. The existing bin range is read from chain.</p><div className="market-fields"><label>Position NFT ID<input value={topUpTokenId} onChange={e => setTopUpTokenId(e.target.value)} inputMode="numeric" placeholder="e.g. 1"/></label><label>Additional Base ({marketResult.baseSymbol})<input value={topUpBaseAmount} onChange={e => setTopUpBaseAmount(e.target.value)} inputMode="decimal" placeholder="0.0"/></label><label>Additional Quote ({marketResult.quoteSymbol})<input value={topUpQuoteAmount} onChange={e => setTopUpQuoteAmount(e.target.value)} inputMode="decimal" placeholder="0.0"/></label></div><button className="primary-button market-button" onClick={addLiquidityToPosition} disabled={topUpLoading || !account || !isTestnet}>{topUpLoading ? 'Preparing / confirming top-up…' : 'Add liquidity to NFT'}</button>{topUpTx && <p>Liquidity added · <a href={'https://sepolia-explorer.giwa.io/tx/' + topUpTx} target="_blank" rel="noreferrer">View transaction</a></p>}</div></div>}</div>}<div className="pool-readonly-note"><LockKeyhole size={13}/> Native ETH cannot be used directly in ALMM. GIWA WETH: {GIWA_WETH_ADDRESS}. READY: {READY_TOKEN_ADDRESS}. Token registry: {TOKEN_REGISTRY.filter(token => token.enabled).map(token => token.symbol).join(', ')}. The pair must still pass runtime checks, token policy checks, and pool availability checks.</div></div><div className="empty-state pool-inspector"><div className="empty-icon"><Droplets size={26}/></div><h2>Inspect an ALMM pool.</h2><p>Enter a GIWA Testnet pool address to read its token pair and bin state through the Ammora SDK.</p><div className="pool-input-row"><input value={poolAddress} onChange={e => setPoolAddress(e.target.value)} placeholder="0x… ALMM pool address" aria-label="ALMM pool contract address"/><button className="primary-button" onClick={() => { void inspectPool(); }} disabled={poolLoading}>{poolLoading ? 'Inspecting…' : 'Inspect pool'}</button></div>{poolError && <p className="pool-error" role="alert">{poolError}</p>}{poolResult && <><div className="pool-result"><div><span>Token pair</span><b>{poolResult.pair}</b></div><div><span>Bin step</span><b>{poolResult.binStep} bps</b></div><div><span>Active bin</span><b>{poolResult.activeBin}</b></div><div><span>Current fee</span><b>{poolResult.fee}</b></div><div><span>Pool status</span><b>{poolResult.status}</b></div></div><div className="quote-panel"><h3>Read-only swap quote</h3><p>Price simulation from the inspected pool. No approvals or transactions are performed.</p><div className="quote-direction"><button className={quoteDirection === 'quote-to-base' ? 'selected' : ''} onClick={() => {setQuoteDirection('quote-to-base');setQuoteResult(null)}}>{poolResult.quoteSymbol} → {poolResult.baseSymbol}</button><button className={quoteDirection === 'base-to-quote' ? 'selected' : ''} onClick={() => {setQuoteDirection('base-to-quote');setQuoteResult(null)}}>{poolResult.baseSymbol} → {poolResult.quoteSymbol}</button></div><label className="quote-label" htmlFor="quote-amount">Input amount ({quoteDirection === 'base-to-quote' ? poolResult.baseSymbol : poolResult.quoteSymbol})</label><input id="quote-amount" className="quote-amount" value={quoteAmount} onChange={e => setQuoteAmount(e.target.value)} placeholder="0.0" inputMode="decimal"/><button className="primary-button quote-button" onClick={getSwapQuote} disabled={quoteLoading}>{quoteLoading ? 'Calculating quote…' : 'Get quote'}</button>{quoteError && <p className="pool-error" role="alert">{quoteError}</p>}{quoteResult && <div className="quote-result"><div><span>Input used</span><b>{quoteResult.input}</b></div><div><span>Estimated output</span><b>{quoteResult.output}</b></div><div><span>Minimum output</span><b>{quoteResult.minimum}</b></div><div><span>Unfilled input</span><b>{quoteResult.unfilled}</b></div><div><span>Pool fee / slippage</span><b>{quoteResult.fee}</b></div></div>}{quoteResult?.partial && <p className="pool-error">The pool cannot fill the entire input within its current liquidity range. This quote must not be executed as a full swap.</p>}</div></>}<div className="pool-readonly-note"><LockKeyhole size={13}/> This check only reads contract data. No approvals or transactions are performed.</div></div><div className="pool-boundary"><b>No pool has been selected automatically.</b><p>Pool membership in the selected ALMM factory deployment is checked before reading state. This check does not guarantee liquidity availability or enable swaps or LP management.</p></div></section>}
      {tab === 'More' && <section className="more-page"><div className="more-grid"><button className="more-card" onClick={() => {setTab('Pools');setNotice('Liquidity tools are available in Pools.')}}><Droplets/><b>Liquidity tools</b><span>Create pools, add liquidity, inspect positions, and withdraw.</span></button><button className="more-card" onClick={() => {setTab('Explore');setNotice('Token registry opened.')}}><Search/><b>Token registry</b><span>Review configured and planned assets for GIWA Sepolia.</span></button><button className="more-card" onClick={() => {setTab('Swap');setSettingsOpen(true);}}><Settings2/><b>Swap settings</b><span>Review slippage tolerance and swap preparation settings.</span></button><button className="more-card" onClick={account ? (isTestnet ? () => setNotice(`Wallet connected: ${shortAddress(account)} · ${chainLabel}`) : requestTestnetSwitch) : connectWallet}><Wallet/><b>{account ? (isTestnet ? "Wallet connected" : "Switch to GIWA Sepolia") : "Connect wallet"}</b><span>{account ? `${shortAddress(account)} · ${chainLabel}` : "Connect a wallet to access testnet features."}</span></button><article className="more-card more-static"><ShieldCheck/><b>Network & safety</b><span>GIWA Sepolia · Chain ID {GIWA_TESTNET_CHAIN_ID}. Never share your seed phrase or private key.</span><small>Testnet only · Verify every transaction in your wallet</small></article></div></section>}
      {tab === 'Portfolio' && <section className="pool-page"><div className="empty-state market-discovery"><div className="empty-icon"><LayoutGrid size={26}/></div><h2>Your liquidity positions.</h2><p>Portfolio scans ALMM NFTs from ERC-721 Transfer history on GIWA Sepolia, then verifies ownerOf and position details directly on-chain. History is read in block ranges to respect RPC limits.</p><button className="primary-button market-button" onClick={loadOwnedAlmmPositions} disabled={lpLoading || !account || !isTestnet}>{lpLoading ? 'Scanning wallet positions…' : 'Refresh LP positions'}</button>{!account && <button className="secondary-button" onClick={connectWallet}>Connect wallet</button>}{account && !isTestnet && <p className="pool-error">Switch your wallet to GIWA Sepolia to view positions.</p>}{lpError && <p className="pool-error" role="alert">{lpError}</p>}{lpPositions.length > 0 && <div className="market-result">{lpPositions.map(position => <div key={position.tokenId}><span>ALMM Position NFT #{position.tokenId}</span><b>{position.pair} · {position.binStep} bps · bins {position.lowerBinId}–{position.upperBinId}</b><small>{shortAddress(position.pool)}</small></div>)}</div>}{account && isTestnet && lpPositions.length === 0 && !lpLoading && <p>Select Refresh LP positions to scan NFTs owned by your wallet.</p>}</div><div className="empty-state market-discovery"><h2>Withdraw liquidity.</h2><p>Withdrawals use the official Ammora SDK 0.3.9 plan. Enter an NFT shown in the list above. Your wallet will request transaction confirmation.</p><div className="market-fields"><label>Position NFT ID<input value={withdrawTokenId} onChange={e => setWithdrawTokenId(e.target.value)} inputMode="numeric" placeholder="e.g. 1"/></label><label>Withdraw share (%)<input value={withdrawSharePercent} onChange={e => setWithdrawSharePercent(e.target.value)} inputMode="decimal" placeholder="100"/></label></div><button className="primary-button market-button" onClick={withdrawAlmmLiquidity} disabled={withdrawLoading || !account || !isTestnet}>{withdrawLoading ? 'Preparing / confirming withdrawal…' : 'Withdraw liquidity'}</button>{withdrawTx && <p>Withdrawal transaction: <a href={'https://sepolia-explorer.giwa.io/tx/' + withdrawTx} target="_blank" rel="noreferrer">{withdrawTx}</a></p>}{lpError && <p className="pool-error" role="alert">{lpError}</p>}</div></section>}

      <section className="bottom-banner"><div className="banner-icon"><ShieldCheck size={20}/></div><div><b>Testnet first. Safety always.</b><p>READY SWAP is currently configured for GIWA Testnet only. Never enter your seed phrase or private key.</p></div><span className="banner-status"><span className="pulse-dot"/>TESTNET ONLY</span></section>
    </main>
    <footer><a className="footer-brand" href="#top">READY SWAP</a><span>Independent DEX interface · GIWA Testnet</span><span className="footer-right"><Clock3 size={13}/> Early development</span></footer>
    <nav className="bottom-nav" aria-label="Main navigation">{navItems.map(({name, icon: Icon}) => <button key={name} className={`bottom-nav-item ${tab === name ? 'active' : ''}`} onClick={() => setTab(name)} aria-current={tab === name ? 'page' : undefined}><Icon size={20}/><span>{name}</span></button>)}</nav>
  </div>;
}
