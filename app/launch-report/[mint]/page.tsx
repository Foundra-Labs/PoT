import AnalyticsScreen from '../../../components/analytics-screen';
import {Fingerprint} from 'lucide-react';
import Link from 'next/link';
import {notFound} from 'next/navigation';
import DeepLaunchPanel from '@/components/deep-launch-panel';
import {publishedDepth} from '@/lib/proof/deep-launch-live';
import {walletAddress} from '@/lib/proof/wallet.mjs';

export const dynamic='force-dynamic';
export default async function LaunchReport({params}:{params:Promise<{mint:string}>}){
  const {mint}=await params;
  try{walletAddress(mint);}catch{notFound();}
  const data=await publishedDepth(mint);
  if(!data)notFound();
  return <main className="public-depth"><AnalyticsScreen page="launchReport"/><nav><Link href="/" className="depth-brand"><Fingerprint size={22}/>Proof of Touch <span> / Live wire</span></Link><Link href={'/?case=token&address='+mint}>Open investigator ↗</Link></nav>
    <header><span className="depth-kicker">Proof of Touch · Public launch report</span><h1>{data.name} <small>{data.symbol?'$'+data.symbol:''}</small></h1><code>{mint}</code></header>
    <DeepLaunchPanel mint={mint} initial={data} standalone/>
  </main>;
}

