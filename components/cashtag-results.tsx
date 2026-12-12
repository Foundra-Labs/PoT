'use client';
import {useEffect,useState} from 'react';
import {ArrowUpRight,Check,Copy} from 'lucide-react';
import {dexCandidates,geckoCandidates,jupiterCandidates,rankCashtags,ticker} from '@/lib/proof/cashtag.mjs';
import {fetchPublicMarket} from '@/lib/proof/gecko-transport.mjs';
import {lookupHref} from '@/lib/proof/lookup-links.mjs';
import TokenBadge, {type TokenInfo} from './token-badge';

type Candidate = TokenInfo & {mint:string; liquidity?:number;volume?:number; origin?:boolean};
const noTokens: Candidate[] = [];
export default function CashtagResults({query,context=noTokens,scope='Seen in this wallet',focusToken,focusMint,focusSymbol,focusName}: {
  query:string;context?:Candidate[];scope?:string;focusToken?:(mint:string)=>void;focusMint?:string;focusSymbol?:string;focusName?:string;
}) {
  const term = ticker(query);
  const [result,setResult] = useState<{term:string;tokens:Candidate[];failed:boolean}>();
  const [copied,setCopied] = useState(''), [copyError,setCopyError] = useState(false), [attempt,retry] = useState(0);
  useEffect(()=>{
    if (!term) return;
    const ctl = new AbortController();
    async function read(url:string) {
      const response = await fetchPublicMarket(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(5500)])});
      if (!response.ok) throw Error();
      return response.json();
    }
    const timer=setTimeout(async()=>{
      const q=encodeURIComponent(term);
      let tokens:Candidate[] = [], responded=false;
      const [jupiter,dex] = await Promise.allSettled([
        read('https://api.jup.ag/tokens/v2/search?query='+q), read('https://api.dexscreener.com/latest/dex/search?q='+q),
      ]);
      if(jupiter.status==='fulfilled' && Array.isArray(jupiter.value)) {tokens.push(...jupiterCandidates(jupiter.value));responded=true;}
      if(dex.status==='fulfilled' && Array.isArray((dex.value as any)?.pairs)) {tokens.push(...dexCandidates(dex.value));responded=true;}
      if(!ctl.signal.aborted&&!tokens.some(t=>t.symbol?.replace(/^\$+/,'').toUpperCase()===term)) {
        try {const data:any=await read('https://api.geckoterminal.com/api/v2/search/pools?network=solana&include=base_token,quote_token&query='+q);
          if(!Array.isArray(data?.data))throw Error();tokens.push(...geckoCandidates(data));responded=true;}catch{}
      }
      if(!ctl.signal.aborted)setResult({term:term!,tokens,failed:!responded});
    },280);
    return ()=>{clearTimeout(timer);ctl.abort();};
  },[term,attempt]);
  if(!query.trim().startsWith('$'))return null;
  if(!term)return <p className="cash-message">Enter a token ticker after the $ sign.</p>;
  const ready=result?.term===term;
  const pinned=focusMint&&focusSymbol&&ticker('$'+focusSymbol.replace(/^\$+/,''))===term?[{mint:focusMint,symbol:focusSymbol,name:focusName||focusSymbol}]:[];
  const matches=rankCashtags(query,[...pinned,...context],ready?result.tokens:[],focusMint);
  const crowded=ready&&matches.length>1;
  return <section className="cash-results" aria-label="Matching Solana token addresses">
    <header><strong>{'$'+term}</strong><span>Solana mint matches</span></header>
    {crowded&&<p className="cash-message" role="status">Multiple mints use this ticker. Compare the addresses before opening a token.</p>}
    {matches.map((t,i)=><article key={t.mint}><div className="cash-match-top"><TokenBadge mint={t.mint} info={t} showName size={28}/>
      <span>{t.origin?'On this page':t.local?scope:t.native?'Wrapped SOL mint':t.verified?'Jupiter verified':i===0&&ready?'Top market match':'Market match'}{t.liquidity>0&&' · '+new Intl.NumberFormat('en',{notation:'compact',style:'currency',currency:'USD',maximumFractionDigits:1}).format(t.liquidity)+' pool liquidity'}</span></div>
      <div className="cash-address"><code>{t.mint}</code><button type="button" title="Copy mint address" aria-label={'Copy '+t.mint} onClick={async()=>{
        try{await navigator.clipboard.writeText(t.mint);setCopied(t.mint);setCopyError(false);}catch{setCopyError(true);}
      }}>{copied===t.mint?<Check size={15}/>:<Copy size={15}/>}</button></div>
      <div className="cash-links">{t.local&&focusToken&&<button type="button" onClick={()=>focusToken(t.mint)}>Show movements</button>}
        <a href={lookupHref({kind:'token',address:t.mint})!}>Open token <ArrowUpRight size={13}/></a></div></article>)}
    <div role="status" className="cash-message">{!ready?'Searching token markets…':result.failed?
      <>Market search unavailable. <button type="button" onClick={()=>{setResult(undefined);retry(a=>a+1);}}>Retry</button></>:
      !matches.length?'No exact ticker match in the returned Solana pools.':''}
      {copyError&&' Select the mint address above to copy it.'}</div>
  </section>;
}
