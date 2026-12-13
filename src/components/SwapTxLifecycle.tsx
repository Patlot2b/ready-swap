// READY SWAP rebuilt UI: swap transaction lifecycle steps,
// derived purely from existing swap state (quote preview -> prepare/execute
// simulation + wallet confirmation -> tx hash pending -> receipt result).

type StepState = 'done' | 'active' | 'pending' | 'failed';

export type SwapTxLifecycleProps = {
  hasQuote: boolean;
  quoteCalculating: boolean;
  actionLoading: boolean;
  txHash: string;
  txFailed: boolean;
  hasError: boolean;
};

/**
 * Transaction lifecycle derived purely from existing swap state:
 * quote preview -> prepare/execute (simulation + wallet confirmation)
 * -> tx hash submitted (pending) -> receipt resolved (success/failure).
 */
export function SwapTxLifecycle({
  hasQuote,
  quoteCalculating,
  actionLoading,
  txHash,
  txFailed,
  hasError,
}: SwapTxLifecycleProps) {
  const succeeded = Boolean(txHash) && !actionLoading && !txFailed;
  const failed = hasError || txFailed;
  const steps: { label: string; detail: string; state: StepState }[] = [
    {
      label: 'Quote & simulation',
      detail: quoteCalculating ? 'Calculating…' : hasQuote || actionLoading || txHash ? 'Quote ready' : 'Enter an amount',
      state: failed && !txHash && !hasQuote ? 'failed'
        : quoteCalculating ? 'active'
        : hasQuote || actionLoading || txHash ? 'done' : 'pending',
    },
    {
      label: 'Wallet confirmation',
      detail: txHash ? 'Confirmed in wallet' : actionLoading ? 'Check your wallet' : 'You sign every tx',
      state: txHash ? 'done'
        : actionLoading ? 'active'
        : failed && hasQuote ? 'failed' : 'pending',
    },
    {
      label: 'Pending on-chain',
      detail: txHash && actionLoading ? 'Waiting for receipt…' : txHash ? 'Receipt received' : 'Not submitted',
      state: txHash && actionLoading ? 'active'
        : succeeded ? 'done'
        : txHash && txFailed ? 'failed' : 'pending',
    },
    {
      label: 'Result',
      detail: succeeded ? 'Swap successful' : failed ? 'Failed or cancelled' : '—',
      state: succeeded ? 'done' : failed ? 'failed' : 'pending',
    },
  ];
  return (
    <ol className="tx-lifecycle" aria-label="Swap transaction progress">
      {steps.map((step, index) => (
        <li key={step.label} className={`tx-step ${step.state}`}>
          <span className="tx-step-dot" aria-hidden="true">
            {step.state === 'done' ? '✓' : step.state === 'failed' ? '✕' : index + 1}
          </span>
          <span className="tx-step-text"><b>{step.label}</b><small>{step.detail}</small></span>
        </li>
      ))}
    </ol>
  );
}
