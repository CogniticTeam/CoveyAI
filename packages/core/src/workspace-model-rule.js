/** Official models offered in a Desktop mode: Claude only in Covey, everything else in both. */
export const officialModelAllowedIn = (mode, id) => mode === 'covey' || !/^claude-/i.test(String(id ?? ''));
