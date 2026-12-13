'use client';
import type { MouseEventHandler, ReactNode } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';
import type { HomeRow } from '@/lib/proof/home-boards';
import type { WireRange } from '@/lib/proof/wire-market';
import TokenBadge from './token-badge';
import s from './pool-activity-list.module.css';

export const marketWindows = {m5: '5m', h1: '1h', h24: '24h'} as const;
const compact = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1});
const price = new Intl.NumberFormat('en-US', {style: 'currency', currency: 'USD', maximumSignificantDigits: 5});
const percent = new Intl.NumberFormat('en-US', {maximumFractionDigits: 2, signDisplay: 'exceptZero'});
const count = new Intl.NumberFormat('en-US');
const fineChange = new Intl.NumberFormat('en-US', {maximumSignificantDigits: 2, signDisplay:'exceptZero'});
const seconds = {m5:300, h1:3600, h24:86400};
function shareLabel(share: number) {
  if (share>0 && share<1) return '<1% buys';
  if (share<100 && share>99) return '>99% buys';
  return Math.round(share)+'% buys';
}
const asMoney = (n?: number) => n == null ? null : compact.format(n);
const asCount = (n?: number) => n == null ? null : count.format(n);
const changes = {m5: 'change5m', h1: 'change1h', h24: 'change24h'} as const;

export function MarketWindowSwitch({value, onChange}: {value: WireRange; onChange: (range: WireRange) => void}) {
  return <div className={s.switcher} role="group" aria-label="Market activity timeframe">
    {(Object.keys(marketWindows) as WireRange[]).map(key =>
      <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>{marketWindows[key]}</button>)}
  </div>;
}

export function PoolActivityList({items, range, follow, actions, basis='marketCap'}: {
  items: {row: HomeRow; rank: number}[]; range: WireRange;
  basis?: 'marketCap'|'fdv'; follow?: MouseEventHandler<HTMLAnchorElement>; actions?: (row: HomeRow, index: number) => ReactNode;
}) {
  const window = marketWindows[range];
  const seen = new Set<string>();
  const listed = items.filter(({row}) => {
    const mint = row.address || row.mint || row.href;
    if (!mint || seen.has(mint)) return false;
    seen.add(mint);
    return true;
  });
  const symbolCount = new Map<string, number>();
  for (const {row} of listed) {
    const symbol = row.symbol || '';
    if (symbol) symbolCount.set(symbol, (symbolCount.get(symbol) || 0) + 1);
  }
  const labelFor = (row: HomeRow) => {
    const symbol = row.symbol || '';
    const mint = row.address || row.mint || '';
    if (symbol && (symbolCount.get(symbol) || 0) > 1 && mint.length > 8) return symbol + ' ' + mint.slice(0, 4) + '…' + mint.slice(-4);
    return symbol;
  };
  return <div className={s.sheet}>
    <div className={s.head} aria-hidden="true"><span>Token / price</span><span>Price change</span><span>Volume · {window}</span><span>Liquidity / {basis==='fdv'?'FDV':'cap'}</span>
      <span>Buys / sells · {window}</span><span>Buyers / sellers · {window}</span></div>
    <ol className={s.rows} aria-label={window+' pool activity'}>{listed.map(({row},index) => {
      const rank = index + 1;
      const title = row.name || row.symbol || row.address;
      const age = row.ageSeconds;
      const ageText = age==null ? '' : age<3600 ? Math.floor(age/60)+'m' : age<86400 ? Math.floor(age/3600)+'h' : Math.floor(age/86400)+'d';
      return <li role="listitem" key={row.href} className={s.row}>
        <div className={s.identity}><span className={s.rank}>{rank}</span><div>
          <div className={s.tokenLine}><a className={s.token} href={row.href} onClick={follow} title={'Open exact pool for '+title}>
            <TokenBadge mint={row.address} info={{name:row.name,symbol:labelFor(row)||row.symbol,iconUrl:row.icon}} size={25} showName/></a>
            {row.sourceUrl && <a className={s.chart} href={row.sourceUrl} target="_blank" rel="noreferrer" aria-label={'Open pool chart for '+title} title="Open pool chart"><ChartNoAxesCombined size={14}/></a>}</div>
          <small className={s.price}>{row.priceUsd == null ? 'Price unavailable' : price.format(row.priceUsd)}{ageText && ' · '+ageText+' pool'}</small></div>
        </div>
        <div className={s.returns}>{(Object.keys(marketWindows) as WireRange[]).map(key => {
          const change = row[changes[key]];
          const partial = age!=null && age<seconds[key];
          return <div key={key} data-selected={key===range} title={partial?'Pool is younger than this window':undefined}><small>{marketWindows[key]}{partial?' young':''}</small>
            <b data-tone={change == null || change===0 ? '' : change>0?'up':'down'}>{change==null?null:(Math.abs(change)<0.01?fineChange:percent).format(change)+'%'}</b></div>;
        })}</div>
        <div className={s.metric}><span className={s.mobileLabel}>{window} volume</span><b>{asMoney(row.volume)}</b>{row.turnover!=null && <small title="Volume in this window divided by current pool liquidity">{row.turnover.toLocaleString('en-US',row.turnover>0 && row.turnover<0.01 ? {maximumSignificantDigits:2} : {maximumFractionDigits:2})+'× liq.'}</small>}</div>
        <div className={s.metric}><span className={s.mobileLabel}>Liquidity</span><b>{asMoney(row.liquidity)}</b>{asMoney(row[basis]) && <small>{basis==='fdv'?'FDV':'Cap'} {asMoney(row[basis])}</small>}</div>
        {asCount(row.buys)!=null && asCount(row.sells)!=null && <div className={s.metric}><span className={s.mobileLabel}>Buys / sells · {window}</span><b aria-label={asCount(row.buys)+' buys, '+asCount(row.sells)+' sells'}>{asCount(row.buys)} <i>/</i> {asCount(row.sells)}</b>
          {row.buyShare!=null ? <small><span className={s.bar} aria-hidden="true"><span style={{width:row.buyShare+'%'}}/></span>{shareLabel(row.buyShare)}</small>
            : <small>{row.buys===0 && row.sells===0 ? 'No trades' : 'Share unavailable'}</small>}</div>}
        {asCount(row.buyers)!=null && asCount(row.sellers)!=null && <div className={s.metric}><span className={s.mobileLabel}>Buyers / sellers · {window}</span><b>{asCount(row.buyers)} <i>/</i> {asCount(row.sellers)}</b>
          </div>}
        {actions && <div className={s.actions}>{actions(row,index)}</div>}
      </li>;
    })}</ol>
  </div>;
}
