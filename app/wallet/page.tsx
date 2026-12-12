import PublicProofShell from '@/components/public-proof-shell';
import WalletHealth from '@/components/wallet-health';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Wallet health | Proof of Touch', robots: { index: false, follow: false } };

export default function WalletPage() {
  return <PublicProofShell badge="Wallet check"><WalletHealth /></PublicProofShell>;
}
