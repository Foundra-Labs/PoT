import { TOKEN_PROGRAMS } from './wallet.mjs';

const programs = new Set([...TOKEN_PROGRAMS, '11111111111111111111111111111111',
  'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', 'ComputeBudget111111111111111111111111111111']);
const isTransfer = type => type === 'transfer' || type === 'transferChecked';
const isInit = type => ['initializeAccount', 'initializeAccount2', 'initializeAccount3'].includes(type);
const rawAmount = value => typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) : null;
const quantity = info => rawAmount(info.tokenAmount?.amount ?? info.amount);

/** Accept one signed, equal-amount forwarding step through a token account opened and closed in this receipt. */
export function closedRelayTransfers(records, mint) {
  const results = new Map();
  for (const {signature, tx} of records) {
    const meta = tx?.meta, message = tx?.transaction?.message;
    if (!mint || !signature || tx?.transaction?.signatures?.[0] !== signature || meta?.err !== null ||
        !Number.isSafeInteger(tx.slot) || !Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0 ||
        !Array.isArray(meta.preTokenBalances) || !Array.isArray(meta.postTokenBalances) ||
        !Array.isArray(message?.instructions) || !Array.isArray(message.accountKeys)) continue;
    const keys = message.accountKeys;
    const signers = new Set(keys.filter(key => key?.signer).map(key => key.pubkey));
    const balances = list => new Map(list.map(r => [keys[r.accountIndex]?.pubkey, r]));
    const before = balances(meta.preTokenBalances), after = balances(meta.postTokenBalances);
    const inner = new Map((meta.innerInstructions || []).map(g => [g.index, g.instructions]));
    const instructions = message.instructions.flatMap((ix, i) => [ix, ...(inner.get(i) || [])]);
    // Venue and unparsed SPL receipts have different semantics and require their own decoder.
    if (instructions.some(ix => !programs.has(ix.programId) || (TOKEN_PROGRAMS.includes(ix.programId) && !ix.parsed?.info))) continue;
    const operations = instructions.flatMap((ix, index) => TOKEN_PROGRAMS.includes(ix.programId)
      ? [{ index, program: ix.programId, type: ix.parsed.type, info: ix.parsed.info }] : []);
    for (const init of operations.filter(op => isInit(op.type) && op.info.mint === mint)) {
      const relay = init.info.account, relayOwner = init.info.owner;
      if (!relay || !signers.has(relayOwner) || before.has(relay) || after.has(relay)) continue;
      const touching = operations.filter(op => op.type !== 'initializeImmutableOwner' &&
        [op.info.source,op.info.destination,op.info.account].includes(relay));
      const [open, credit, forward, close] = touching;
      if (touching.length !== 4 || open !== init || !isTransfer(credit.type) || !isTransfer(forward.type) ||
          close.type !== 'closeAccount' || touching.some(op => op.program !== init.program) ||
          credit.info.destination !== relay || forward.info.source !== relay || close.info.account !== relay ||
          forward.info.authority !== relayOwner || close.info.owner !== relayOwner) continue;
      const source = credit.info.authority, origin = credit.info.source, destination = forward.info.destination;
      const sender = before.get(origin), receiver = after.get(destination), prior = before.get(destination);
      const decimals = sender?.uiTokenAmount?.decimals;
      if (!source || !signers.has(source) || sender?.owner !== source || sender?.mint !== mint ||
          receiver?.mint !== mint || !receiver.owner || [source,relayOwner].includes(receiver.owner) ||
          !Number.isInteger(decimals) || decimals < 0 || decimals > 18 || receiver.uiTokenAmount?.decimals !== decimals ||
          [sender,receiver,prior].some(r => r?.programId && r.programId !== init.program) ||
          (prior && (prior.owner !== receiver.owner || prior.mint !== mint || prior.uiTokenAmount?.decimals !== decimals))) continue;
      const raw = quantity(credit.info);
      if (raw === null || raw <= 0n || quantity(forward.info) !== raw ||
          [credit,forward].some(op => op.type === 'transferChecked' &&
            (op.info.mint !== mint || op.info.tokenAmount?.decimals !== decimals))) continue;
      // Require a single credit into this final account and its exact base-unit balance change.
      const deposits = operations.filter(op => isTransfer(op.type) && op.info.destination === destination);
      const endRaw = rawAmount(receiver.uiTokenAmount.amount), priorRaw = prior ? rawAmount(prior.uiTokenAmount.amount) : 0n;
      if (deposits.length !== 1 || endRaw === null || priorRaw === null || endRaw - priorRaw !== raw) continue;
      const id = signature + ':relay:' + credit.index;
      const receipt = {id, signature, slot: tx.slot, index: tx.transactionIndex ?? null, time: new Date(tx.blockTime * 1000).toISOString(),
        mint, source, recipient: receiver.owner, destination, relayAccount: relay, relayOwner, amountRaw: raw.toString(), decimals,
        amount: Number(raw) / 10 ** decimals, priorDestinationBalance: Number(priorRaw) / 10 ** decimals};
      if (!results.has(id) || receipt.index !== null) results.set(id, receipt);
    }
  }
  return [...results.values()];
}
