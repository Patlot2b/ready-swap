// READY SWAP rebuilt UI: ALMM bin price-scale visualization.
//
// Data honesty note: the app state exposes the pool's active bin, bin step,
// spot price, and the active bin's reserves, but it does NOT read per-bin
// liquidity for neighbouring bins. BinScale therefore renders a clearly
// labelled price/bin *scale* (each step is one bin at the pool's bin step),
// never invented liquidity depth, TVL, APR, or volume.

function formatPrice(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: value >= 1 ? 4 : 10,
    minimumFractionDigits: value >= 1 ? 2 : 0,
  }).format(value);
}

/** Compact reserve display: grouped thousands, capped decimals. Full precision stays in the title tooltip. */
function formatReserve(value: string): string {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return value;
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: parsed >= 1000 ? 2 : parsed >= 1 ? 4 : 6,
  }).format(parsed);
}

export type BinScaleProps = {
  activeBin: number;
  binStepBps: number;
  /** Quote received per 1 base at the active bin (pool spot price). */
  spotPriceQuotePerBase: number;
  baseSymbol: string;
  quoteSymbol: string;
  /** Real on-chain reserves of the active bin only. */
  activeBaseReserve: string;
  activeQuoteReserve: string;
};

const BIN_OFFSETS = Array.from({ length: 21 }, (_, i) => i - 10);

export function BinScale({
  activeBin,
  binStepBps,
  spotPriceQuotePerBase,
  baseSymbol,
  quoteSymbol,
  activeBaseReserve,
  activeQuoteReserve,
}: BinScaleProps) {
  const stepFactor = 1 + binStepBps / 10_000;
  const priceAt = (offset: number) => spotPriceQuotePerBase * Math.pow(stepFactor, offset);
  return (
    <section className="bin-scale" aria-label="ALMM bin price scale">
      <div className="bin-scale-head">
        <div>
          <h3>ALMM bin scale</h3>
          <p>
            Price ladder around the active bin. Each step is one bin
            ({binStepBps} bps) — schematic scale, not liquidity depth.
          </p>
        </div>
        <span className="bin-scale-badge">Active bin {activeBin}</span>
      </div>
      <div className="bin-scale-bars" role="img"
        aria-label={`Bins ${activeBin - 10} to ${activeBin + 10}, active bin ${activeBin}, spot price 1 ${baseSymbol} = ${formatPrice(spotPriceQuotePerBase)} ${quoteSymbol}`}>
        {BIN_OFFSETS.map((offset) => (
          <div
            key={offset}
            className={`bin-scale-bar${offset === 0 ? ' active' : ''}${offset < 0 ? ' below' : ' above'}`}
            style={{ height: `${30 + (offset + 10) * 2.4}px` }}
            title={`Bin ${activeBin + offset}: 1 ${baseSymbol} = ${formatPrice(priceAt(offset))} ${quoteSymbol}`}
          />
        ))}
      </div>
      <div className="bin-scale-axis">
        <span>Bin {activeBin - 10}<br />{formatPrice(priceAt(-10))}</span>
        <span className="bin-scale-axis-active">Bin {activeBin}<br />{formatPrice(spotPriceQuotePerBase)} {quoteSymbol}</span>
        <span>Bin {activeBin + 10}<br />{formatPrice(priceAt(10))}</span>
      </div>
      <div className="bin-scale-stats">
        <div><span>Spot price</span><b>1 {baseSymbol} = {formatPrice(spotPriceQuotePerBase)} {quoteSymbol}</b></div>
        <div><span>Bin step</span><b>{binStepBps} bps</b></div>
        <div><span>Active-bin reserves</span><b title={`${activeBaseReserve} ${baseSymbol} · ${activeQuoteReserve} ${quoteSymbol}`}>{formatReserve(activeBaseReserve)} {baseSymbol} · {formatReserve(activeQuoteReserve)} {quoteSymbol}</b></div>
      </div>
    </section>
  );
}

