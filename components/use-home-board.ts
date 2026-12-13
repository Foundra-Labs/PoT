'use client';
import {useEffect,useState} from 'react';
import {marketBoard,type WireRange,type MoverSide} from '@/lib/proof/wire-market';
import {freshThrough, publicBoards, type FeedId} from '@/lib/proof/home-board-cache';
import type {HomeBoard} from '@/lib/proof/home-boards';


export type BoardState={data:HomeBoard|null;phase:'loading'|'ready'|'failed';stale:boolean;fetchedAt:number|null;retry:()=>void};
export function useHomeBoard(id:FeedId,auto:boolean,revision:number,range?:WireRange,enabled=true,side:MoverSide='gainers'):BoardState{
  const [attempt,setAttempt]=useState(0);
  const key=id+(range?'&window='+range:'')+(side==='decliners'?'&side=decliners':'');
  const [value,setValue]=useState<{key:string;data:HomeBoard|null;phase:BoardState['phase'];fetchedAt:number|null}>({key,data:null,phase:'loading',fetchedAt:null});
  useEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    let pending=false;
    async function read(){
      if(pending||document.hidden)return false;
      pending=true;
      const prior=publicBoards.get(key)??null;
      setValue(current=>({key,data:prior,phase:'loading',fetchedAt:current.key===key?current.fetchedAt:null}));
      try{
        const response=await fetch('/api/home-rankings?board='+key,{cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(55000)])});
        let data:HomeBoard;
        if(response.ok)data=await response.json();
        else if(id==='movers'&&response.status===503){
          // This public board can use the same liquidity and activity rules on a smaller public profile sample.
          const {discoverDexProfiles}=await import('@/lib/proof/token-scanner');
          const get:typeof fetch=(input,init)=>fetch(input,{...init,credentials:'omit',referrerPolicy:'no-referrer',
            signal:AbortSignal.any([controller.signal,AbortSignal.timeout(6500)])});
          const feed=await discoverDexProfiles('solana',get,Date.now);
          data=marketBoard(feed,range??'h1','DEX Screener profiles',side,{
            fallback:true, providerError:'The market scanner was unavailable. Counts use a smaller public profile sample.',
          });
          data.partial=true;
        }else throw Error();
        if(!Array.isArray(data.rows)||!Number.isFinite(data.asOf)||data.asOf<=0)throw Error();
        if(!controller.signal.aborted){publicBoards.set(key,data);setValue({key,data,phase:'ready',fetchedAt:Date.now()});}
      } catch {if(!controller.signal.aborted)setValue(current=>({key,data:prior,phase:'failed',fetchedAt:current.key===key?current.fetchedAt:null}));}
      finally{pending=false;}
      return true;
    }
    let fetched = 0;
    async function load(force: boolean) {
      const minGap = id === 'movers' || id === 'buying' ? 60_000 : 120_000;
      if (!force && fetched && Date.now() - fetched < minGap) return;
      if (await read() && !controller.signal.aborted) fetched = Date.now();
    }
    void load(true);
    const visible = () => { if (document.visibilityState === 'visible') void load(false); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    return () => { controller.abort(); document.removeEventListener('visibilitychange', visible); window.removeEventListener('focus', visible); };
  },[key,id,range,auto,revision,attempt,enabled,side]);
  const data=value.key===key?value.data:null;
  const expiry=data?freshThrough(id,data.asOf):Infinity;
  const [,tick]=useState(0);
  useEffect(()=>{
    if(!enabled||!Number.isFinite(expiry))return;
    const delay=expiry-Date.now();
    const timer=delay>0?window.setTimeout(()=>tick(n=>n+1),delay+1):undefined;
    const resume=()=>{if(!document.hidden)tick(n=>n+1);};
    document.addEventListener('visibilitychange',resume);
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',resume);};
  },[expiry,enabled]);
  return {data,phase:value.key===key?value.phase:'loading',stale:Boolean(data&&Date.now()>=expiry),fetchedAt:value.key===key?value.fetchedAt:null,retry:()=>setAttempt(n=>n+1)};
}
