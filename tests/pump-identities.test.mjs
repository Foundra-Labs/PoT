import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePumpProfile, pumpCanonicalSlug, pumpProfileSlug } from '../lib/proof/pump-identities.mjs';
const address = 'DuARUpsEzdVbVpSnbGipLJvWxaXUCPLDJDjNov6Rc6s6';
const user = { username: 'HarryPaulDavies', address, canonical_svm_wallet: address, x_username: 'harrypauldavies', is_pump_user: true, is_banned: false };
const frame = payload => '<script>self.__next_f.push('+JSON.stringify([1, '1a9:'+JSON.stringify(payload)+'\n'])+')</script>';
const page = (profile = user, extra = {}) => frame(['$', '$Profile', null, { serverIdentifier: profile.username, serverUser: profile, ...extra }]);

test('Pump profiles resolve only the exact requested serverUser and validate its Solana wallet', () => {
  const result = parsePumpProfile(page(), '@HarryPaulDavies');
  assert.equal(result.address, address); assert.equal(result.socialUrl, 'https://x.com/harrypauldavies');
  assert.equal(result.identityVerified, false); assert.equal(result.requiresConfirmation, false);
  assert.equal(parsePumpProfile(page(), 'differentuser'), null);
  assert.equal(parsePumpProfile(frame({ leaderboard:[{username:'HarryPaulDavies',walletAddress:address}] }), 'harrypauldavies'), null);
  assert.equal(parsePumpProfile(page({...user,canonical_svm_wallet:'0xed0fefa7ea69b127b636cf8820a0a8b1237e0a8b1237'}), 'harrypauldavies'), null);
  assert.equal(parsePumpProfile(page({...user,is_banned:true}), 'harrypauldavies'), null);
  assert.equal(parsePumpProfile(page(user,{serverIdentifier:'someoneelse'}), 'harrypauldavies'), null);
});
test('a Pump username without linked X is an explicitly unverified choice, never an X identity match', () => {
  const html = page({...user,username:'Cobie',x_username:null});
  const result = parsePumpProfile(html, 'cobie');
  assert.equal(result.name, 'Cobie'); assert.equal(result.requiresConfirmation, true); assert.equal(result.socialUrl, null);
  assert.match(result.attributionNote, /unverified/);
  assert.equal(parsePumpProfile(html, '@cobie'), null);
  assert.equal(parsePumpProfile(html, 'https://x.com/cobie'), null);
});
test('profile fetch paths and canonical redirects cannot change the username or host', () => {
  assert.equal(pumpProfileSlug('https://attacker.test/profile/harrypauldavies'), null);
  assert.equal(pumpProfileSlug('../admin'), null); assert.equal(pumpProfileSlug('a?token=secret'), null);
  assert.equal(pumpCanonicalSlug('NEXT_REDIRECT;replace;/profile/Cobie;307;', 'cobie'), 'Cobie');
  assert.equal(pumpCanonicalSlug('NEXT_REDIRECT;replace;/profile/Other;307;', 'cobie'), null);
  assert.equal(parsePumpProfile('<script>globalThis.compromised=true</script>', 'cobie'), null);
  assert.equal(globalThis.compromised, undefined);
});
