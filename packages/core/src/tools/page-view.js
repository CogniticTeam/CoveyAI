// PageView: lets the model see a page it made.
//
// Without it the model has no way to look, and goes hunting for a browser, a screenshot program or a compiler to
// write one (real run, 2026-12-26: 36 of 46 requests, until an oversized screenshot broke the task).
//
// It draws the page out of sight and hands back a picture, the page's errors and whether anything runs off the
// side. It is not the built-in browser: nothing opens in front of the person, there are no sign-ins, and only pages
// from this workspace or a development server on this computer can be shown. The desktop app supplies the renderer;
// where there is none, the tool is not offered.
import { checkPreviewUrl, startHtmlPreview } from '../web-preview.js';
import { toolFailure } from './registry.js';

export const PAGE_SIZES = { desktop: { width: 1280, height: 800 }, mobile: { width: 390, height: 844 } };
const MAX_LINES = 20;

let render = null;
/** @param {((request: {url, width, height, run, signal}) => Promise<{title, errors, contentWidth, contentHeight, value?, image?}>) | null} fn */
export function setPageRenderer(fn) { render = typeof fn === 'function' ? fn : null; }
export const hasPageRenderer = () => render !== null;

const short = (value, limit = 300) => { const text = String(value).replace(/\s+/g, ' ').trim(); return text.length > limit ? `${text.slice(0, limit)}…` : text; };

export const pageViewTool = {
  name: 'PageView',
  description: '看自己做的网页的实际效果：在后台打开页面，返回截图、脚本报错和是否横向超出。做完或改完网页后用它检查，不要另找浏览器或截图程序。path 是工作目录里的 HTML；框架项目先用 Bash 启动开发服务器，再传本机 url。run 可以先执行一段脚本再截图，如填表、点按钮，并返回它的结果。主要功能正常、没有明显的显示问题就收尾，不要为细小的间距反复修改。',
  parameters: { type: 'object', properties: {
    path: { type: 'string', description: 'HTML 文件，如 index.html' },
    url: { type: 'string', description: '本机开发服务器地址，如 http://127.0.0.1:5173/' },
    size: { type: 'string', enum: Object.keys(PAGE_SIZES), description: '默认 desktop；手机效果用 mobile' },
    run: { type: 'string', description: '截图前在页面里执行的脚本，可用 return 返回要核对的值' },
  } },
  async execute({ path, url, size = 'desktop', run = '' }, ctx = {}, options) {
    if (!render) return toolFailure(options, 'unavailable', '这里不能查看网页效果。请用脚本核对计算和结构，并告诉用户页面外观没有看过。', { retryable: false });
    let address;
    try { address = url ? await checkPreviewUrl(url) : (await startHtmlPreview(path || 'index.html', { cwd: ctx.cwd, allowedRoots: ctx.cfg?.allowedRoots })).url; }
    catch (error) { return toolFailure(options, 'not-ready', `打不开页面：${error.message}`); }
    let page;
    try { page = await render({ url: address, ...PAGE_SIZES[size], run: String(run), signal: ctx.signal ?? null }); }
    catch (error) { return toolFailure(options, ctx.signal?.aborted ? 'aborted' : 'render-failed', `页面没有显示出来：${short(error.message)}`); }
    const { width } = PAGE_SIZES[size], errors = [...new Set((page.errors ?? []).map(line => short(line)))];
    const lines = [
      `${short(page.title || '（没有标题）', 80)} · ${size === 'mobile' ? '手机' : '桌面'} ${width} 宽，页面全高 ${page.contentHeight}`,
      errors.length ? `报错 ${errors.length} 条：\n${errors.slice(0, MAX_LINES).map(line => `- ${line}`).join('\n')}` : '没有报错。',
      ...(page.contentWidth > width + 1 ? [`内容宽 ${page.contentWidth}，超出屏幕，会出现横向滚动。`] : []),
      ...(run ? [`脚本结果：${short(page.value ?? '（没有返回值）', 2000)}`] : []),
      ctx.vision === true && page.image ? '（截图已附上，是当前这一屏；要看下面的部分，用 run 滚动后再截）' : '当前模型不能看图，只有以上文字。',
    ];
    return { text: lines.join('\n'), ...(ctx.vision === true && page.image ? { image: page.image } : {}) };
  },
};
