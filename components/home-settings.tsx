'use client';
import { useEffect, useRef, useState } from 'react';
import { Monitor, SlidersHorizontal, X } from 'lucide-react';

export function useHomePreferences() {
  const [desktop,setDesktop] = useState(false);
  const [auto,setAuto] = useState(true);
  const [ready,setReady] = useState(false);
  useEffect(() => {
    function read() {
      try {
        setDesktop(localStorage.getItem('pot-desktop-view')==='on');
        setAuto(localStorage.getItem('pot-home-refresh')!=='off');
      } catch { /* Defaults also work without persistent storage. */ }
      setReady(true);
    }
    read();
    window.addEventListener('storage',read);
    return () => window.removeEventListener('storage',read);
  },[]);
  useEffect(() => {
    if (!ready) return;
    document.documentElement.dataset.layout=desktop?'desktop':'responsive';
    let viewport=document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!viewport) {
      viewport=document.createElement('meta'); viewport.name='viewport'; document.head.appendChild(viewport);
    }
    viewport.content=desktop?'width=1200':'width=device-width, initial-scale=1';
  },[desktop,ready]);
  function changeDesktop(value:boolean) {
    setDesktop(value);
    try {localStorage.setItem('pot-desktop-view',value?'on':'off');} catch {}
  }
  function changeAuto(value:boolean) {
    setAuto(value);
    try {localStorage.setItem('pot-home-refresh',value?'on':'off');} catch {}
  }
  return {desktop,auto,changeDesktop,changeAuto};
}

export default function HomeSettings({settings}:{settings:ReturnType<typeof useHomePreferences>}) {
  const dialog=useRef<HTMLDialogElement>(null);
  return <>
    <button className="research-more" aria-label="Quick settings" aria-haspopup="dialog" onClick={()=>dialog.current?.showModal()}><SlidersHorizontal size={18}/></button>
    <dialog className="workspace-menu home-settings" ref={dialog} aria-labelledby="home-settings-title" onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close();}}>
      <div><header><h2 id="home-settings-title">Quick settings</h2><button className="workspace-icon-button" aria-label="Close quick settings" onClick={()=>dialog.current?.close()}><X size={18}/></button></header>
      <label><Monitor size={18}/><span>View desktop site<small>Use the wide layout on this device.</small></span>
        <input type="checkbox" role="switch" checked={settings.desktop} onChange={e=>settings.changeDesktop(e.target.checked)}/></label>
      </div>
    </dialog>
  </>;
}
