// Simulate discovery and the final atomic RPC read by public key. Only the
// recorded xQc fixture supplies every account. Other pool tests set balances.
export function lpRead(pool, accounts, slot, holders = []) {
  return async (method, [key, options]) => {
    if (options.commitment !== 'finalized') throw new Error('Expected finalized RPC');
    if (method === 'getAccountInfo' && key === pool) return { context: { slot }, value: accounts[pool] };
    if (method === 'getMultipleAccounts') return { context: { slot }, value: key.map(k => accounts[k] ?? null) };
    if (method === 'getTokenLargestAccounts') {
      return { context: { slot }, value: holders.map(address => ({
        address, amount: accounts[address].data.parsed.info.tokenAmount.amount,
      })) };
    }
    throw new Error(method);
  };
}

export const system = '11111111111111111111111111111111';
export const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const lpToken = (mint, amount, owner) => ({
  owner: tokenProgram,
  data: { parsed: { type: 'account', info: { mint, owner, state: 'initialized', tokenAmount: { amount } } } },
});
export function poolAccounts(pool, fields, supply, base, quote) {
  return {
    [pool.pool]: { owner: pool.owner, data: [pool.data, 'base64'] },
    [fields.lpMint]: { owner: tokenProgram, data: { parsed: { type: 'mint', info: { supply } } } },
    [fields.baseVault]: base == null ? null : lpToken(fields.baseMint, base, pool.pool),
    [fields.quoteVault]: quote == null ? null : lpToken(fields.quoteMint, quote, pool.pool),
  };
}
