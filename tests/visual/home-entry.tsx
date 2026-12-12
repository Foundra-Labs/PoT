import { createRoot } from 'react-dom/client';
import MintQuickCheck from '../../components/mint-quick-check';

const url = new URL(location.href);
const fixtureMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const mint = url.pathname === '/t/' + fixtureMint ? fixtureMint
  : url.searchParams.get('mint') || (url.searchParams.get('after') === '1' ? fixtureMint : '');
const root = document.getElementById('root');
if (root) createRoot(root).render(<div className="pot-app"><main className="pot-container"><MintQuickCheck featured initialMint={mint} /></main></div>);
