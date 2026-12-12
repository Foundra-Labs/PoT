'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDownLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { atlasData } from '@/lib/proof/atlas.mjs';

type Flow = {
  address: string;
  flows: { asset: string }[];
};

type Props = {
  flow: Flow;
  wallet: (address: string) => ReactNode;
  token: (mint: string) => ReactNode;
  tokenName: (mint: string) => string;
  receipt: (signature: string) => ReactNode;
  formatAmount: (value: number) => string;
  openMap: (asset: string) => void;
};

export default function WalletFlowSummary({ flow, wallet, token, tokenName, receipt, formatAmount, openMap }: Props) {
  const [selected, setSelected] = useState('');
  const assets = [...new Set(flow.flows.map(row => row.asset))];
  const asset = assets.includes(selected) ? selected : assets.find(mint => mint !== 'SOL') ?? assets[0];
  const data = useMemo(() => atlasData([flow], asset), [flow, asset]);
  const root = data.nodes.find(node => node.root);
  if (!asset || !root) return null;

  const edges = data.edges.filter(edge => edge.type === 'transfer').sort((a, b) => b.amount - a.amount);
  const directions = [
    { label: 'Received', kind: 'in', total: root.incoming, edges: edges.filter(edge => edge.target === root.id) },
    { label: 'Sent', kind: 'out', total: root.outgoing, edges: edges.filter(edge => edge.source === root.id) },
  ];
  const unit = asset === 'SOL' ? 'SOL' : token(asset);

  return <section className='term-panel flow-brief' aria-labelledby='wallet-flow-title'>
    <div className='term-panel-title'>
      <div>
        <span className='term-kicker'>TRANSFER ROUTES</span>
        <h3 id='wallet-flow-title'>Largest funding routes</h3>
        <p>{data.transfers.length} sampled transfers in {tokenName(asset)}. Largest routes by amount.</p>
      </div>
      <label className='flow-asset'>Asset
        <select value={asset} onChange={event => setSelected(event.target.value)}>
          {assets.map(mint => <option key={mint} value={mint}>{tokenName(mint)}</option>)}
        </select>
      </label>
    </div>
    <div className='flow-directions'>
      {directions.map(direction => <section className={'flow-direction flow-' + direction.kind} key={direction.kind}>
        <div className='flow-direction-head'>
          {direction.kind === 'in' ? <ArrowDownLeft size={19}/> : <ArrowUpRight size={19}/>}
          <div>
            <h4>{direction.label}</h4>
            <strong>{formatAmount(direction.total)} {unit}</strong>
          </div>
          <span>{direction.edges.length} {direction.edges.length === 1 ? 'counterparty' : 'counterparties'}</span>
        </div>
        {direction.edges.slice(0, 3).map(edge => {
          const address = direction.kind === 'in' ? edge.source : edge.target;
          const signature = edge.transfers?.[0]?.signature;
          return <div className='flow-route' key={edge.id}>
            <div>{wallet(address)}<strong>{formatAmount(edge.amount)}</strong></div>
            <div className='flow-route-bar' aria-hidden='true'><span style={{ width: (edge.amount / direction.total * 100) + '%' }}/></div>
            <div className='flow-route-source'>
              <small>{edge.transfers.length} {edge.transfers.length === 1 ? 'transfer' : 'transfers'}</small>
              {signature && receipt(signature)}
            </div>
          </div>;
        })}
        {direction.edges.length === 0 && <p>Zero transfers in this direction for the selected asset.</p>}
      </section>)}
    </div>
    <div className='flow-brief-footer'>
      <p className='term-muted'>Bars show each route’s share of the sampled amount for that direction.</p>
      <button className='outline-button' onClick={() => openMap(asset)}>Open funds map<ArrowRight size={14}/></button>
    </div>
  </section>;
}
