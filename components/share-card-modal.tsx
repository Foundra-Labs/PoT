'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import styles from './share-card-modal.module.css';

const CANONICAL_ORIGIN = 'https://proofoftouch.com';

const CREDIT_LINKS: Record<string, string> = {
  'Data by CoinGecko API': 'https://www.coingecko.com/en/api',
  'Data by GeckoTerminal': 'https://www.geckoterminal.com',
};

export type ShareCredit = { label: string; href: string };

export type ShareCardDetail = {
  mint: string;
  snapshot?: string;
  tokenName?: string;
  label?: string;
  credits?: ShareCredit[];
  permalinkPath?: string;
  imagePath?: string;
};

/** Path of the receipt permalink. Without JavaScript the trigger still goes here. */
export function cardPermalinkPath(mint: string, snapshot?: string) {
  return '/receipt/' + mint + (snapshot ? '?snapshot=' + snapshot : '');
}

function sameOriginPath(value?: string) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !value.includes('://') && !value.includes('\\');
}

/** Absolute permalink used by og:url, so a copied link still unfurls the card. */
export function canonicalCardPermalink(mint: string, snapshot?: string, permalinkPath?: string) {
  return CANONICAL_ORIGIN + (sameOriginPath(permalinkPath) ? permalinkPath : cardPermalinkPath(mint, snapshot));
}

/** Same image the receipt page advertises as og:image. */
export function shareCardImagePath(mint: string, snapshot?: string) {
  return '/api/share-card?mint=' + mint + (snapshot ? '&v=' + snapshot : '');
}

export function shareImagePath(mint: string, snapshot?: string, imagePath?: string) {
  if (imagePath && sameOriginPath(imagePath) && imagePath.startsWith('/api/')) return imagePath;
  return shareCardImagePath(mint, snapshot);
}

/** X intent. `text` is only the name, with no extra line. */
export function xIntentUrl(permalink: string, tokenName: string) {
  const intent = new URL('https://x.com/intent/tweet');
  intent.searchParams.set('url', permalink);
  const name = tokenName.trim();
  if (name) intent.searchParams.set('text', name);
  return intent.toString();
}

function cardTitle(tokenName: string) {
  const name = tokenName.trim();
  return name ? name + ' share receipt' : 'Share receipt';
}

function cardAlt(tokenName: string, label: string) {
  const title = cardTitle(tokenName);
  const reading = label.trim();
  return reading ? title + ', ' + reading : title;
}

function shownCredits(credits?: ShareCredit[]) {
  const rows: ShareCredit[] = [];
  for (const credit of credits || []) {
    const href = CREDIT_LINKS[credit.label];
    if (!href || rows.some(row => row.label === credit.label)) continue;
    rows.push({ label: credit.label, href });
  }
  return rows;
}

function pngName(tokenName: string) {
  const slug = tokenName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return (slug || 'share') + '-card.png';
}

export function ShareCardModal({
  mint, snapshot, tokenName = '', label = '', credits, permalinkPath, imagePath, onClose,
}: ShareCardDetail & { onClose: () => void }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [copied, setCopied] = useState(false);
  const [canCopyImage, setCanCopyImage] = useState(false);
  const [canShare, setCanShare] = useState(false);
  const permalink = canonicalCardPermalink(mint, snapshot, permalinkPath);
  const image = shareImagePath(mint, snapshot, imagePath);
  const name = tokenName.trim();
  const rows = shownCredits(credits);

  useEffect(() => {
    setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    const dialog = dialogRef.current;
    if (!dialog) return;
    const root: HTMLDivElement = dialog;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    root.focus();
    function focusable() {
      return [...root.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')];
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && root.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first || active === root) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last || active === root) {
        event.preventDefault();
        first.focus();
      }
    }
    setCanCopyImage(typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function');
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(permalink);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function copyImage() {
    try {
      const response = await fetch(image);
      if (!response.ok) throw new Error('image');
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('image');
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function nativeShare() {
    try {
      await navigator.share({ url: permalink, title: name || 'Share receipt' });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }

  return <div className={styles.shareBackdrop} onClick={onClose}>
    <div
      ref={dialogRef}
      className={styles.shareDialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onClick={event => event.stopPropagation()}
    >
      <div className={styles.shareBar}>
        <h2 id={titleId} className={styles.shareTitle}>{cardTitle(name)}</h2>
        <button type="button" className={styles.shareAction} onClick={onClose}>Close</button>
      </div>
      <img className={styles.sharePreview} src={image} alt={cardAlt(name, label)} width={1200} height={630} />
      {rows.length ? <p className={styles.shareCredits}>{rows.map((row, index) => <span key={row.label}>{index ? ' · ' : null}<a href={row.href} target="_blank" rel="noopener noreferrer">{row.label}</a></span>)}</p> : null}
      <div className={styles.shareActions}>
        <button type="button" className={styles.shareAction} onClick={() => void copy()}>Copy link</button>
        {canCopyImage ? <button type="button" className={styles.shareAction} onClick={() => void copyImage()}>Copy image</button> : null}
        <a className={styles.shareAction} href={xIntentUrl(permalink, name)} target="_blank" rel="noopener noreferrer">Share on X</a>
        <a className={styles.shareAction} href={image} download={pngName(name)}>Download PNG</a>
        {canShare ? <button type="button" className={styles.shareAction} onClick={() => void nativeShare()}>Share</button> : null}
        <p className={styles.shareStatus} role="status" aria-live="polite">{copied ? 'Copied' : ''}</p>
      </div>
    </div>
  </div>;
}

/** Share control. The href is the permalink, so it still works with JavaScript off. */
export function ShareCardLink({ mint, snapshot, tokenName = '', label = '', credits, permalinkPath, imagePath, children }: ShareCardDetail & { children?: ReactNode }) {
  const triggerRef = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  function close() {
    triggerRef.current?.focus();
    setOpen(false);
  }
  return <>
    <a
      ref={triggerRef}
      className={styles.shareTrigger + ' pot-link'}
      href={permalinkPath && sameOriginPath(permalinkPath) ? permalinkPath : cardPermalinkPath(mint, snapshot)}
      data-share-card=""
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setOpen(true);
      }}
    >{children ?? 'Share receipt'}</a>
    {open && typeof document !== 'undefined' ? createPortal(
      <ShareCardModal mint={mint} snapshot={snapshot} tokenName={tokenName} label={label} credits={credits} permalinkPath={permalinkPath} imagePath={imagePath} onClose={close} />,
      document.body,
    ) : null}
  </>;
}
