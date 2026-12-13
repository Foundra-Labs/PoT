'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';

type Provider = 'x' | 'grok';
type Connection = {configured:boolean; runtime:boolean; model?:string; checkedAt?:string|null};
type Status = {ready:boolean; x:Connection; grok:Connection};
const endpoint = '/api/settings/research';

async function status(response: Response) {
  const body = await response.json() as Status & {error?:string};
  if (!response.ok) throw Error(body.error || 'Research connections are unavailable.');
  return body;
}

export default function ResearchSetup() {
  const [data,setData] = useState<Status>();
  const [error,setError] = useState('');
  const [needsSignIn,setNeedsSignIn] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    fetch(endpoint,{signal:controller.signal,cache:'no-store'})
      .then(response=>{if(response.status===403)setNeedsSignIn(true); return status(response);})
      .then(setData)
      .catch(cause=>{if(!controller.signal.aborted)setError(cause.message);});
    return ()=>controller.abort();
  },[]);

  return <main className="setup-shell">
    <a className="setup-back" href="/admin">Admin panel</a>
    <div className="setup-heading"><KeyRound size={31}/><h1>Research connections</h1>
      <p>Connect X for exact-mint post search and Grok for a follow-up evidence check.</p></div>
    {error && <section className="setup-card"><p className="setup-error" role="alert">{error}</p>
      {needsSignIn && <a href="/?view=account&amp;connect=1&amp;next=%2Fsetup%2Fresearch">Sign in with the dev wallet</a>}</section>}
    {!data && !error && <p role="status">Checking owner access…</p>}
    {data && <>
      <ConnectionForm provider="x" info={data.x} ready={data.ready} onSaved={setData}/>
      <ConnectionForm provider="grok" info={data.grok} ready={data.ready} onSaved={setData}/>
      <p className="setup-field-note">Proof of Touch verifies each credential with its provider and encrypts it on the server.</p>
      <a href="/?view=rankings">Open the buyer leaderboard</a>
    </>}
  </main>;
}

function ConnectionForm({provider,info,ready,onSaved}:{provider:Provider;info:Connection;ready:boolean;onSaved:(data:Status)=>void}) {
  const x = provider==='x', label = x ? 'X API' : 'Grok API';
  const [key,setKey] = useState('');
  const [model,setModel] = useState(info.model ?? '');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(''); setBusy(true);
    try {
      const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider,key,model})});
      onSaved(await status(response));
      setKey('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The connection could not be saved.'); }
    finally { setBusy(false); }
  }

  return <section className="setup-card">
    <h2>{label}</h2>
    <p role="status">{info.configured ? 'Connected' + (info.model ? ' · '+info.model : '') : 'Awaiting connection'}
      {info.checkedAt ? ' · Verified '+new Date(info.checkedAt).toLocaleString() : ''}</p>
    {info.runtime ? <p>Managed in deployment settings.</p> : <form onSubmit={submit} method="post" action={endpoint}>
      <label htmlFor={provider+'-research-key'}>{x?'App-only Bearer Token':'API key'}</label>
      <input id={provider+'-research-key'} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false}
        value={key} onChange={e=>setKey(e.target.value)} maxLength={1024} disabled={busy||!ready} required/>
      <p className="setup-field-note">{x ? 'Open your app’s Keys and tokens page in the X Developer Console. Saving runs one bounded recent search, which can use X API credits.' :
        'Use the API Keys and Models pages in the Grok API console.'}</p>
      <p><a href={x?'https://console.x.com/':'https://console.x.ai/'} target="_blank" rel="noreferrer">{x?'Open X Developer Console':'Open Grok API console'}</a></p>
      {!x && <><label htmlFor="grok-research-model">Grok model ID</label>
        <input id="grok-research-model" value={model} onChange={e=>setModel(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false}
          maxLength={105} disabled={busy||!ready} required/></>}
      {!ready && <p role="alert">Private settings storage is unavailable.</p>}
      {error && <p className="setup-error" role="alert">{error}</p>}
      <button className="primary-button" disabled={busy||!ready||!key.trim()||(!x&&!model.trim())}>
        {busy?'Verifying…':info.configured?'Verify and replace':'Verify and connect'}
      </button>
    </form>}
  </section>;
}
