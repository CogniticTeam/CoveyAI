import { createHash } from 'node:crypto';

const digest = token => createHash('sha256').update(token).digest('hex');

/** The same Covey account on the same service keeps one ChatGPT connection across sign-ins. */
export function codexOwnerFor(origin, accountId) {
  if (typeof origin !== 'string' || !origin) return null;
  if (!(Number.isSafeInteger(accountId) || (typeof accountId === 'string' && /^[\w-]{1,128}$/.test(accountId)))) return null;
  return `${origin.replace(/\/+$/, '')}|account:${accountId}`;
}

/**
 * Ties the ChatGPT subscription connection to the signed-in Covey account.
 *
 * Signing out (or a session that the server ends) only locks the connection; it is deleted only
 * when the user disconnects it or clears local data. Another Covey account on the same device
 * never sees it. The confirmed owner of a sign-in token is cached (as a token digest, never the
 * token) so a restart restores the connection without waiting for the network.
 *
 * @param {{ setOwner: (value: string | null | Promise<string | null>) => unknown,
 *           readCache: () => ({ token?: string, owner?: string } | null),
 *           writeCache: (value: { token: string, owner: string } | null) => void }} options
 */
export function createCodexAccountLink({ setOwner, readCache, writeCache }) {
  let current, waiting = null;
  const settle = value => {
    const pending = waiting;
    waiting = null;
    pending?.resolve(value);
  };
  return {
    tokenChanged(token) {
      if (token === current) return;
      current = token || null;
      settle(null);
      if (!current) { writeCache(null); setOwner(null); return; }
      let cached = null;
      try { cached = readCache(); } catch { /* An unreadable cache only means waiting for /auth/me. */ }
      if (cached?.token === digest(current) && typeof cached.owner === 'string' && cached.owner) { setOwner(cached.owner); return; }
      let resolve;
      const promise = new Promise(done => { resolve = done; });
      waiting = { token: current, resolve };
      setOwner(promise);
    },
    verified(token, owner) {
      if (!token || token !== current || !owner) return;
      try { writeCache({ token: digest(token), owner }); } catch { /* The connection still works this session. */ }
      if (waiting?.token === token) settle(owner);
      else setOwner(owner);
    },
    /** /auth/me could not confirm the token (offline, expired): stop waiting, keep any cached owner. */
    unverified(token) {
      if (waiting?.token === token) settle(null);
    },
  };
}
