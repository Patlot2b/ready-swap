/**
 * Seed an existing READY/WETH ALMM pool with initial liquidity.
 * Preview: ALMM_POOL=0x... node scripts/seed-ready-weth-pool.mjs
 * Send: ALMM_SEND=1 ALMM_POOL=0x... AMMORA_PRIVATE_KEY=0x... node scripts/seed-ready-weth-pool.mjs
 * Never commit the private key.
 */
import {
  ALMMClient, almmFactoryAbi, almmPositionManagerAbi,
  createAmmoraDeploymentSource, giwaSepoliaAutoRouteDeployment,
  giwaSepoliaAutoRoutePoolProfiles,
} from '@ammora-protocol/sdk';
import {
  createPublicClient, createWalletClient, defineChain, erc20Abi,
  formatUnits, getAddress, http, isAddress, parseUnits,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const CHAIN_ID = 91342;
const RPC_URL = 'https://sepolia-rpc.giwa.io';
const EXPECTED_WALLET = getAddress('0x1924bbe55dca0715d25f8e5c07528ecade8e725b');
const READY = getAddress('0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755');
const WETH = getAddress('0x4200000000000000000000000000000000000006');
const BASE_AMOUNT = '0.1';
const QUOTE_AMOUNT = '15000';
const SLIPPAGE_BPS = 100;
const SEND = process.env.AMMORA_SEND === '1';
const poolInput = process.env.ALMM_POOL;
if (!poolInput || !isAddress(poolInput)) throw new Error('Set ALMM_POOL to the exact verified pool address.');
const POOL = getAddress(poolInput);

const deployment = giwaSepoliaAutoRouteDeployment;
if (deployment.chain.id !== CHAIN_ID) throw new Error('Wrong Ammora deployment chain: ' + deployment.chain.id);
const chain = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: deployment.chain.rpcUrls } },
});
const publicClient = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 0 }) });
const clientOptions = {
  deploymentSource: createAmmoraDeploymentSource([deployment]),
  factoryProfiles: giwaSepoliaAutoRoutePoolProfiles,
};
const contracts = deployment.contracts.liquidityMarketMaker;
const transferAbi = [{
  type: 'event', name: 'Transfer',
  inputs: [
    { indexed: true, name: 'from', type: 'address' },
    { indexed: true, name: 'to', type: 'address' },
    { indexed: true, name: 'tokenId', type: 'uint256' },
  ],
}];

