import { previousScreen, scoredEntry, type HistoricalRow, validationStart } from './bond-backtest';

type Row = [...HistoricalRow, number, number, number];
export function persistenceResult(rows: Row[], start: number, end: number) {
  const arms = { original: { hit: 0, miss: 0, unknown: 0 }, sustained: { hit: 0, miss: 0, unknown: 0 } };
  for (const row of rows) {
    const decision = row[12];
    if (decision < start || decision >= end) continue;
    const [entry] = scoredEntry(row.slice(0,10) as HistoricalRow);
    if (!entry || entry.score < previousScreen.score || entry.liquidity < previousScreen.liquidity) continue;
    const result = row[9];
    if (result !== 'hit' && result !== 'miss' && result !== 'unknown') throw new Error('Unknown outcome label');
    arms.original[result]++;
    if (row[6] > row[7] && row[10] > row[11] && row[10] + row[11] >= 10) arms.sustained[result]++;
  }
  return arms;
}
export const persistencePeriods = [
  { label: 'Earlier sample', start: Date.UTC(2026,5,23)/1000, end: validationStart },
  { label: 'Later sample', start: validationStart, end: Date.UTC(2026,6,13)/1000 },
  { label: 'Newer archive entries', start: Date.UTC(2026,6,13)/1000, end: Infinity },
];
export type PersistenceRow = Row;
