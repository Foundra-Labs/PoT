'use client';

import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bookmark, Trash2, Wallet } from 'lucide-react';
import TokenIcon from './token-icon';
import { lookupHref } from '@/lib/proof/lookup-links.mjs';
import { readLaunchReports, readTerminalCases, LAUNCH_REPORTS_KEY, caseShelf, caseCollection } from '@/lib/proof/saved-research';

const date = (value: string) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const short = (value: string) => value.slice(0, 6) + '…' + value.slice(-5);

export default function SavedResearch({address,full}:{address:string;full:boolean}) {
  const shelf=caseShelf(address,full);
  const [revision,refresh]=useState(0);
  const [error,setError]=useState('');
  useEffect(()=>{
    const storage=(event:StorageEvent)=>{
      if(event.key===null || shelf.keys.includes(event.key) || (full&&event.key===LAUNCH_REPORTS_KEY))refresh(n=>n+1);
    };
    window.addEventListener('storage',storage);
    return ()=>window.removeEventListener('storage',storage);
  },[address,full]);
  const readRows=()=>shelf.keys.flatMap(key=>readTerminalCases(key).map(row=>({row,key})));
  const cases=useMemo(readRows,[address,full,revision]);
  const launches=useMemo(()=>full?readLaunchReports():[],[full,revision]);
  const rows = [
    ...cases.map(({row,key}) => ({
      storageKey:key,
      id: 'case:' + row.id, address: row.address, title: row.title, time: row.generatedAt,
      kind: row.kind === 'token' ? 'Token case' : 'Wallet case', collection:caseCollection(key),
      href: lookupHref(row) + '&saved=1&shelf='+caseCollection(key)+'&snapshot=' + encodeURIComponent(row.id), icon: row.kind === 'token' ? row.metadata?.[row.address]?.iconUrl : undefined,
    })),
    ...launches.map(row => ({
      storageKey:LAUNCH_REPORTS_KEY,
      id: 'launch:' + row.address, address: row.address, title: row.name, time: row.generatedAt,
      kind: 'Launch receipt', collection:'legacy', href: '/?view=launch&snapshot=' + row.address, icon: row.iconUrl,
    })),
  ].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  function remove(id:string,key:string) {
    setError('');
    try {
      const launch = id.startsWith('launch:');

      // Read at the point of removal so a case saved in another tab is preserved.
      // Invalid stored data must not be mistaken for an empty list and overwritten.
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (!Array.isArray(stored)) throw new Error('Unreadable saved cases');
      const next = stored.filter(row => !row || typeof row !== 'object' || (launch ? 'launch:' + row.address : 'case:' + row.id) !== id);
      localStorage.setItem(key, JSON.stringify(next));
      refresh(n=>n+1);
    } catch { setError('Saved cases could not be updated. Existing stored data has not been overwritten.'); }
  }

  return <section className='workspace-stack' aria-labelledby='saved-title'>
    <header className='workspace-heading'><div><h1 id='saved-title'>Saved cases</h1><p>{address?'Cases saved in this browser. Guest cases are labeled.':'Guest cases saved in this browser.'} Open a case and use Export JSON to download its evidence.</p></div></header>
    {error && <p className='workspace-error' role='alert'>{error}</p>}
    {rows.length ? <div className='workspace-panel saved-list'>
      {rows.map(row => <article key={row.storageKey+row.id}>
        <a className='saved-case-link' href={row.href}>
          {row.kind === 'Wallet case' ? <span className='saved-icon'><Wallet size={18}/></span> :
            <TokenIcon url={row.icon} mint={row.address} label={row.title} size={34}/>}
          <span><strong>{row.title}</strong><small>{row.kind}{row.collection==='guest'?' · Guest':''} · {short(row.address)}</small></span>
          <time dateTime={row.time}>{date(row.time)}</time><ArrowRight size={15}/>
        </a>
        <button type='button' className='workspace-icon-button' aria-label={'Remove ' + row.title + ' from saved cases'} onClick={() => remove(row.id,row.storageKey)}><Trash2 size={17}/></button>
      </article>)}
    </div> : <div className='workspace-panel workspace-empty'>
      <Bookmark size={24}/><h2>No saved cases yet</h2>
      <p>Open a wallet or token investigation and choose Save to keep a snapshot here.</p>
      <a className='outline-button' href='/?view=terminal'>Investigate <ArrowRight size={15}/></a>
    </div>}
  </section>;
}
