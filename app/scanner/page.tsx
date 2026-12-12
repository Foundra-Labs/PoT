import { cookies } from 'next/headers';
import { env } from 'cloudflare:workers';
import PublicProofShell from '@/components/public-proof-shell';
import ProScanner from '@/components/pro-scanner';
import { session } from '@/lib/proof/access';
import { workspaceEntitlement } from '@/lib/proof/scanner-entitlements';
import { scannerStatus } from '@/lib/proof/pro-scanner.mjs';
import { scannerUpsellHtml } from '@/lib/proof/pro-scanner-view.mjs';
import { transactionOrigin } from '@/lib/proof/site-origins.mjs';
import './scanner.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Scanner | Proof of Touch', robots: { index: false, follow: false } };

export default async function ScannerPage() {
  const jar = await cookies();
  const token = jar.get('pot_session')?.value || '';
  const request = new Request(transactionOrigin(env) + '/scanner', { headers: token ? { cookie: 'pot_session=' + token } : {} });
  const signed = token ? await session(request).catch(() => null) : null;
  const access = signed ? await workspaceEntitlement(request, signed) : { signedIn: false as const, basis: 'preview' as const };
  const pro = scannerStatus(access) === 200;
  return <PublicProofShell badge="" currentPath="/scanner">
    {pro ? <ProScanner /> : <div dangerouslySetInnerHTML={{ __html: scannerUpsellHtml() }} />}
  </PublicProofShell>;
}
