import MintInvestigation from './report';

export const metadata = {title: 'Mint investigation | Proof of Touch'};

export default async function Page({searchParams}: {searchParams: Promise<Record<string, string | string[] | undefined>>}) {
  const params = await searchParams;
  const value = (key: string) => typeof params[key] === 'string' ? params[key] : undefined;
  return <MintInvestigation mint={value('mint')} sample={value('sample')} reportId={value('report')}/>;
}
