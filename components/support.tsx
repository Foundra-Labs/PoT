'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowUpRight, MessageSquare, RefreshCw, Send } from 'lucide-react';
import { SUPPORT_CATEGORIES, SUPPORT_STATUSES } from '@/lib/proof/support-policy.mjs';
import { loadSupportSnapshot, SupportRequestError, type SupportSummary as Summary, type SupportTicket as Ticket } from './support-client';
import styles from './community.module.css';
const date = (value: string) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

export default function Support() {
  const [tickets, setTickets] = useState<Summary[]>([]), [ticket, setTicket] = useState<Ticket>();
  const [ticketId, setTicketId] = useState<string>();
  const [signedIn, setSignedIn] = useState<boolean | null>(null), [admin, setAdmin] = useState(false), [inbox, setInbox] = useState(false);
  const [title, setTitle] = useState(''), [body, setBody] = useState(''), [category, setCategory] = useState(SUPPORT_CATEGORIES[0]), [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (new URLSearchParams(window.location.search).get('scope') === 'inbox') setInbox(true); }, []);
  useEffect(() => {
    let active = true; const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
    setLoading(true); setError('');
    void loadSupportSnapshot(inbox, ticketId, controller.signal).then(data => {
      if (!active || controller.signal.aborted) return;
      setSignedIn(true); setAdmin(data.admin); setTickets(data.tickets); setTicket(data.ticket);
    }).catch(error => {
      if (!active) return;
      if (error instanceof SupportRequestError && error.status === 401) {
        setSignedIn(false); setAdmin(false); setTickets([]); setTicket(undefined); return;
      }
      setError(controller.signal.aborted ? 'Support timed out. Refresh to try again.' : error instanceof Error ? error.message : 'Support is temporarily unavailable.');
    })
      .finally(() => { clearTimeout(timer); if (active) setLoading(false); });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [inbox, ticketId, attempt]);
  function open(id: string) {
    setTicketId(id); setTicket(undefined); setReply(''); setLoading(true); setError(''); setNotice(''); setAttempt(value => value + 1);
  }
  async function write(input: Record<string, unknown>) {
    const response = await fetch('/api/support', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), signal: AbortSignal.timeout(10000) });
    const data = await response.json() as { ticket: Ticket; admin: boolean; error?: string };
    if (!response.ok) throw new Error(data.error || 'Support update failed.');
    setTicket(data.ticket); setTicketId(data.ticket.id); setAdmin(data.admin);
    // A saved reply must not be reported as failed just because the following list refresh fails.
    setAttempt(value => value + 1);
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('');
    try { await write({ action: 'create', title, body, category }); setTitle(''); setBody(''); setNotice('Request sent. Replies will appear in this thread.'); }
    catch (error: any) { setError(error.message); } finally { setBusy(false); }
  }
  async function answer(event: FormEvent) {
    event.preventDefault(); if (!ticket) return; setBusy(true); setError('');
    try { await write({ action: 'reply', id: ticket.id, body: reply }); setReply(''); setNotice('Reply saved.'); }
    catch (error: any) { setError(error.message); } finally { setBusy(false); }
  }
  async function status(value: string) {
    if (!ticket) return; setBusy(true); setError('');
    try { await write({ action: 'status', id: ticket.id, status: value }); setNotice('Status updated.'); }
    catch (error: any) { setError(error.message); } finally { setBusy(false); }
  }
  return <section className='workspace-stack'>
    <header className='workspace-heading'><div><h1>Support</h1><p>Private requests, in-app replies, and progress you can follow.</p></div><button className='outline-button' onClick={() => setAttempt(value => value + 1)} disabled={loading || busy}><RefreshCw size={15} className={loading ? 'spin' : ''}/>Refresh</button></header>
    {error && <p className='workspace-error' role='alert'>{error}</p>}{notice && <p className={styles.notice} role='status'>{notice}</p>}
    {loading && <p role='status'>Loading support…</p>}
    {!loading && signedIn === false && <section className='workspace-panel workspace-empty'><MessageSquare size={25}/><h2>Sign in to get support</h2><p>Your verified wallet account keeps requests and replies private.</p><a className='primary-button' href='/?view=account'>Sign in with wallet<ArrowUpRight size={15}/></a></section>}
    {signedIn && !loading && <>
      {admin && <div className={styles.tabs} role='group' aria-label='Support view'><button disabled={busy} aria-pressed={!inbox} onClick={() => { setInbox(false); setTicketId(undefined); setTicket(undefined); }}>My requests</button><button disabled={busy} aria-pressed={inbox} onClick={() => { setInbox(true); setTicketId(undefined); setTicket(undefined); }}>Dev wallet inbox</button></div>}
      {ticket ? <section className='workspace-panel workspace-block'>
        <button className='workspace-text-link' disabled={busy} onClick={() => { setTicketId(undefined); setTicket(undefined); }}><ArrowLeft size={14}/>Back to requests</button>
        <div className='workspace-block-heading'><div><h2>{ticket.title}</h2><p>{ticket.category} · <span className={styles.pill}>{ticket.status}</span></p></div>{admin && <label className={styles.statusLabel}>Request status<select value={ticket.status} disabled={busy} onChange={event => void status(event.target.value)}>{SUPPORT_STATUSES.map(value => <option key={value} value={value}>{value}</option>)}</select></label>}</div>
        <div className={styles.thread}>{ticket.messages.map(message => <article key={message.id} data-support={message.role === 'support'}><header><strong>{message.role === 'support' ? 'Proof of Touch support' : message.name}</strong><time dateTime={message.at}>{date(message.at)}</time></header><p>{message.body}</p></article>)}</div>
        <form className={styles.form} onSubmit={event => void answer(event)}><label>Reply<textarea value={reply} onChange={event => setReply(event.target.value)} maxLength={4000} rows={4} required/></label><button className='primary-button' disabled={busy || !reply.trim()}><Send size={15}/>{busy ? 'Saving…' : 'Send reply'}</button></form>
      </section> : <div className={styles.supportGrid}>
        {!inbox && <section className='workspace-panel workspace-block'><h2>New request</h2><form className={styles.form} onSubmit={event => void submit(event)}>
          <label>Category<select value={category} onChange={event => setCategory(event.target.value)}>{SUPPORT_CATEGORIES.map(value => <option key={value}>{value}</option>)}</select></label>
          <label>Subject<input value={title} onChange={event => setTitle(event.target.value)} maxLength={120} required/></label>
          <label>Details<textarea value={body} onChange={event => setBody(event.target.value)} maxLength={4000} rows={6} placeholder='What happened, and what did you expect? Include a public wallet address or transaction link if relevant.' required/></label>
          <button className='primary-button' disabled={busy || !title.trim() || !body.trim()}><Send size={15}/>{busy ? 'Sending…' : 'Send request'}</button>
        </form></section>}
        <section className='workspace-panel workspace-block'><h2>{inbox ? 'Support inbox' : 'Your requests'}</h2>
          {tickets.length ? <div className={styles.ticketList}>{tickets.map(row => <button key={row.id} onClick={() => void open(row.id)} disabled={busy}><span><strong>{row.title}</strong><small>{row.preview}</small><time>{date(row.updatedAt)} · {row.messageCount} messages</time></span><span className={styles.pill}>{row.status}</span></button>)}</div> : <p>{inbox ? 'No support requests have been submitted.' : 'Your requests and replies will appear here.'}</p>}
        </section>
      </div>}
    </>}
  </section>;
}
