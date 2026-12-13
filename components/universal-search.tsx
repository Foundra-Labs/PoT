'use client';
import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight, Search, ScanLine, Wallet, X} from 'lucide-react';
import {lookupLink} from '../lib/proof/lookup-input.mjs';
import {searchRoute} from '@/lib/proof/search-route.mjs';
import {lookupHref} from '@/lib/proof/lookup-links.mjs';
import {walletId} from '@/lib/proof/scanner-intel';
import CashtagResults from './cashtag-results';
import WalletNameMatches from './wallet-name-matches';

export default function UniversalSearch({go,route,focusMint}:{go:(href:string)=>void;route:string;focusMint?:string}){
  const [query,setQuery]=useState(''),[open,setOpen]=useState(false),[submitted,setSubmitted]=useState(false),[freeChecks,setFreeChecks]=useState('');
  const field=useRef<HTMLInputElement>(null),box=useRef<HTMLDivElement>(null);
  const value=query.trim(),link=lookupLink(value),address=Boolean(walletId(value)),cash=value.startsWith('$');
  const target=link?.value||value;
  const openPool=()=>{setOpen(false);setQuery('');go('/?view=terminal&pair='+encodeURIComponent(target));};
  useEffect(()=>{setOpen(false);setSubmitted(false);setQuery('');},[route]);
  useEffect(()=>{
    let stop=false;
    const load=()=>fetch('/api/promo-allowance',{cache:'no-store'}).then(r=>r.json() as Promise<{enabled?:boolean;text?:string}>).then(data=>{
      if(stop)return;
      setFreeChecks(data?.enabled&&typeof data.text==='string'?data.text:'');
    }).catch(()=>{if(!stop)setFreeChecks('');});
    load();
    window.addEventListener('pot-promo',load);
    return ()=>{stop=true;window.removeEventListener('pot-promo',load);};
  },[route]);
  useEffect(()=>{
    function keys(e:KeyboardEvent){
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();field.current?.focus();field.current?.select();setOpen(true);
      }
      if(e.key==='Escape'&&box.current?.contains(document.activeElement)){
        setOpen(false);field.current?.focus();
      }
    }
    function outside(e:PointerEvent){if(!box.current?.contains(e.target as Node))setOpen(false);}
    document.addEventListener('keydown',keys);document.addEventListener('pointerdown',outside);
    return ()=>{document.removeEventListener('keydown',keys);document.removeEventListener('pointerdown',outside);};
  },[]);
  function visit(kind:'token'|'wallet',id:string){const href=lookupHref({kind,address:id});if(href){setOpen(false);setQuery('');go(href);}}
  return <div className="global-finder" ref={box} onBlur={e=>{if(e.relatedTarget&&!e.currentTarget.contains(e.relatedTarget as Node))setOpen(false);}}>
    <form role="search" onSubmit={e=>{e.preventDefault();const route=searchRoute(value);if(!route.href){setOpen(true);setSubmitted(true);return;}setOpen(false);setQuery('');go(route.href);}}>
      <Search size={17} aria-hidden="true"/><input ref={field} aria-label="Paste a token, wallet or @handle" placeholder="Paste a token, wallet or @handle" autoComplete="off" autoCapitalize="none" spellCheck={false}
        maxLength={2048} value={query} onFocus={()=>setOpen(true)} onChange={e=>{setQuery(e.target.value);setOpen(true);setSubmitted(false);}}/>
      {query?<button type="button" aria-label="Clear search" onClick={()=>{setQuery('');setSubmitted(false);field.current?.focus();}}><X size={14}/></button>:<kbd>⌘ K</kbd>}
    </form>
    {freeChecks?<p className="free-checks">{freeChecks}</p>:null}
    {open&&value&&<div className="finder-menu">
      {link?.type==='unsupported'?<small>Use a Solana mainnet token, account or pool link, or paste its address.</small>:
        link?.type==='pool'?<button onClick={openPool}><ScanLine size={17}/>Investigate pool’s base token<ArrowUpRight size={15}/></button>:
        link?.type==='mint'?<button onClick={()=>visit('token',target)}><ScanLine size={17}/>Investigate token<ArrowUpRight size={15}/></button>:
        link?.type==='profile'?<WalletNameMatches query={target} onChoose={w=>visit('wallet',w.address)} onDismiss={()=>setOpen(false)}/>:
        address||link?.type==='account'?<><button onClick={()=>visit('token',target)}><ScanLine size={17}/>Investigate token<ArrowUpRight size={15}/></button><button onClick={()=>visit('wallet',target)}><Wallet size={17}/>Trace wallet<ArrowUpRight size={15}/></button></>:
        cash?<CashtagResults query={value} focusMint={focusMint}/>:<>{value.startsWith('@')?<WalletNameMatches query={value} onChoose={w=>visit('wallet',w.address)} onDismiss={()=>setOpen(false)}/>:
        <><button onClick={()=>setQuery('$'+value.replace(/^\$+/,''))}><Search size={16}/>Find ticker ${value}<ArrowUpRight size={15}/></button>
        <button onClick={()=>setQuery('@'+value)}><Wallet size={16}/>Find trader {value}<ArrowUpRight size={15}/></button></>}
        {submitted&&!value.startsWith('@')&&<small>Choose a search above or paste a full Solana address.</small>}</>}
    </div>}
  </div>;
}

