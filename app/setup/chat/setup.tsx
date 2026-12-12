'use client';

import { useEffect, useState } from 'react';
const api = '/api/chat-research';

export default function ChatSetup({link}:{link:string}) {
  const [data,setData] = useState<{status:string;expiresAt?:string}>({status:'loading'});
  const [busy,setBusy] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    fetch(api+'?'+new URLSearchParams({link}),{signal:controller.signal})
      .then(async r=>setData(await r.json()))
      .catch(()=>{if (!controller.signal.aborted) setData({status:'unavailable'});});
    return ()=>controller.abort();
  },[link]);

  async function update(action:'approve'|'revoke') {
    setBusy(true);
    try {
      const response = await fetch(api,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({link,action})});
      setData(await response.json());
    } catch { setData({status:'unavailable'}); }
    finally { setBusy(false); }
  }

  const signIn = '/?view=account&connect=1&next='+encodeURIComponent('/setup/chat?link='+link);
  return <main className="setup-shell">
    <div className="setup-heading"><h1>Chat investigations</h1></div>
    <section className="setup-card">
      <p>Approve only a link you just requested in your own ChatGPT conversation. Approval lets that ChatGPT account run read-only mint investigations under your Pro or dev-wallet access for up to 24 hours.</p>
      {data.status==='loading' && <p role="status">Checking authorization…</p>}
      {data.status==='sign_in' && <a className="outline-button" href={signIn}>Sign in with your wallet</a>}
      {data.status==='ready' && <button className="primary-button" disabled={busy} onClick={()=>void update('approve')}>Authorize chat investigations</button>}
      {data.status==='connected' && <><p role="status">Connected until {new Date(data.expiresAt!).toLocaleString()}. Return to chat and ask for the investigation again.</p>
        <button className="outline-button" disabled={busy} onClick={()=>void update('revoke')}>Revoke chat access</button></>}
      {data.status==='expired' && <p>Request a fresh authorization link in chat.</p>}
      {data.status==='revoked' && <p role="status">Chat access revoked.</p>}
      {data.status==='pass_required' && <p>An active Pro pass or the configured dev wallet is required.</p>}
      {data.status==='different_wallet' && <p>Sign in with the wallet that approved this connection.</p>}
      {data.status==='unavailable' && <p role="alert">Authorization is temporarily unavailable. Reload to retry.</p>}
    </section>
  </main>;
}
