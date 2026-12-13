import test from 'node:test';
import assert from 'node:assert/strict';
import {accessPaywallCopy,workspaceGate,viewGate,viewRequirement,scanHasMint,scanHasPool,walletAuthAction,publicPostAction} from '../lib/proof/workspace-gate.mjs';
const query=value=>new URLSearchParams(value);
test('server gate leaves only bounded preview and commerce/account support outside the full tools gate',()=>{
  for(const url of ['/api/token-scanner','/api/token-images','/api/account','/api/chain-scans','/api/support','/api/admin'])
    assert.equal(workspaceGate(url,'GET',query()),null,url);
  for(const url of ['/api/newly-bonded','/api/scanner-intel','/api/terminal','/api/investigate','/api/ledger','/api/trader-styles','/cases/reference','/api/unknown-tool'])
    assert.equal(workspaceGate(url,'GET',query()),'full',url);
  for(const url of ['/api/chart','/api/token-market','/api/token-brief'])assert.equal(workspaceGate(url,'GET',query()),'chart');
  assert.equal(workspaceGate('/api/scanner-intel','GET',query('mint=exact&scan=report')),'report');
  assert.equal(workspaceGate('/api/scanner-intel','GET',query('mint=exact')),'full');
  assert.equal(workspaceGate('/api/wallet','POST',query()),'wallet-action');
  assert.equal(workspaceGate('/api/terminal','POST',query()),'case-action');
  for(const action of ['scan','drill','token-recipient','token-source-trace','token-sale-amount','investigation-report'])assert.equal(publicPostAction('case-action',action),true);
  for(const action of ['funding','x-search','x-evidence-summary','bundle','exit-trails'])assert.equal(publicPostAction('case-action',action),false);
  assert.equal(publicPostAction('wallet-action','resolve'),true);
  assert.equal(publicPostAction('wallet-action','portfolio'),false);
  for(const action of ['challenge','verify','logout'])assert.equal(walletAuthAction(action),true);
  for(const action of ['explore','resolve','portfolio',null])assert.equal(walletAuthAction(action),false);
});
test('direct deep links follow the same tiers and customers can still read their reports and purchase credits',()=>{
  const guest={signedIn:false},signed={signedIn:true},paid={signedIn:true,charts:true},full={signedIn:true,charts:true,tools:true};
  assert.equal(viewGate('home',guest),true);
  assert.equal(viewGate('saved',guest),true);
  assert.equal(viewGate('launch',guest),false);
  assert.equal(viewGate('credits',guest),true);
  assert.equal(viewGate('credits',signed),true);
  assert.equal(viewGate('tokens',signed),true);
  assert.equal(viewGate('terminal',paid),true);
  assert.equal(viewGate('terminal',guest),true);
  assert.equal(viewGate('early',guest),true);
  assert.equal(workspaceGate('/api/early-scanner','GET',new URLSearchParams()),null);
  assert.equal(workspaceGate('/api/promo-allowance','GET',new URLSearchParams()),null);
  assert.equal(workspaceGate('/api/health','GET',new URLSearchParams()),null);
  assert.equal(workspaceGate('/api/health','HEAD',new URLSearchParams()),null);
  assert.equal(workspaceGate('/api/wallet-health','GET',new URLSearchParams()),null);
  assert.equal(workspaceGate('/api/wallet-health','POST',new URLSearchParams()),'full');
  assert.equal(workspaceGate('/api/health','POST',new URLSearchParams()),'full');
  assert.equal(workspaceGate('/api/share-card','GET',new URLSearchParams()),null);
  assert.equal(workspaceGate('/api/share-card','POST',new URLSearchParams()),'full');
  assert.equal(workspaceGate('/api/explain','GET',new URLSearchParams()),null);
  assert.equal(viewGate('chart',paid),true);
  assert.equal(viewGate('bonded',full),true);
  assert.equal(viewGate('admin',full),false);
  assert.equal(workspaceGate('/api/exit-flags','GET',query()),null);
  assert.equal(workspaceGate('/api/exit-flags','POST',query()),'full');
  assert.equal(viewRequirement('terminal'),'public');
  assert.equal(viewRequirement('tokens'),'signin');
  assert.equal(viewRequirement('kols'),'pro');
  assert.equal(viewRequirement('bonded'),'pro');
  assert.equal(viewRequirement('daily'),'pro');
  assert.equal(viewRequirement('launch'),'pro');
  assert.equal(viewRequirement('chart'),'charts');
  const credits={signedIn:true,tools:false,admin:false};
  for (const view of ['launch','bonded']) assert.equal(viewGate(view,credits),false,view);
  assert.equal(viewGate('tokens',credits),true);
  assert.match(accessPaywallCopy('launch'),/These reports need Pro/);
  assert.doesNotMatch(accessPaywallCopy('launch'),/launch tools/i);
  assert.match(accessPaywallCopy('bonded'),/Scan credits open token reports from your own ranked scans/);
  assert.match(accessPaywallCopy('tokens'),/Pro unlocks the full workspace/);
});
test('report evidence requires an exact mint in a completed Solana report',()=>{
  const row={mint:'exact'};
  assert.equal(scanHasMint({status:'completed',results:[{chain:'solana',windows:{m5:{rows:[row]}}}]},'exact'),true);
  for (const job of [{status:'pending',results:[{chain:'solana',tokens:[row]}]},{status:'completed',results:[{chain:'bsc',tokens:[row]}]},{status:'completed',results:[{chain:'solana',tokens:[{mint:'other'}]}]},null])assert.equal(scanHasMint(job,'exact'),false);
});

test('credit report risk checks accept only the exact pool and token in the account report',()=>{
  const item={mint:'AbC',pool:'DeF'};
  const job={status:'completed',results:[{chain:'solana',windows:{h1:{rows:[item]}}}]};
  assert.equal(workspaceGate('/api/setup-risk','GET',query('mint=AbC&pool=DeF&scan=report')),'report-pool');
  assert.equal(scanHasPool(job,'solana','AbC','DeF'),true);
  for(const values of [['solana','ABC','DeF'],['solana','AbC','other'],['bsc','AbC','DeF']])assert.equal(scanHasPool(job,...values),false);
  assert.equal(scanHasPool({status:'completed',results:[{chain:'bsc',tokens:[item]}]},'bsc','abc','def'),true);
});

test('mint snapshots are readable and savable without wallet sign-in at the workspace gate', () => {
  assert.equal(workspaceGate('/api/mint-investigation','GET',query()),null);
  assert.equal(workspaceGate('/api/mint-investigation','POST',query()),null);
});
