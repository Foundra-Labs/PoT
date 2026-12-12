import { env } from 'cloudflare:workers';
import { notFound } from 'next/navigation';
import { getStore } from '@/lib/proof/runtime';
import { readLaunchArchive } from '@/lib/proof/launch-receipt-archive.mjs';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';
import { SavedLaunchReceipt } from '@/components/live-launch-receipt';
import PublicProofShell from '@/components/public-proof-shell';

export const dynamic = 'force-dynamic';
export const metadata = { title:'Launch evidence receipt | Proof of Touch', robots:{index:false,follow:false} };

export default async function LaunchReceiptPage({ searchParams }: {
  searchParams: Promise<{ report?: string | string[] }>;
}) {
  if (!isPublicAlpha(env)) notFound();
  const query = await searchParams;
  if (typeof query.report !== 'string') notFound();
  const entry = await readLaunchArchive(getStore(), query.report);
  if (!entry) notFound();
  return <PublicProofShell badge="SAVED RECEIPT">
    <SavedLaunchReceipt id={entry.id} input={entry.payload.receipt} />
  </PublicProofShell>;
}
