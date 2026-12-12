'use client';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import s from './table-size.module.css';

export function TableSizeScope({tableId, className, summary, children}: {tableId: string; className?: string; summary?: string; children: ReactNode}) {
  const root = useRef<HTMLDivElement>(null);
  const market = tableId === 'market-tokens';
  const [narrow,setNarrow] = useState(false);
  const [fit, setFit] = useState(false);
  const [overflow, setOverflow] = useState(false);

  useEffect(() => {
    const scope = root.current;
    if (!scope) return;
    const table = scope.querySelector('table');
    const viewport = table?.parentElement;
    if (!table || !viewport) return;
    function measure() {
      if (!table || !viewport || !viewport.clientWidth) return;
      table.style.removeProperty('zoom');
      const naturalWidth = Math.max(table.offsetWidth, table.scrollWidth);
      const scale = Math.min(1, viewport.clientWidth / Math.max(1,naturalWidth));
      const keepReadable = market && viewport.clientWidth < 700;
      setNarrow(keepReadable);
      setOverflow(scale < 0.997);
      if (fit && scale < 1) table.style.zoom = String(keepReadable ? Math.max(.9,scale) : scale);
    }
    let width = 0;
    const observer = new ResizeObserver(() => {
      if (width !== viewport.clientWidth) {
        width = viewport.clientWidth;
        measure();
      }
    });
    observer.observe(viewport);
    const rows = new MutationObserver(measure);
    rows.observe(table,{childList:true,characterData:true,subtree:true});
    measure();
    return () => {observer.disconnect(); rows.disconnect(); table.style.removeProperty('zoom');};
  },[fit,children,market]);

  return <div ref={root} className={[s.scope,className].filter(Boolean).join(' ')} data-table-id={tableId}>
    {(summary || overflow) && <div className={summary ? s.tools : s.fit}>
      {summary && <span>{summary}</span>}
      {overflow && <button type="button" aria-pressed={fit} onClick={()=>setFit(value=>!value)}>{fit?'Actual size':narrow?'Compact columns':'Fit all columns'}</button>}
    </div>}
    {children}
  </div>;
}
