import source from './receipts.json' with { type: 'json' };
import { readActivity, positionsFor, findingsFor } from '../../../lib/proof/terminal.mjs';
import { directTokenTransfers, exitRoutesFor, recipientSales, withTransferCheck } from '../../../lib/proof/exit-trails.mjs';

// Decode the three archived public mainnet records with the production classifier.
export function referenceCase() {
  const sender = source.transfer.tx.transaction.message.accountKeys.find(key => key.signer).pubkey;
  const [transfer] = directTokenTransfers(sender, [source.transfer]);
  const [group] = exitRoutesFor([transfer]);
  const activity = readActivity([source.transfer], { wallet: sender });
  const events = readActivity([source.sale, source.laterSale], { wallet: transfer.recipient, mint: transfer.mint }).events;
  const from = source.transfer.tx.blockTime, through = source.laterSale.tx.blockTime;
  const sales = recipientSales(transfer, events, through);
  const generatedAt = '2026-11-27T02:17:57.000Z';
  const coverageNote = 'This historical replay includes one selected transfer and two later sales. The first sale followed the transfer by two slots in the same recorded second. The second sale took the recipient’s observed token balance to zero. The SOL figure is the fee-adjusted wallet balance change. Other transactions in the 24-hour window were outside this replay.';
  const route = withTransferCheck(group, transfer, {
    status: 'checked', sales, decoded: 2, returned: 2, capped: false, open: true,
    from, through, coverageNote, sampledThrough: through,
  });
  const report = {
    id: 'POT-474363439-20', kind: 'wallet', address: sender, generatedAt, historical: true,
    title: 'The recipient sold two slots later', identities: {},
    // Token-2022 metadata on the finalized mint account.
    metadata: { [transfer.mint]: { name: 'Nietzschean Turkey', symbol: 'DOLLY', iconUrl: 'https://static.datapi.jup.ag/token-icons/828fbc40bbd8ded4e939905652d22c7a49a1ed8682fd55d3bbb24ac487183324.webp' } },
    flow: null, events: activity.events, positions: positionsFor(activity.events, {}),
    cohorts: [], tips: [], launches: [], exitTransfers: [transfer],
    exitTrail: {
      at: generatedAt, from, manualChecks: 0,
      source: { available: true, decoded: 1, capped: false, description: 'Historical replay of three selected finalized transactions.' },
      routes: [route],
    },
    signatures: [transfer.signature, source.sale.signature, source.laterSale.signature],
    coverage: {
      commitment: 'finalized', complete: false, decoded: 3, balancesRead: 0, balancesRequested: 0,
      window: 'One source transaction and two recipient transactions, selected to verify the observed sales',
    },
    warnings: [coverageNote],
  };
  return { ...report, findings: findingsFor(report) };
}
