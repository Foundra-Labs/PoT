import type { ReactNode } from 'react';

export default function MintPostResults<T extends {match?:string}>({posts,render}:{posts:T[];render:(items:T[])=>ReactNode}) {
  const exact = posts.filter(post => post.match === 'address');
  const ticker = posts.filter(post => post.match === 'cashtag');
  return <>
    {exact.length>0 && render(exact)}
    {ticker.length>0 && <details><summary>{ticker.length} ticker-only {ticker.length===1?'post':'posts'} · mint unverified</summary>
      {render(ticker)}</details>}
  </>;
}
