// Shared end of X sign-in. The session row stores the X id and handle, never an access token.
import { revokeSession, sessionCookie } from './access.ts';
import { resumeXAccount } from './accounts.ts';
import { sha256 } from './store.mjs';
import { clearConfirmCookie, loginRedirect } from './x-auth.mjs';

export async function issueXSession(request, store, user, origin) {
  const account = await resumeXAccount(user.id, user.username);
  const token = crypto.randomUUID() + crypto.randomUUID();
  const verifiedAt = Date.now();
  const at = new Date(verifiedAt).toISOString();
  const signIn = {
    kind: 'x', xUserId: user.id, xHandle: user.username, accountId: account.id,
    origin, verifiedAt, expires: verifiedAt + 86400000,
    ...(user.avatar ? { xAvatar: user.avatar } : {}),
  };
  await revokeSession(request);
  await store.db.batch([
    store.db.prepare('INSERT INTO system_state(key,value_json,updated_at) VALUES(?,?,?)')
      .bind('session:' + await sha256(token), JSON.stringify(signIn), at),
  ]);
  return loginRedirect({ origin, cookies: [sessionCookie(token, 86400, 'Lax'), clearConfirmCookie()] });
}
