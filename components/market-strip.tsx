import { updatedAgo } from '@/lib/proof/refresh-age.mjs';
import { sparklineModel } from '@/lib/proof/sparkline.mjs';

type Spark={closes?:number[];source?:string;window?:string}|null;
type Market={status?:'ready'|'missing'|'unavailable';pool?:string;price:number|null;marketCap:number|null;liquidity:number|null;volume:number|null;change:number|null;at:number;sparkline?:Spark};
const compact=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
const price=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumSignificantDigits:4});
const statLabel:Record<string,string>={
  'Market cap':'Market cap','Price':'Price','Liquidity':'Pool reserve','24h volume':'Top pool 24h volume','24h':'Top pool 24h',
};
export default function MarketStrip({market}:{market?:Market|null}){
  if(market?.status==='missing')return <small className="market-unavailable">No indexed pool for this mint.</small>;
  if(market?.status==='unavailable')return <small className="market-unavailable">Price source did not respond.</small>;
  if(!market?.pool)return null;
  const stats=([['Market cap',market.marketCap],['Price',market.price],['Liquidity',market.liquidity],['24h volume',market.volume],['24h',market.change]] as const)
    .flatMap(([label,value])=>value==null?[]:[[statLabel[label],label==='24h'?(value>0?'+':'')+value+'%':(label==='Price'?price:compact).format(value)]]);
  if(!stats.length)return <small className="market-unavailable">Market figures were not returned.</small>;
  const age = market.at ? updatedAgo(market.at > 1e12 ? market.at : market.at * 1000) : '';
  const spark = sparklineModel(market.sparkline?.closes);
  const up = spark && (market.sparkline?.closes?.at(-1) ?? 0) >= (market.sparkline?.closes?.[0] ?? 0);
  return <div className="market-strip">{spark && <figure className="market-spark">
    <svg viewBox={'0 0 '+spark.width+' '+spark.height} width={spark.width} height={spark.height} role="img" aria-label={(market.sparkline?.source || 'Price')+' '+(market.sparkline?.window || '24h')+' price'}>
      <polyline points={spark.points} fill="none" stroke={up ? '#8ee0b8' : '#f0a0a8'} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"/>
    </svg>
    <figcaption>{market.sparkline?.source || 'Price history'} · {market.sparkline?.window || '24h'}</figcaption>
  </figure>}<dl>{stats.map(([label,text])=>
    <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
    <a href={'https://dexscreener.com/solana/'+market.pool} target="_blank" rel="noreferrer">DEX Screener{age ? ' · ' + age : ''} ↗</a></div>;
}
