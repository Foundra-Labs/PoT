import PublicProofShell from '@/components/public-proof-shell';
import SupportForm from '@/components/support-form';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Support | Proof of Touch',
  robots: { index: false, follow: false },
};

export default async function SupportPage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  const query = await searchParams;
  const value = Array.isArray(query.page) ? query.page[0] : query.page;
  const initialPage = typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '';
  return <PublicProofShell badge="Support"><SupportForm initialPage={initialPage} /></PublicProofShell>;
}
