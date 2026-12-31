// What the quick ask window can add to a question: the text selected in the app underneath, or a picture of the screen.
// Nothing here runs by itself; each is the answer to a press of its button.
//
// On macOS both go through Covey Computer Use, which holds Accessibility and Screen Recording, so Covey itself needs
// neither. On Windows and Linux a picture needs no permission, and reading another app's selection is not offered:
// without a native part it could only be guessed at.
const MAX_PICTURE_SIDE = 2560;
const JPEG_QUALITY = 82;
const PERMISSION_CODES = new Set(['accessibility-permission', 'screen-permission']);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Size of the picture for a screen of this size and density. */
export function pictureSize({ width, height }, scaleFactor = 1) {
  const scale = Math.min(scaleFactor, MAX_PICTURE_SIDE / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * @param {object} deps
 * @param {() => object|null} deps.helper   client of Covey Computer Use (macOS)
 * @param {object} deps.access              computer-access.js
 * @param {{ display(): object, unseen(task: Function): Promise<any>, away(task: Function): Promise<any> }} deps.window
 * @param {(size: {width: number, height: number}) => Promise<object[]>} deps.getScreens  desktopCapturer sources
 */
export function createQuickAskContext({ helper, access, window, getScreens, platform = process.platform, log = console }) {
  const mac = platform === 'darwin';

  /** Whether the helper may do this. A permission given a moment ago can need the helper started again, which refresh() does. */
  async function allowed(id) {
    if ((await helper().refreshStatus())?.[id]) return true;
    const step = (await access.refresh({ force: true })).steps.find(item => item.id === id);
    if (step?.state === 'granted') return true;
    if (step?.state !== 'restarting') return false;
    await wait(600);
    return (await helper().refreshStatus())?.[id] === true;
  }

  async function attempt(what, task) {
    try { return await task(); }
    catch (error) {
      if (PERMISSION_CODES.has(error?.code)) return { status: 'permission' };
      log.warn?.(`[quick-ask] ${what} failed:`, error?.code || error?.message || error);
      return { status: 'failed' };
    }
  }

  return {
    offers: () => ({ selection: mac && !!helper(), screenshot: !mac || !!helper() }),

    /** @returns {Promise<{status: 'ok', text: string, app: string} | {status: 'none'|'permission'|'failed', app?: string}>} */
    selection: () => attempt('Reading the selection', async () => {
      if (!mac || !helper()) return { status: 'failed' };
      if (!await allowed('accessibility')) return { status: 'permission' };
      const read = () => helper().call('selection', {}, { timeoutMs: 5000 });
      let result = await read();
      // Some apps only say what is selected while they have the keyboard, and browsers start describing their pages
      // when they are first asked, so a second look is worth it.
      if (!result?.text) result = await window.away(read);
      return result?.text ? { status: 'ok', text: result.text, app: result.app || '' } : { status: 'none', app: result?.app || '' };
    }),

    /** @returns {Promise<{status: 'ok', data: string, mediaType: string} | {status: 'permission'|'failed'}>} data is base64. */
    screenshot: () => attempt('The screenshot', async () => {
      const display = window.display(), size = pictureSize(display.bounds, display.scaleFactor);
      if (!mac) {
        const sources = await window.unseen(() => getScreens(size));
        const source = sources.find(item => String(item.display_id) === String(display.id)) ?? (sources.length === 1 ? sources[0] : null);
        if (!source || source.thumbnail.isEmpty()) return { status: 'failed' };
        return { status: 'ok', data: source.thumbnail.toJPEG(JPEG_QUALITY).toString('base64'), mediaType: 'image/jpeg' };
      }
      if (!helper()) return { status: 'failed' };
      if (!await allowed('screen')) return { status: 'permission' };
      const { x, y, width, height } = display.bounds;
      const picture = await window.unseen(() => helper().call('screenshot', { rect: { x, y, w: width, h: height }, ...size, quality: JPEG_QUALITY }));
      return { status: 'ok', data: picture.data, mediaType: 'image/jpeg' };
    }),
  };
}
