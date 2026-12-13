'use client';

import { useState, type FormEvent } from 'react';
import { SUPPORT_QUEUE_CATEGORIES } from '@/lib/proof/support-queue.mjs';
import styles from './support-form.module.css';

export default function SupportForm({ initialPage = '' }: { initialPage?: string }) {
  const [category, setCategory] = useState(SUPPORT_QUEUE_CATEGORIES[0]);
  const [message, setMessage] = useState('');
  const [address, setAddress] = useState('');
  const [page, setPage] = useState(initialPage);
  const [replyContact, setReplyContact] = useState('');
  const [company, setCompany] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reference, setReference] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/support/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          category,
          message,
          address: address.trim() || undefined,
          page: page.trim() || undefined,
          replyContact: replyContact.trim() || undefined,
          company: company,
        }),
      });
      const body = await response.json().catch(() => ({})) as { error?: unknown; id?: unknown };
      if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'The report could not be sent.');
      setReference(typeof body.id === 'string' ? body.id : '');
      setMessage('');
      setAddress('');
      setReplyContact('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The report could not be sent.');
    } finally {
      setBusy(false);
    }
  }

  return <section className={styles.wrap}>
    <header>
      <p className="pot-eyebrow">Support</p>
      <h1 className="pot-hero__title">Tell us what looked wrong</h1>
      <p className={styles.note}>The message is required. A mint or wallet, the page you were on, and a reply contact are optional. We keep only a salted one-way hash of your IP for rate limiting. Each support request removes hashes older than 24 hours, up to 256 per request. A reply contact is visible only on the staff queue. This form does not email or message anyone.</p>
    </header>
    {reference ? <p className={styles.ok} role="status">Received. Reference {reference}.</p> : <form className={styles.wrap} onSubmit={submit}>
      <label className={styles.field}>Category
        <select value={category} onChange={event => setCategory(event.target.value)}>{SUPPORT_QUEUE_CATEGORIES.map(item => <option key={item} value={item}>{item}</option>)}</select>
      </label>
      <label className={styles.field}>Message
        <textarea value={message} onChange={event => setMessage(event.target.value)} required minLength={10} maxLength={2000} placeholder="What happened, in your own words" />
      </label>
      <label className={styles.field}>Mint or wallet
        <input value={address} onChange={event => setAddress(event.target.value)} autoComplete="off" spellCheck={false} placeholder="Optional Solana address" />
      </label>
      <label className={styles.field}>Page
        <input value={page} onChange={event => setPage(event.target.value)} autoComplete="off" placeholder="Optional path on this site" />
      </label>
      <label className={styles.field}>Reply contact
        <input value={replyContact} onChange={event => setReplyContact(event.target.value)} autoComplete="off" placeholder="Optional email or X handle" />
      </label>
      <div className={styles.hp} aria-hidden="true">
        <label>Company<input name="company" tabIndex={-1} autoComplete="off" value={company} onChange={event => setCompany(event.target.value)} /></label>
      </div>
      {error ? <p className={styles.err} role="alert">{error}</p> : null}
      <div className={styles.actions}><button className="pot-btn pot-btn--brand" type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send report'}</button></div>
    </form>}
  </section>;
}
