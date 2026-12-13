import PublicProofShell from '@/components/public-proof-shell';
import WalletHealth from '@/components/wallet-health';
import { loadPublicViewer } from '@/lib/proof/public-session.mjs';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Wallet health | Proof of Touch', robots: { index: false, follow: false } };

export default async function WalletPage() {
  const viewer = await loadPublicViewer();
  return <PublicProofShell badge="Wallet check" viewer={viewer}><WalletHealth pro={viewer?.pro === true} /></PublicProofShell>;
}
