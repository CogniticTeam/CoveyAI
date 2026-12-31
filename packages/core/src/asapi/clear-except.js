import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Empties a folder whose entries are named after conversations, except those in `kept`. */
export function clearExcept(dir, kept) {
  if (!kept?.size) return rmSync(dir, { recursive: true, force: true });
  let names = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) if (!kept.has(name.split('.')[0])) rmSync(join(dir, name), { recursive: true, force: true });
}
