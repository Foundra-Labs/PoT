import { env } from 'cloudflare:workers';
import { notFound } from 'next/navigation';
import PublicProofShell from '@/components/public-proof-shell';
import VerdictReceipt from '@/components/verdict-receipt';
import { isMintAddress } from '@/lib/proof/mint-quick-check.mjs';
import { getStore } from '@/lib/proof/runtime';
import { shareOrigin } from '@/lib/proof/site-origins.mjs';
import { buildVerdictReceipt, loadStoredReceipt, readVerdictSnapshot, verdictArchiveId, verdictSnapshotId } from '@/lib/proof/verdict-receipt.mjs';

export const dynamic = 'force-dynamic';

type ReceiptProps = {
  params: Promise<{ mint: string }>;
  searchParams: Promise<{ snapshot?: string | string[] }>;
};

function modelFor(mint: string, id?: string) {
  if (id) return readVerdictSnapshot(getStore(), mint, id);
  try { return loadStoredReceipt(getStore(), mint); }
  catch { return Promise.resolve(buildVerdictReceipt({ mint, facts: [], unavailable: true })); }
}

async function readPage({ params, searchParams }: ReceiptProps) {
  const { mint } = await params;
  const { snapshot } = await searchParams;
  if (!isMintAddress(mint) || (snapshot !== undefined &&
    (typeof snapshot !== 'string' || !verdictArchiveId.test(snapshot)))) notFound();
  const model = await modelFor(mint, snapshot);
  if (!model) notFound();
  return { model, snapshot };
}

export async function generateMetadata(props: ReceiptProps) {
  const { model, snapshot } = await readPage(props);
  const origin = shareOrigin((env as { POT_SITE_URL?: string }).POT_SITE_URL || '');
  const image = origin + '/api/share-card?mint=' + model.mint + (snapshot ? '&v=' + snapshot : '');
  const page = origin + model.sharePath + (snapshot ? '?snapshot=' + snapshot : '');
  const title = (model.symbol ? model.symbol + ' · ' : '') + model.label + ' | Proof of Touch';
  const description = model.sentence || 'Check any Solana token before you buy it.';
  return {
    metadataBase: new URL(origin),
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: { title, description, url: page, images: [{ url: image, width: 1200, height: 630 }] },
    twitter: { card: 'summary_large_image' as const, title, description, images: [image] },
  };
}

export default async function ReceiptPage(props: ReceiptProps) {
  const { model, snapshot } = await readPage(props);
  const saveId = snapshot ? null : await verdictSnapshotId(model);
  return <PublicProofShell badge="Verdict receipt"><VerdictReceipt model={model} snapshot={snapshot} saveId={saveId} /></PublicProofShell>;
}