async function main() {
  if (await publicClient.getChainId() !== CHAIN_ID) throw new Error('RPC is not GIWA Sepolia.');
  const registered = await publicClient.readContract({
    address: contracts.factory, abi: almmFactoryAbi, functionName: 'isPool', args: [POOL],
  });
  if (!registered) throw new Error('Pool is not registered in the selected GIWA ALMM factory.');

  const sdk = new ALMMClient(publicClient, POOL, contracts.positionManager, contracts.binLens, clientOptions);
  const state = await sdk.getPoolState();
  if (state.baseToken.toLowerCase() !== WETH.toLowerCase() ||
      state.quoteToken.toLowerCase() !== READY.toLowerCase()) {
    throw new Error('Pool token mismatch. Expected WETH as Base and READY as Quote.');
  }

  const [baseDecimals, quoteDecimals, baseSymbol, quoteSymbol] = await Promise.all([
    publicClient.readContract({ address: WETH, abi: erc20Abi, functionName: 'decimals' }),
    publicClient.readContract({ address: READY, abi: erc20Abi, functionName: 'decimals' }),
    publicClient.readContract({ address: WETH, abi: erc20Abi, functionName: 'symbol' }),
    publicClient.readContract({ address: READY, abi: erc20Abi, functionName: 'symbol' }),
  ]);
  const totalBaseAmount = parseUnits(BASE_AMOUNT, baseDecimals);
  const totalQuoteAmount = parseUnits(QUOTE_AMOUNT, quoteDecimals);

  const [baseBalance, quoteBalance] = await Promise.all([
    publicClient.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [EXPECTED_WALLET] }),
    publicClient.readContract({ address: READY, abi: erc20Abi, functionName: 'balanceOf', args: [EXPECTED_WALLET] }),
  ]);
  console.log('\nREADY/WETH initial liquidity — GIWA Sepolia');
  console.log('Pool:', POOL);
  console.log('Pair:', baseSymbol + ' / ' + quoteSymbol);
  console.log('Active bin:', state.activeId);
  console.log('Bin step:', state.binStepBps, 'bps');
  console.log('Live current fee:', state.currentFeeBps, 'bps');
  console.log('Requested deposit:', BASE_AMOUNT, baseSymbol, '+', QUOTE_AMOUNT, quoteSymbol);
  console.log('Target price:', '1 READY = 0.000006666 WETH (approx.)');
  console.log('Wallet:', EXPECTED_WALLET);
  console.log('Wallet balances:', formatUnits(baseBalance, baseDecimals), baseSymbol, '/',
    formatUnits(quoteBalance, quoteDecimals), quoteSymbol);

  if (baseBalance < totalBaseAmount || quoteBalance < totalQuoteAmount) {
    throw new Error('Wallet balance is below the requested amounts. No approvals or liquidity transaction sent.');
  }

  const makePlan = (activeId, recipient) => sdk.planCreateStrategyPosition({
    lowerBinId: activeId,
    upperBinId: activeId,
    totalBaseAmount,
    totalQuoteAmount,
    strategy: 0,
    shareSlippageBps: SLIPPAGE_BPS,
    maxActiveBinSlippage: 5,
    recipient,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
  });
  const plan = await makePlan(state.activeId, EXPECTED_WALLET);
  console.log('\nSingle-bin position plan:', state.activeId, 'to', state.activeId);
  console.log('Approvals:');
  if (!plan.approvalRequirements.length) console.log('  none');
  for (const item of plan.approvalRequirements) {
    console.log(' ', item.token, 'spender:', item.spender, 'exact amount:', item.amount.toString());
  }
  console.log('Position transaction target:', plan.transaction.to);
  console.log('Native value:', (plan.transaction.value ?? 0n).toString());
  console.log('Mode:', SEND ? 'SEND ENABLED' : 'READ-ONLY PREVIEW');

  if (!SEND) {
    console.log('\nNo transaction sent. Review the pool, active bin, amounts and approval list.');
    return;
  }

  const privateKey = process.env.AMMORA_PRIVATE_KEY;
  if (!privateKey || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error('Provide AMMORA_PRIVATE_KEY securely as a 32-byte hex key.');
  }
  const account = privateKeyToAccount(privateKey);
  if (account.address.toLowerCase() !== EXPECTED_WALLET.toLowerCase()) {
    throw new Error('Signer does not match expected wallet. Nothing was sent.');
  }
  const wallet = createWalletClient({ account, chain, transport: http(RPC_URL, { retryCount: 0 }) });

  const freshState = await sdk.getPoolState();
  if (freshState.activeId !== state.activeId) throw new Error('Active bin changed. Re-run preview; no approvals sent.');
  const [freshBase, freshQuote] = await Promise.all([
    publicClient.readContract({ address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
    publicClient.readContract({ address: READY, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
  ]);
  if (freshBase < totalBaseAmount || freshQuote < totalQuoteAmount) throw new Error('Balances changed; no transaction sent.');

  for (const requirement of plan.approvalRequirements) {
    const allowance = await publicClient.readContract({
      address: requirement.token, abi: erc20Abi, functionName: 'allowance',
      args: [account.address, requirement.spender],
    });
    if (allowance >= requirement.amount) continue;
    const approval = await publicClient.simulateContract({
      account, address: requirement.token, abi: erc20Abi,
      functionName: 'approve', args: [requirement.spender, requirement.amount],
    });
    const approvalHash = await wallet.writeContract(approval.request);
    console.log('Approval transaction:', approvalHash);
    const approvalReceipt = await publicClient.waitForTransactionReceipt({ hash: approvalHash });
    if (approvalReceipt.status !== 'success') throw new Error('Approval failed; liquidity was not submitted. Tx: ' + approvalHash);
  }

  const finalState = await sdk.getPoolState();
  if (finalState.activeId !== state.activeId) {
    throw new Error('Active bin changed after approvals. Re-run preview; do not reuse stale plan.');
  }
  const finalPlan = await makePlan(finalState.activeId, account.address);
  await publicClient.call({
    account: account.address,
    to: finalPlan.transaction.to,
    data: finalPlan.transaction.data,
    value: finalPlan.transaction.value ?? 0n,
  });
  const hash = await wallet.sendTransaction({
    account, chain, to: finalPlan.transaction.to,
    data: finalPlan.transaction.data, value: finalPlan.transaction.value ?? 0n,
  });
  console.log('Liquidity transaction:', hash);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('Liquidity transaction reverted. Do not blindly retry. Tx: ' + hash);

  const events = await publicClient.getContractEvents({
    address: contracts.positionManager, abi: transferAbi, eventName: 'Transfer',
    args: { from: '0x0000000000000000000000000000000000000000', to: account.address },
    fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber,
  });
  const minted = events.find((event) => event.transactionHash === hash);
  if (!minted || !minted.args.tokenId) {
    throw new Error('Receipt succeeded but position NFT was not identified. Do not retry. Tx: ' + hash);
  }
  const tokenId = minted.args.tokenId;
  const owner = await publicClient.readContract({
    address: contracts.positionManager, abi: almmPositionManagerAbi,
    functionName: 'ownerOf', args: [tokenId],
  });
  if (owner.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error('NFT owner verification failed. Do not retry. Tx: ' + hash);
  }
  console.log('\nINITIAL LIQUIDITY POSITION CREATED');
  console.log('Pool:', POOL);
  console.log('Position NFT ID:', tokenId.toString());
  console.log('Owner:', owner);
  console.log('Transaction:', hash);
  console.log('Explorer: https://sepolia-explorer.giwa.io/tx/' + hash);
}

main().catch((error) => {
  console.error('\nERROR:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
