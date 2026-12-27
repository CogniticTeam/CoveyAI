// Pictures a tool returns are sent again with every following request. One large screenshot makes each of them slow,
// and several make the service refuse the whole conversation, which ends the task for good (real run, 2026-12-26: two
// screenshots, 5 MB per request). So a large one is made smaller before it enters the history.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Small enough to send many times, large enough to read text in a screenshot. */
export const FIT_BYTES = 1024 * 1024;
export const FIT_SIDE = 1600;
/** Above this nothing is sent when it cannot be made smaller. */
const REFUSE_BYTES = 3 * 1024 * 1024;

let resize = null;
/** @param {((bytes: Buffer, side: number) => Buffer | Promise<Buffer>) | null} fn returns a JPEG; the desktop app supplies it */
export function setImageResizer(fn) { resize = typeof fn === 'function' ? fn : null; }

async function withSips(bytes, side) {
  const folder = await mkdtemp(join(tmpdir(), 'covey-image-'));
  try {
    const from = join(folder, 'in'), to = join(folder, 'out.jpg');
    await writeFile(from, bytes, { mode: 0o600 });
    await new Promise((done, fail) => execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-Z', String(side), from, '--out', to], { timeout: 15000 }, error => (error ? fail(error) : done())));
    return await readFile(to);
  } finally { await rm(folder, { recursive: true, force: true }); }
}

/** @returns {Promise<{image: object|null, note: string}>} */
export async function fitToolImage(image) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(image?.data_url ?? '');
  if (!match) return { image, note: '' };
  const size = Math.floor(match[2].length * 0.75);
  if (size <= FIT_BYTES) return { image, note: '' };
  const bytes = Buffer.from(match[2], 'base64');
  for (const side of [FIT_SIDE, 1000]) {
    let small = null;
    try { small = resize ? await resize(bytes, side) : process.platform === 'darwin' ? await withSips(bytes, side) : null; } catch { /* tried below or refused */ }
    if (small?.length && small.length <= FIT_BYTES) {
      return { image: { ...image, media_type: 'image/jpeg', data_url: `data:image/jpeg;base64,${Buffer.from(small).toString('base64')}` },
        note: `（图片原有 ${(size / 1048576).toFixed(1)} MB，已缩小到最长边 ${side} 以内再查看。要看细节，请先裁出那一部分。）` };
    }
  }
  return size <= REFUSE_BYTES ? { image, note: '' }
    : { image: null, note: `（图片有 ${(size / 1048576).toFixed(1)} MB，太大，没有附上。请先缩小或裁剪再看。）` };
}
