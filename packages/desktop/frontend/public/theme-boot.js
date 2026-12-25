// Applied before the first paint, so the theme never flashes.
// Respects an explicit user choice stored at `tora.theme`
// by useTheme(); falls back to OS preference otherwise.
// 另承担「加载页」职责：原生窗口背景由主进程按主题着色，这里在
// 任何 CSS/React 就绪之前 (1) 给 <html> 写死同款底色兜底 CSS 加载窗口期，
// (2) 通过 toraWindow.reportTheme 把实际深浅上报主进程纠正窗口背景
// （preload 先于页面脚本执行，桥此时必然就位）。
//
// 注意：本文件必须保持为「外部脚本」经 <script src> 引入——主进程在
// session 层注入的 CSP 为 script-src 'self'，内联脚本会被静默拦截
// （pre-paint 不执行 → 深色模式下加载页闪白）。
const KEY = 'tora.theme';
const MOTION_MODE_KEY = 'tora.motion.mode';
const MOTION_PAGE_KEY = 'tora.motion.page';
const MOTION_CHANGED_EVENT = 'tora:motion-changed';
const readStored = (key) => {
	try { return localStorage.getItem(key); } catch { return null; }
};
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const applyTheme = () => {
	const stored = readStored(KEY);
	let useDark;
	if (stored === 'dark') useDark = true;
	else if (stored === 'light') useDark = false;
	else useDark = darkQuery.matches;
	document.documentElement.classList.toggle('dark', useDark);
	// CSS 文件加载前的底色兜底（值与 index.css 的 --bg 一致）。
	document.documentElement.style.background = useDark ? '#151515' : '#f7f7f7';
	// CSS 就位前让原生控件/滚动条也走对应配色。
	document.documentElement.style.colorScheme = useDark ? 'dark' : 'light';
	// 纠正主进程建窗时的猜测（跟系统），并让主进程记住本次主题。
	window.toraWindow?.reportTheme?.(useDark);
};
// 主题页（自定义壁纸、自定义字体）和多模型议会已移除：清掉旧版本留下的偏好，用户没有入口再改它们。
const RETIRED_PREFERENCES = ['tora.background', 'tora.background.custom', 'tora.theme.font', 'covey:council:draft:v1'];
const clearRetiredPreferences = () => {
	for (const key of RETIRED_PREFERENCES) {
		try { localStorage.removeItem(key); } catch { /* 存储不可用时没有可清理的偏好 */ }
	}
};
const applyMotion = () => {
	const saved = readStored(MOTION_MODE_KEY);
	const mode = ['off', 'gentle', 'standard', 'fast'].includes(saved) ? saved : 'system';
	const effective = reducedMotionQuery.matches || mode === 'off' ? 'off' : mode === 'system' ? 'standard' : mode;
	const pageEnabled = effective !== 'off' && readStored(MOTION_PAGE_KEY) !== '0';
	// 按下变色的过渡时长；点击不做缩放或位移。
	const clickDuration = { off: '0ms', gentle: '170ms', standard: '120ms', fast: '80ms' };
	const root = document.documentElement;
	root.dataset.motion = effective;
	root.dataset.motionPage = pageEnabled ? 'on' : 'off';
	root.style.setProperty('--tora-click-duration', clickDuration[effective]);
};
clearRetiredPreferences();
applyTheme();
applyMotion();
darkQuery.addEventListener('change', applyTheme);
reducedMotionQuery.addEventListener('change', applyMotion);
window.addEventListener(MOTION_CHANGED_EVENT, applyMotion);
window.addEventListener('storage', (event) => {
	if (event.key === KEY) applyTheme();
	if ([MOTION_MODE_KEY, MOTION_PAGE_KEY].includes(event.key)) applyMotion();
});

