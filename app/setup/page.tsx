import {headers} from 'next/headers';
import {walletAdmin} from '@/lib/proof/accounts';
import SetupConnection from '@/components/setup-connection';
export const dynamic='force-dynamic';
export default async function Setup(){const incoming=await headers();const request=new Request('https://'+(incoming.get('host')||'localhost')+'/setup',{headers:incoming});if(!await walletAdmin(request))return <main className='setup-shell'><h1>Dev wallet access required</h1><p>Sign in with the configured dev wallet to manage the Solana connection.</p><a href='/?view=account'>Open wallet account</a></main>;return <SetupConnection/>;}
