type Anchor = { status?: string; hash?: string; previousHash?: string; reason?: string; duplicate?: boolean } | null;
type Narrative = { status?: string; reason?: string; error?: string; summary?: string } | null;

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function InvestigationReportPanel({
  markdown, html, contentHash, anchor, narrative, notice, filename, onCopy, onNarrative, narrativeBusy,
}: {
  markdown: string; html: string; contentHash: string; anchor: Anchor; narrative: Narrative; notice?: string;
  filename: string; onCopy: () => void; onNarrative: () => void; narrativeBusy?: boolean;
}) {
  const anchored = anchor?.status === 'anchored' && anchor.hash && anchor.previousHash;
  const narrativeNote = narrative?.status === 'available'
    ? 'Grok summary included. It cites only items in this report.'
    : narrative?.status === 'absent'
      ? 'No model summary. The report stands without one.'
      : narrative?.status === 'discarded'
        ? 'Grok summary discarded. ' + (narrative.reason || '')
        : narrative?.status === 'unavailable'
          ? 'Grok summary unavailable. ' + (narrative.error || '')
          : narrative?.status === 'skipped' || narrative?.status === 'unconfigured'
            ? narrative.reason || 'Grok is not connected. The report stands without a model summary.'
            : 'No model summary. The report stands without one.';
  return <section className="term-panel" aria-label="Investigation report">
    <span className="term-kicker">INVESTIGATION REPORT</span>
    <h3>Report ready to copy</h3>
    <p>Copy Markdown for a shareable text report, or download the self-contained page. The case JSON export is unchanged.</p>
    {notice && <p role="status">{notice}</p>}
    <p>Content hash <code>{contentHash}</code></p>
    <p>{anchored
      ? <>Evidence log entry <code>{anchor.hash}</code>. Previous hash <code>{anchor.previousHash}</code>.{anchor.duplicate ? ' This hash was already on the log.' : ''}</>
      : anchor?.status === 'limit'
        ? anchor.reason
        : 'This copy was not appended to the evidence log. The content hash still identifies the report body.'}</p>
    <p>{narrativeNote}</p>
    <div className="signal-search-actions">
      <button type="button" className="outline-button" onClick={onCopy}>Copy Markdown</button>
      <button type="button" className="outline-button" onClick={() => download(filename + '.md', markdown, 'text/markdown')}>Download Markdown</button>
      <button type="button" className="primary-button" onClick={() => download(filename + '.html', html, 'text/html')}>Download page</button>
      <button type="button" className="outline-button" disabled={narrativeBusy} onClick={onNarrative}>Add Grok summary</button>
    </div>
    <pre className="term-report-preview">{markdown}</pre>
  </section>;
}
