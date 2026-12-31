import i18n from '@/i18n';

const HAN = /\p{Script=Han}/u;
/** Letters that only Simplified Chinese has: such an error is not shown in a Traditional Chinese interface. */
const SIMPLIFIED = /[这们个为与对说还没开关闭无连网络请录额权响应试错误时间设务图档读写过发现选择输删项数内页户号动态启单传载链词种类别结构缩损坏]/;

/** What went wrong with a model, by words the core uses. The texts are those of a failed reply (`messageBubble.error`). */
const REASONS: [RegExp, string][] = [
	[/无法连接|网络|连不上|超时|ECONN\w+|ETIMEDOUT|ENOTFOUND/, 'connection'],
	[/\b429\b|限流|额度|过于频繁|请求太多/, 'rate_limit'],
	[/\b401\b|api ?key|登录/i, 'authentication'],
	[/\b403\b|权限/, 'permission'],
	[/\b4\d\d\b|不支持|上下文长度/, 'invalid_request'],
	[/\b5\d\d\b|模型|响应|回复/, 'upstream'],
];

/** Problems with a file the person added, by the words of core/src/attachments.js and the web chat's own reader. */
const FILE_PROBLEMS: [RegExp, string][] = [
	[/密码保护/, 'attachments.problem.password'],
	[/无法打开这个 PDF|读取 PDF 失败/, 'attachments.problem.pdf'],
	[/没能从这个 PDF/, 'attachments.problem.pdfText'],
	[/图片里没有识别到文字|没能从这张图片/, 'attachments.problem.imageText'],
	[/文件是空的/, 'attachments.problem.empty'],
	[/(?:文件|图片|文档内容).{0,4}(?:超过|过大)/, 'serviceError.tooLarge'],
	[/损坏|不是有效的 (?:Office|Excel|Word|PPT)|无法打开这张图片|按 UTF-8 文本读取|不支持(?:这种文件类型|的压缩方式)|没有可读取的|文档里没有文字/, 'serviceError.fileUnreadable'],
];

/** The part a provider wrote itself, such as "prompt is too long: 210000 tokens". */
const foreignPart = (text: string): string => text.split(/[：；（）。\n]/)
	.map(part => part.trim()).filter(part => !HAN.test(part) && (part.match(/[A-Za-z]{2,}/g)?.length ?? 0) >= 3)
	.sort((a, b) => b.length - a.length)[0] ?? '';

/**
 * The core words its errors in Chinese. In a Chinese interface they are shown as they are; in any other the reader gets
 * a sentence in the interface language, with what the provider said in its own words.
 */
export function plainError(message: string, about: 'model' | 'action' = 'action'): string {
	if (i18n.language === 'zh' || !HAN.test(message)) return message;
	const file = about === 'action' && FILE_PROBLEMS.find(([pattern]) => pattern.test(message))?.[1];
	if (file) return i18n.t(file);
	if (/^zh/i.test(i18n.language) && !SIMPLIFIED.test(message)) return message;
	const reason = about === 'model' ? `messageBubble.error.${REASONS.find(([pattern]) => pattern.test(message))?.[1] ?? 'internal'}` : 'common.error';
	const said = foreignPart(message);
	return said ? `${i18n.t(reason)} (${said})` : i18n.t(reason);
}
