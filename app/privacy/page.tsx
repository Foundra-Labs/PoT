import PublicProofShell from '@/components/public-proof-shell';
import { PrivacyBody } from '@/components/legal-pages';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Privacy Policy | Proof of Touch',
  robots: { index: false, follow: false },
};

export default function PrivacyPage() {
  return <PublicProofShell badge="Privacy" viewer={null}><PrivacyBody /></PublicProofShell>;
}
