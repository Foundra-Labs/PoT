import { env } from 'cloudflare:workers';
import PublicProofShell from '@/components/public-proof-shell';
import { accountPageHtml } from '@/lib/proof/account-page.mjs';
import { readLinkToken } from '@/lib/proof/accounts';
import { loadAccountMe } from '@/lib/proof/account-request';
import { getStore } from '@/lib/proof/runtime';
import './account.css';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Account | Proof of Touch',
  robots: { index: false, follow: false },
};

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ x?: string | string[]; x_error?: string | string[]; link?: string | string[] }> }) {
  const query = await searchParams;
  const code = Array.isArray(query.x_error) ? query.x_error[0] : query.x_error;
  const link = Array.isArray(query.link) ? query.link[0] : query.link;
  let linkHandle = '';
  if (typeof link === 'string' && /^[0-9a-f]{64}$/.test(link)) {
    try {
      const token = await readLinkToken(getStore(), link);
      const account = token.accountId ? await getStore().getState('account:profile:' + token.accountId) : null;
      if (account && /^[A-Za-z0-9_]{1,15}$/.test(account.xHandle || '')) linkHandle = account.xHandle;
    } catch { linkHandle = ''; }
  }
  const me = await loadAccountMe();
  const html = accountPageHtml(me, { xError: typeof code === 'string' ? code : '', linkHandle, env });
  return <PublicProofShell badge="Account" currentPath="/account">
    <div dangerouslySetInnerHTML={{ __html: html }} />
  </PublicProofShell>;
}
