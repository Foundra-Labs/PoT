import PublicProofShell from '@/components/public-proof-shell';
import { TermsBody } from '@/components/legal-pages';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Terms of Service | Proof of Touch',
  robots: { index: false, follow: false },
};

export default function TermsPage() {
  return <PublicProofShell badge="Terms" viewer={null}><TermsBody /></PublicProofShell>;
}
