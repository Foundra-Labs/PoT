import { plainReading } from '../lib/proof/scanner-summary.mjs';
import { safetyCells } from '../lib/proof/token-page.mjs';

const now = Date.parse('2026-12-03T00:00:00Z');
const facts = [{ title: 'No mint or freeze authority is set', alert: false, href: 'https://solscan.io/account/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' }];
const times = ['USDC', 'JUP', 'BONK', 'WIF'].map(symbol => {
  const start = performance.now();
  plainReading([...facts, { title: symbol + ' launch-slot buyers', alert: true, launchWindow: true, href: facts[0].href }], { launchedAt: '2020-01-01T00:00:00.000Z', now });
  safetyCells({ facts, checked: true, recent: false });
  return performance.now() - start;
});
times.sort((a, b) => a - b);
const median = (times[1] + times[2]) / 2;
console.log('median_ms ' + median.toFixed(3));
