// Ties a sign-in to this computer. Right after sign-in the desktop registers a key with the account service and from
// then on signs its requests (DPoP, RFC 9449; the server side is shield/signing.mjs). A session token copied from this
// computer is then of no use elsewhere, and a recorded request cannot be sent again.
//
// The private key is created here, kept with the system's encrypted storage and never leaves the main process.
// Against a server that does not know the feature nothing changes: registration fails and no header is sent.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const encode = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
const bearer = headers => { for (const [name, value] of headers) if (name.toLowerCase() === 'authorization') return /^Bearer (\S+)$/.exec(value)?.[1] ?? ''; return ''; };
const entries = headers => headers instanceof Headers ? [...headers] : Array.isArray(headers) ? headers : Object.entries(headers ?? {});

/** `read`/`write` store the key as text and must encrypt it; without them (no system encryption) requests stay unsigned. */
export function createRequestSigner({ origin, read, write, fetcher, now = Date.now }) {
  let key = null, active = '', pending = null, skew = 0;

  function loadKey() {
    if (key) return key;
    let secret = null;
    try { const saved = read(); if (saved) secret = createPrivateKey({ key: JSON.parse(saved), format: 'jwk' }); } catch { /* unreadable: a new key is made, and the next sign-in registers it */ }
    if (!secret) {
      secret = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
      write(JSON.stringify(secret.export({ format: 'jwk' })));
    }
    const { kty, crv, x, y } = createPublicKey(secret).export({ format: 'jwk' });
    key = { secret, jwk: { kty, crv, x, y } };
    return key;
  }
  function proof(method, url, token) {
    const { secret, jwk } = loadKey(), target = new URL(url);
    const text = encode({ typ: 'dpop+jwt', alg: 'ES256', jwk }) + '.' + encode({ jti: randomUUID(), htm: method.toUpperCase(), htu: target.origin + target.pathname, iat: Math.floor((now() + skew) / 1000), ath: createHash('sha256').update(token).digest('base64url') });
    return text + '.' + sign('sha256', Buffer.from(text), { key: secret, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  }
  async function register(token) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const url = origin + '/auth/session-key', response = await fetcher(url, { method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', DPoP: proof('POST', url, token) }, body: '{"client":"desktop"}' });
      if (response.ok) return (await response.json())?.bound === true;
      const body = await response.json().catch(() => null), server = Date.parse(response.headers.get('date') || '');
      // A wrong clock on this computer: go by the server's time and try once more.
      if (body?.reason !== 'proof-expired' || !Number.isFinite(server) || attempt) return false;
      skew = server - now();
    }
    return false;
  }
  return {
    /** Registers this sign-in. Safe to call often. */
    async enroll(token) {
      if (!token || !read || !write) { active = ''; return false; }
      if (token === active) return true;
      if (pending?.token === token) return pending.promise;
      active = '';
      const promise = register(token).catch(() => false).then(bound => { if (pending?.promise === promise) { pending = null; if (bound) active = token; } return bound; });
      pending = { token, promise };
      return promise;
    },
    /** The header for one request, or nothing when it is not a signed-in request to the account service. */
    headerFor(method, url, headers) {
      try {
        const token = active && new URL(url).origin === origin ? bearer(entries(headers)) : '';
        return token && token === active ? { DPoP: proof(method || 'GET', url, token) } : {};
      } catch { return {}; }
    },
    /** A fetch that signs. */
    wrap(next) {
      return (url, init = {}) => {
        const extra = typeof url === 'string' || url instanceof URL ? this.headerFor(init.method, String(url), init.headers) : {};
        return extra.DPoP ? next(url, { ...init, headers: { ...Object.fromEntries(entries(init.headers)), ...extra } }) : next(url, init);
      };
    },
  };
}
