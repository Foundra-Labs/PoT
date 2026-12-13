'use client';

import { useEffect, useRef, useState } from 'react';
import { requestTokenImages } from '@/lib/proof/token-image-client';
import { tokenIconUrls, tokenImageAddress, type TokenNetwork } from '@/lib/proof/token-metadata';
import styles from './token-icon.module.css';

type Loaded = { key: string; market?: string[]; metadata?: string[] };

export default function TokenIcon({ url, label, className = '', mint, network = 'solana', size = 20 }: {
  url?: string;
  label?: string;
  className?: string;
  mint?: string;
  network?: TokenNetwork;
  size?: number;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [nearby, setNearby] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>();
  const [failed, setFailed] = useState(new Set<string>());
  const address = tokenImageAddress(network, mint);
  const key = network + ':' + address;
  const market = loaded?.key === key ? loaded.market : undefined;
  const metadata = loaded?.key === key ? loaded.metadata : undefined;
  const src = tokenIconUrls(url, ...(market ?? []), ...(metadata ?? [])).find(candidate => !failed.has(candidate));

  useEffect(() => {
    const target = element.current;
    if (!target || !address || nearby || src) return;
    if (typeof IntersectionObserver === 'undefined') { setNearby(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNearby(true);
        observer.disconnect();
      }
    }, { rootMargin: '250px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [address, nearby, src]);

  useEffect(() => {
    if (!address || !nearby || src) return;
    const source = market === undefined ? 'market' : network === 'solana' && metadata === undefined ? 'metadata' : null;
    if (!source) return;
    let active = true;
    void requestTokenImages(network, address, source).then(images => {
      if (active) setLoaded(current => ({ ...(current?.key === key ? current : { key }), [source]: images }));
    });
    return () => { active = false; };
  }, [address, key, market, metadata, nearby, network, src]);

  return <span ref={element} aria-hidden='true' className={styles.icon + ' ' + className} style={{ width: size, height: size }}>
    {src ? <img key={src} src={src} alt='' loading='lazy' decoding='async' referrerPolicy='no-referrer'
      onError={() => setFailed(previous => new Set(previous).add(src))}/> :
      <span className={styles.initial} style={{ fontSize: Math.max(10, Math.round(size * .4)) }}>
        {label?.trim().charAt(0).toUpperCase() || '•'}
      </span>}
  </span>;
}
