import { env } from 'cloudflare:workers';
import PublicProofShell from '@/components/public-proof-shell';
import WalletHealth from '@/components/wallet-health';
import { loadPublicViewer } from '@/lib/proof/public-session.mjs';
import { shareOrigin } from '@/lib/proof/site-origins.mjs';
import { walletPageAddress } from '@/lib/proof/wallet-health-query.mjs';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ searchParams }: { searchParams: Promise<{ address?: string | string[] }> }) {
  const query = await searchParams;
  const raw = Array.isArray(query.address) ? query.address[0] : query.address;
  const address = walletPageAddress(typeof raw === 'string' ? raw : '');
  const origin = shareOrigin((env as { POT_SITE_URL?: string }).POT_SITE_URL || '');
  const page = origin + (address ? '/wallet?address=' + encodeURIComponent(address) : '/wallet');
  const title = 'Wallet health | Proof of Touch';
  const description = 'Wallet health receipt. Counts, unread gaps, and the check time stay on the card. Not investment advice.';
  const image = address
    ? origin + '/api/wallet-health?address=' + encodeURIComponent(address) + '&preview=1'
    : origin + '/proof-mark.png';
  return {
    metadataBase: new URL(origin),
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: { title, description, url: page, images: [{ url: image, width: 1200, height: 630 }] },
    twitter: { card: 'summary_large_image' as const, title, description, images: [image] },
  };
}

export default async function WalletPage() {
  const viewer = await loadPublicViewer();
  return <PublicProofShell badge="Wallet check" viewer={viewer}><WalletHealth pro={viewer?.pro === true} /></PublicProofShell>;
}
