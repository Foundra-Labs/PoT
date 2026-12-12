'use client';
import { useEffect, useState } from 'react';
import { Download, FileText, Share2 } from 'lucide-react';
import { makeTrailReceipt, type ReceiptRoute } from '@/lib/proof/trail-receipt';

type Props = { caseId: string; generatedAt: string; token: string; route: ReceiptRoute; signature: string; note: string };
type Prepared = { url: string; filename: string; share?: ShareData };

function shareData(html: string, blob: Blob, filename: string): ShareData | undefined {
  if (typeof navigator.share !== 'function') return;
  const title = 'Proof of Touch transfer receipt';
  try {
    const files = [new File([blob], filename, { type: blob.type })];
    if (navigator.canShare?.({ files })) return { title, files };
  } catch {}
  // Some mobile share sheets exclude HTML attachments. Keep every evidence URL in the text copy.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const main = doc.querySelector('main');
  if (!main) return;
  for (const link of main.querySelectorAll('a[href]')) link.replaceWith(link.getAttribute('href')!);
  for (const br of main.querySelectorAll('br')) br.replaceWith('\n');
  for (const block of main.querySelectorAll('h1,h2,h3,p,dt,dd,section,li,footer')) block.append('\n');
  return { title, text: main.textContent?.replace(/\n{3,}/g, '\n\n').trim() };
}

export default function TrailReceipt({ caseId, generatedAt, token, route, signature, note }: Props) {
  const [open, setOpen] = useState(false);
  const [includeNote, setIncludeNote] = useState(false);
  const [prepared, setPrepared] = useState<Prepared>();
  const [error, setError] = useState('');
  const analystNote = includeNote ? note : undefined;
  useEffect(() => {
    if (!open) return;
    let current = true, objectUrl = '';
    setPrepared(undefined); setError('');
    makeTrailReceipt({ caseId, generatedAt, token, route, signature, analystNote }).then(result => {
      if (!current) return;
      const blob = new Blob([result.html], { type: 'text/html' });
      objectUrl = URL.createObjectURL(blob);
      const next: Prepared = { url: objectUrl, filename: result.filename };
      try { next.share = shareData(result.html, blob, result.filename); } catch {}
      setPrepared(next);
    }).catch(() => { if (current) setError('The receipt could not be prepared. Close this panel and try again.'); });
    return () => { current = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [open, caseId, generatedAt, token, route, signature, analystNote]);

  async function share() {
    if (!prepared?.share) return;
    try { await navigator.share(prepared.share); }
    catch (e) { if (!(e instanceof Error && e.name === 'AbortError')) setError('Sharing is unavailable. Download the receipt to send it.'); }
  }
  return <details className="exit-more" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><FileText size={15} aria-hidden="true"/> Share transfer receipt</summary>
    {open && <section aria-label="Share transfer receipt">
      <p className="term-muted">Send a read-only HTML file with this transfer, its matching activity and the source transactions. Anyone with the file can read it.</p>
      {note.trim() && <label><input type="checkbox" checked={includeNote} onChange={e => { setPrepared(undefined); setIncludeNote(e.target.checked); }}/> Include my analyst note</label>}
      <div className="term-start">
        {prepared && <>
          <a className="outline-button" href={prepared.url} target="_blank" rel="noopener noreferrer">Open receipt</a>
          <a className="outline-button" href={prepared.url} download={prepared.filename}><Download size={15}/>Download receipt</a>
          {prepared.share && <button className="outline-button" type="button" onClick={() => void share()}><Share2 size={15}/>{prepared.share.files ? 'Share file' : 'Share as text'}</button>}
        </>}
        {!prepared && !error && <span role="status">Preparing receipt…</span>}
      </div>
      {error && <p role="alert" className="term-muted">{error}</p>}
    </section>}
  </details>;
}
