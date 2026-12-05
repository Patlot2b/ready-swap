/**
 * Fetch public Blockscout verification metadata for READY, TAMM, USDCR, and any
 * implementation addresses reported by the explorer. Read-only; no signing.
 */
const explorer = 'https://sepolia-explorer.giwa.io';
const tokens = [
  { symbol: 'READY', address: '0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755' },
  { symbol: 'TAMM', address: '0x10B3Cc2fc981277Ada576891CF649D0ABA768B06' },
  { symbol: 'USDCR', address: '0x895c4d4CAc36B87D024E61BAFD3253d4c3D8e436' },
];

async function inspect(label, address) {
  const response = await fetch(`${explorer}/api/v2/smart-contracts/${address}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    return {
      label, address, explorerStatus: response.status,
      verification: 'UNAVAILABLE',
      note: 'Explorer source metadata could not be retrieved; no verification claim is made.',
    };
  }
  const data = await response.json();
  const source = typeof data.source_code === 'string'
    ? data.source_code
    : data.source_code == null ? '' : JSON.stringify(data.source_code);
  return {
    label,
    address,
    contractName: data.name ?? null,
    isVerified: data.is_verified ?? null,
    isFullyVerified: data.is_fully_verified ?? null,
    compilerVersion: data.compiler_version ?? null,
    optimizationEnabled: data.optimization_enabled ?? null,
    proxyType: data.proxy_type ?? null,
    implementations: data.implementations ?? [],
    sourceCodeLength: source.length,
    sourceCode: source || null,
    additionalSources: data.additional_sources ?? [],
  };
}

for (const token of tokens) {
  const result = await inspect(token.symbol, token.address);
  console.log(JSON.stringify(result, null, 2));
  for (const implementation of result.implementations ?? []) {
    if (implementation.address_hash) {
      const impl = await inspect(`${token.symbol} implementation (${implementation.name ?? 'unknown'})`, implementation.address_hash);
      console.log(JSON.stringify(impl, null, 2));
    }
  }
}
