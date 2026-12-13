import ChatSetup from './setup';

export const metadata = {title:'Authorize chat investigations | Proof of Touch', robots:{index:false,follow:false}, referrer:'no-referrer' as const};

export default async function Page({searchParams}:{searchParams:Promise<{link?:string}>}) {
  const {link} = await searchParams;
  return <ChatSetup link={typeof link==='string' ? link : ''}/>;
}
