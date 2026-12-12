'use client';
import {useState} from 'react';
import type {HomeRow} from '@/lib/proof/home-boards';
import {tokenXLinks} from '@/lib/proof/token-overview.mjs';
import type {TokenPostSummary} from '@/lib/proof/x-search';
import s from './home-rankings.module.css';

const age = (stamp: string) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(stamp)) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return minutes + 'm ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h ago';
  return Math.floor(minutes / 1440) + 'd ago';
};

export default function BuyerXMentions({row, configured}:{row:HomeRow; configured:boolean}) {
  const [checked, setChecked] = useState<TokenPostSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const links = tokenXLinks(row.address, row.symbol);
  if (!links) return <td>—</td>;
  const search = <a href={links.mint} target="_blank" rel="noreferrer" aria-label={'Search mint on X for '+(row.symbol || row.address)}>Search mint ↗</a>;
  if (!configured) return <td className={s.socialCell}>{search}</td>;
  const summary = (checked?.checkedAt ?? '') > (row.social?.checkedAt ?? '') ? checked : row.social;
  async function check() {
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/home-rankings?board=buying&socialMint='+encodeURIComponent(row.address),
        {cache:'no-store', signal:AbortSignal.timeout(48_000)});
      if (!response.ok) {
        const body = await response.json() as {error?:string};
        throw Error(body.error || 'X search unavailable.');
      }
      setChecked(await response.json() as TokenPostSummary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'X search unavailable.');
    } finally { setBusy(false); }
  }
  return <td className={s.socialCell}>
    {summary && <div aria-live="polite" title={summary.checkedAt ? 'X search checked '+new Date(summary.checkedAt).toUTCString() : undefined}>
      <strong>{summary.exactCount === null ? 'Exact count unknown' :
        summary.exactCount + (summary.exactCoverage === 'complete' ? '' : '+') + ' exact'}</strong>
      {summary.latestExactAt && summary.latestExactUrl && <> · <a href={summary.latestExactUrl} target="_blank" rel="noreferrer" title={new Date(summary.latestExactAt).toUTCString()}>{age(summary.latestExactAt)}</a></>}
      {summary.tickerOnlyCount !== null && summary.tickerOnlyCount > 0 &&
        <small>{summary.tickerOnlyCount}{summary.tickerCoverage === 'complete' ? '' : '+'} ticker only · unverified</small>}
      {summary.stale && <small>Last saved search</small>}
      {summary.exactCoverage !== 'complete' && <small>Incomplete mint search</small>}
      {summary.checkedAt && <small>Checked <time dateTime={summary.checkedAt}>{new Date(summary.checkedAt).toISOString().slice(11,16)} UTC</time></small>}
    </div>}
    {error && <small role="status">{error}</small>}
    <button type="button" onClick={check} disabled={busy}>{busy?'Checking…':summary?'Recheck':'Check X'}</button> · {search}
  </td>;
}
