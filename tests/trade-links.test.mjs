import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const fixtureUrl = 'data:text/javascript,' + encodeURIComponent(`
export const scenario={owner:true,stored:null,writes:[],failRead:false,authFailure:false};
export const env={POT_GMGN_REFERRAL_CODE:'',POT_GMGN_COMMERCIAL_PARTNER:''};
export async function walletAdmin(){if(scenario.authFailure)throw Error('private-session-detail');return scenario.owner;}
export function getStore(){return {
  async getState(){if(scenario.failRead)throw new Error('Database unavailable');return scenario.stored;},
  async putState(key,value){scenario.writes.push({key,value});scenario.stored=value;}
};}
export function sameOrigin(request){if(request.headers.get('origin')!==new URL(request.url).origin)throw new Error('Origin mismatch');}
`);
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (['cloudflare:workers', '@/app/chatgpt-auth', '@/lib/proof/runtime', '@/lib/proof/access', '@/lib/proof/accounts'].includes(specifier)) {
    return { url: fixtureUrl, shortCircuit: true };
  }
  if (specifier === '@/lib/proof/trade-links') return { url: new URL('../lib/proof/trade-links.ts', import.meta.url).href, shortCircuit: true };
  if (specifier === '@/lib/proof/private-vault.mjs') return { url: new URL('../lib/proof/private-vault.mjs', import.meta.url).href, shortCircuit: true };
  return next(specifier === './token-metadata' ? specifier + '.ts' : specifier, context);
} });
const { parseReferralCode, tradeHref, tradeTarget, tradeDestination, referralStateKey } = await import('../lib/proof/trade-links.ts');
const { GET: readSettings, POST: saveSettings } = await import('../app/api/settings/referrals/route.ts');
const { scenario, env } = await import(fixtureUrl);
hooks.deregister();
const mint = 'Aq38XaBAkzAtwbpvFKEzKg9hp1eZrEFV5W9H6XJjFUND';
const sol = 'So11111111111111111111111111111111111111112';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const bsc = '0x' + 'ab'.repeat(20);
const origin = 'https://proof.example.test';
const settingsRequest = (gmgnCode, requestOrigin = origin) => new Request(origin + '/api/settings/referrals', {
  method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ gmgnCode }),
});

test('accepts the owner’s public referral code and documented share links, rejecting foreign hosts and malformed codes', () => {
  for (const value of ['Demo123', 'https://gmgn.ai/?ref=Demo123', 'https://gmgn.ai/sol/token/Demo123_' + mint,
    'https://t.me/gmgnaibot?start=i_Demo123_sol_' + mint, 'https://t.me/GMGN_bsc_bot?start=i_Demo123_c_' + bsc,
    'https://gmgn.ai/r/Demo123']) assert.equal(parseReferralCode(value), 'Demo123');
  for (const value of ['https://gmgn.ai.evil.test/?ref=Demo123', 'https://evil.test/?ref=Demo123',
    'https://user:secret@gmgn.ai/?ref=Demo123', 'http://gmgn.ai/?ref=Demo123', 'javascript:alert(1)',
    'https://gmgn.ai/?ref=Demo123&ref=Other123', '../demo', 'Demo_123', undefined]) assert.throws(() => parseReferralCode(value));
  assert.equal(parseReferralCode('  '), '');
});

test('keeps network and exact token in trade links, handles both Jupiter directions, and excludes unsupported networks', () => {
  const href = tradeHref('solana', mint, 'gmgn');
  assert.ok(href.startsWith('/api/trade?'));
  assert.equal(new URL(href, origin).searchParams.get('mint'), mint);
  assert.equal(tradeDestination(tradeTarget('solana', mint, 'gmgn'), 'Demo123'), 'https://gmgn.ai/sol/token/Demo123_' + mint);
  assert.equal(tradeDestination(tradeTarget('bsc', bsc.toUpperCase().replace('0X', '0x'), 'gmgn'), 'Demo123'), 'https://gmgn.ai/bsc/token/Demo123_' + bsc);
  assert.equal(tradeDestination(tradeTarget('solana', mint, 'jupiter', 'buy')), 'https://jup.ag/swap?buy=' + mint + '&sell=' + sol);
  assert.equal(tradeDestination(tradeTarget('solana', mint, 'jupiter', 'sell')), 'https://jup.ag/swap?buy=' + sol + '&sell=' + mint);
  assert.equal(tradeDestination(tradeTarget('solana', sol, 'jupiter', 'buy')), 'https://jup.ag/swap?buy=' + sol + '&sell=' + usdc);
  assert.equal(tradeTarget('robinhood', bsc, 'gmgn'), null);
  assert.equal(tradeTarget('bsc', bsc, 'jupiter'), null);
  assert.equal(tradeTarget('solana', 'https://evil.test', 'gmgn'), null);
  assert.equal(tradeTarget('solana', mint, 'https://evil.test'), null);
});

test('only the verified dev wallet can read or change referrals, and foreign origins cannot change the saved code', async () => {
  scenario.owner = false; scenario.writes = []; scenario.stored = null;
  assert.equal((await readSettings()).status, 403);
  assert.equal((await saveSettings(settingsRequest('Demo123'))).status, 403);
  scenario.owner = true;
  assert.equal((await saveSettings(settingsRequest('Demo123', 'https://evil.test'))).status, 403);
  assert.equal((await saveSettings(settingsRequest('https://evil.test/?ref=Demo123'))).status, 400);
  assert.equal(scenario.writes.length, 0);
  assert.equal((await saveSettings(settingsRequest('https://gmgn.ai/?ref=Demo123'))).status, 200);
  assert.equal(scenario.writes[0].key, referralStateKey);
  assert.equal((await (await readSettings()).json()).gmgnCode, 'Demo123');
  assert.equal((await saveSettings(settingsRequest(''))).status, 200);
  assert.equal((await (await readSettings()).json()).gmgnCode, '');
});

test('a session database outage returns private JSON errors without leaking backend details or updating referrals',async()=>{
  scenario.authFailure=true;scenario.writes=[];
  try {
    for(const response of [await readSettings(),await saveSettings(settingsRequest('Demo123'))]){
      assert.equal(response.status,503);
      assert.equal((await response.text()).includes('private-session-detail'),false);
      assert.match(response.headers.get('cache-control'),/no-store/);
    }
    assert.equal(scenario.writes.length,0);
  } finally { scenario.authFailure=false; }
});
