/**
 * Fetch public Blockscout verification metadata for the two READY SWAP assets.
 * No wallet or transaction is involved. Missing/unverified source is reported, not bypassed.
 */
const explorer = 'https://sepolia-explorer.giwa.io';
const tokens = [
  { symbol: 'READY', address: '0xcdaa86fac5776eDb80BDEFb4b18dB7Ea14084755' },
  { symbol: 'TAMM', address: '0x10B3Cc2fc981277Ada576891CF649D0ABA768B06' },
];

for (const token of tokens) {
  const response = await fetch(`${explorer}/api/v2/smart-contracts/${token.address}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    console.log(JSON.stringify({
      ...token,
      explorerStatus: response.status,
      verification: 'UNAVAILABLE',
      note: 'Explorer source metadata could not be retrieved; no verification claim is made.',
    }));
    continue;
  }
  const data = await response.json();
  const source = typeof data.source_code === 'string'
    ? data.source_code
    : data.source_code == null ? '' : JSON.stringify(data.source_code);
  console.log(JSON.stringify({
    ...token,
    contractName: data.name ?? null,
    isVerified: data.is_verified ?? null,
    isFullyVerified: data.is_fully_verified ?? null,
    compilerVersion: data.compiler_version ?? null,
    optimizationEnabled: data.optimization_enabled ?? null,
    isProxy: data.is_proxy ?? null,
    proxyType: data.proxy_type ?? null,
    implementations: data.implementations ?? [],
    sourceCodeLength: source.length,
    sourceCode: source || null,
    additionalSources: data.additional_sources ?? [],
  }, null, 2));
}
