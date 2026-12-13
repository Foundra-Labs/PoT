'use client';
import {useEffect, useState} from 'react';
import TokenIcon from './token-icon';
import {requestTokenDisplay} from '@/lib/proof/token-image-client';
import {tokenImageAddress} from '@/lib/proof/token-metadata';

export type TokenInfo = {symbol?: string; name?: string; iconUrl?: string};
const solMint = 'So11111111111111111111111111111111111111112';

export default function TokenBadge({mint, info, size = 20, showName = false, onSymbol}: {
  mint: string; info?: TokenInfo; size?: number; showName?: boolean; onSymbol?:(mint:string,symbol:string)=>void;
}) {
  const address = mint === 'SOL' ? solMint : tokenImageAddress('solana', mint);
  const [found, setFound] = useState<TokenInfo & {id?:string}>({});
  useEffect(() => {
    if (!address || mint === 'SOL' || (info?.symbol && (!showName || info?.name))) return;
    let active = true;
    async function lookup(id: string) {
      const market = await requestTokenDisplay('solana', id, 'market');
      const meta = (!market.symbol || (showName && !market.name)) ? await requestTokenDisplay('solana', id, 'metadata') : undefined;
      if (active) setFound({id, symbol: market.symbol || meta?.symbol, name: market.name || meta?.name, iconUrl: market.images[0] || meta?.images[0]});
    }
    void lookup(address);
    return () => {active = false;};
  }, [address, mint, info?.symbol, info?.name, showName]);
  const data = found.id === address ? found : {};
  const symbol = (mint === 'SOL' ? 'SOL' : info?.symbol || data.symbol)?.trim().replace(/^\$+/, '');
  useEffect(()=>{if(symbol) onSymbol?.(mint,symbol);},[symbol,mint,onSymbol]);
  const name = mint === 'SOL' ? 'Solana' : info?.name || data.name;
  const label = symbol ? '$' + symbol : mint.slice(0,5) + '…' + mint.slice(-4);
  return <span className="token-badge" title={[name, mint].filter(Boolean).join(' · ')}>
    <TokenIcon url={info?.iconUrl || data.iconUrl} label={symbol || '·'} mint={address} size={size}/>
    <span className="token-badge-copy"><span>{label}</span>{showName && <small>{name || (symbol ? mint.slice(0,5) + '…' + mint.slice(-4) : 'Unlabeled mint')}</small>}</span>
  </span>;
}
