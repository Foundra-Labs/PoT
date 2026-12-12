'use client';
import {useEffect,useState} from 'react';
import {setupNetworks,type SetupNetwork} from '@/lib/proof/newly-bonded';
import styles from './newly-bonded.module.css';

async function call(body?:any){
  const res=await fetch('/api/setup-alerts',body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
  const data=await res.json() as any;
  if(!res.ok)throw Object.assign(Error(data.error||'Could not load alerts.'),{status:res.status});
  return data;
}
export default function SetupAlerts(){
  const [state,setState]=useState<any>(),[guest,setGuest]=useState(false),[error,setError]=useState('');
  const [enabled,enable]=useState(false),[push,setPush]=useState(false),[score,setScore]=useState('95');
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  useEffect(()=>{
    let live=true;
    call().then(s=>{if(live){setState(s);enable(s.enabled);setScore(String(s.threshold));setPush(s.push);}})
      .catch(e=>{if(live){setGuest(e.status===401);setError(e.message);}});
    return ()=>{live=false;};
  },[]);
  useEffect(()=>{
    if(!state?.enabled)return;
    let closed=false,running=false;
    async function check(){
      if(document.hidden||running)return;
      running=true;
      try{const s=await call({action:'check'});if(!closed){setState(s);setError('');}}
      catch(e:any){if(!closed)setError(e.message);}
      finally{running=false;}
    }
    void check();const timer=setInterval(check,65000);document.addEventListener('visibilitychange',check);
    return ()=>{closed=true;clearInterval(timer);document.removeEventListener('visibilitychange',check);};
  },[state?.enabled,state?.threshold,state?.chains?.join(',')]);
  async function save(){
    setBusy(true);setError('');
    try{const s=await call({action:'save',enabled,push,threshold:Number(score),chains:['solana']});setState(s);setNotice(enabled?'Alert settings saved.':'Alerts turned off.');}
    catch(e:any){setError(e.message);}finally{setBusy(false);}
  }
  return <section className="workspace-panel workspace-block"><h2>Setup alerts</h2>
    {state&&<><label><input type="checkbox" checked={enabled} onChange={e=>enable(e.target.checked)}/> Alert me when a setup qualifies</label>
    <label>Minimum setup score (1–100) <input type="number" min="1" max="100" value={score} onChange={e=>setScore(e.target.value)}/></label>
<p>New alerts cover Solana only.</p>
    <label><input type="checkbox" disabled={!enabled} checked={push} onChange={e=>setPush(e.target.checked)}/> Send phone notifications through ntfy</label>
    <p>Checks run about once a minute while this tab is visible, and during server alert checks. Each token alerts once per chain per 24 hours.</p>
    <button className="outline-button" disabled={!Number.isInteger(Number(score))||Number(score)<1||Number(score)>100} onClick={()=>void save()}>Save alerts</button>
    {state.push&&state.topic&&<p>In the ntfy mobile app, subscribe to this topic on ntfy.sh and allow notifications. Keep the topic private. <code style={{overflowWrap:'anywhere'}}>{state.topic}</code> <a href="https://ntfy.sh/" target="_blank" rel="noreferrer">Get ntfy ↗</a></p>}
    {state.pushDelayed&&<p>Phone delivery is delayed. Recent matches are listed below.</p>}
    {state.lastChecked>0&&<small>Last checked {new Date(state.lastChecked).toLocaleString()}{state.unavailable?.length?' · Feed unavailable: '+state.unavailable.map((c:SetupNetwork)=>setupNetworks[c]).join(', '):''}</small>}
    <h3>Recent alerts</h3>{!state.history?.length?<p>No qualifying setups recorded yet.</p>:state.history.map((r:any)=><div key={r.id+':'+r.at} className={styles.cardHeader}><a href={'https://www.geckoterminal.com/'+r.chain+'/pools/'+encodeURIComponent(r.pool)} target="_blank" rel="noreferrer">{r.name} ↗</a><span>{setupNetworks[r.chain as SetupNetwork]} · {r.score}/100 · {new Date(r.at).toLocaleString()}</span></div>)}</>}
    {guest&&<a className="outline-button" href="/?view=account">Sign in with wallet</a>}
    <p role="status">{error||notice||(!state?'Loading alert settings…':'')}</p>
  </section>;
}
