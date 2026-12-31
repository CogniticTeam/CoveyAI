export const DEFAULT_TORA_SERVICE = 'https://api.cogniticteam.com';
export const TORA_REGIONS = Object.freeze({
  china: 'https://api.cogniticteam.com.cn',
  global: DEFAULT_TORA_SERVICE,
});

export async function detectCoveyCountry(fetcher = fetch) {
  async function lookup(origin) {
    const response = await fetcher(origin + '/geo', {
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(2800),
    });
    if (!response.ok) throw Error('Region endpoint unavailable');
    const { country } = await response.json();
    if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country) || ['XX', 'ZZ'].includes(country)) {
      throw Error('Network region unavailable');
    }
    return country;
  }
  try { return await lookup(DEFAULT_TORA_SERVICE); }
  catch {
    try { return await Promise.any([lookup(TORA_REGIONS.china), lookup('https://geo.ohfun.online')]); }
    catch { return null; }
  }
}

/** Runs before any account state or network client is loaded. */
export async function approveCoveyRegion({ detect, state, save, prompt, closed = async () => false }) {
  let country = await detect();
  while (!country) {
    if (await prompt('unverified') !== 0) return null;
    country = await detect();
  }

  if (country === 'CN') {
    // Where Covey is closed there is no connection to improve; the window says so itself.
    if (state.hideCloudflareNotice !== true && !await closed() && await prompt('cloudflareNotice') === 1) {
      state.hideCloudflareNotice = true;
      save(state);
    }
  }
  // The agreement leaves mainland China out: Covey is not offered there, and region-access.js says so. An answer given to
  // the former agreement for the mainland stays in the file as acceptedMainlandTransfer; nothing reads it.
  if (!['SG', 'CN'].includes(country) && state.acceptedGlobalTransfer !== true) {
    if (await prompt('globalTransfer') !== 0) return null;
    state.acceptedGlobalTransfer = true;
    save(state);
  }
  const edition = country === 'CN' ? 'china' : 'global';
  return { edition, origin: TORA_REGIONS[edition] };
}
