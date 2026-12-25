/** 首屏要用到的字体：界面语言对应的常用字，加上英文与数字。 */
const WEIGHTS = [400, 500, 600];

/**
 * 首屏渲染前等本地字体就位，避免文字先以系统字体出现再跳变。
 * 加载层此时仍在显示；读取失败或超时就直接用回退字体，不阻塞启动。
 */
export async function uiFontsReady(language: string, timeoutMs = 1000): Promise<void> {
	if (typeof document === 'undefined' || !document.fonts) return;
	const region = /^zh-(?:TW|HK)/i.test(language) ? 'TC' : 'SC';
	const loads = WEIGHTS.flatMap(weight => [
		document.fonts.load(`${weight} 14px "Covey Sans"`, 'A'),
		...(language.startsWith('zh') ? [document.fonts.load(`${weight} 14px "Covey Han ${region}"`, '文')] : []),
	]);
	let timer = 0;
	await Promise.race([
		Promise.allSettled(loads),
		new Promise<void>(resolve => { timer = window.setTimeout(resolve, timeoutMs); }),
	]);
	window.clearTimeout(timer);
}
