import { env } from 'cloudflare:workers';
import { notFound } from 'next/navigation';
import MintQuickCheck from '@/components/mint-quick-check';
import PublicProofShell from '@/components/public-proof-shell';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';
import { tokenPageMetadata } from '@/lib/proof/token-page.mjs';
import { tokenInfoKey } from '@/lib/proof/token-info.mjs';
import { getStore } from '@/lib/proof/runtime';
import { shareOrigin } from '@/lib/proof/site-origins.mjs';
import { loadPublicViewer } from '@/lib/proof/public-session.mjs';
import { X_SIGNIN_FAILED, xCredentials } from '@/lib/proof/x-auth.mjs';

export const dynamic = 'force-dynamic';

function pageOrigin() {
  return shareOrigin((env as { POT_SITE_URL?: string }).POT_SITE_URL || '');
}

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ mint?: string | string[] }> }) {
  const query = await searchParams;
  const value = Array.isArray(query.mint) ? query.mint[0] : query.mint;
  const mint = isMintAddress(value) ? value : '';
  let symbol = '';
  if (mint) {
    try {
      const saved = await getStore().getState(tokenInfoKey(mint));
      if (saved?.address === mint && typeof saved.symbol === 'string') symbol = saved.symbol;
    } catch { symbol = ''; }
  }
  const origin = pageOrigin();
  const base = tokenPageMetadata(mint, symbol);
  const image = mint ? origin + '/api/share-card?mint=' + mint : origin + '/proof-mark.png';
  const page = mint ? origin + '/receipt/' + mint : origin + '/';
  return {
    metadataBase: new URL(origin),
    ...base,
    openGraph: {
      ...base.openGraph,
      url: page,
      images: [{ url: image, width: mint ? 1200 : undefined, height: mint ? 630 : undefined }],
    },
    twitter: { card: 'summary_large_image' as const, title: base.title, description: base.description, images: [image] },
  };
}

export default async function PublicAlpha({ searchParams }: { searchParams: Promise<{ mint?: string | string[]; api?: string | string[]; signin?: string | string[] }> }) {
  if (!isPublicAlpha(env)) notFound();
  const query = await searchParams;
  const value = Array.isArray(query.mint) ? query.mint[0] : query.mint;
  const mint = isMintAddress(value) ? value : '';
  const api = Array.isArray(query.api) ? query.api[0] : query.api;
  const signin = Array.isArray(query.signin) ? query.signin[0] : query.signin;
  const build = (env as unknown as { POT_SOURCE_COMMIT?: string }).POT_SOURCE_COMMIT;
  const viewer = await loadPublicViewer();
  return <PublicProofShell badge="PUBLIC ALPHA" viewer={viewer}>
    <div data-alpha-release={/^[0-9a-f]{40}$/.test(build ?? '') ? build : undefined}>
      {signin === 'failed' ? <p className="pot-signin-note" role="alert">{X_SIGNIN_FAILED}</p> : null}
      <MintQuickCheck featured initialMint={mint} showApi={api === '1'} xSignIn={Boolean(xCredentials(env))} xHandle={viewer?.handle || ''} />
    </div>
  </PublicProofShell>;
}
