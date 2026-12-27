// 读懂市场技能的 SKILL.md：开头的说明、许可证，以及去掉看不见的字符。
import { HubError } from './hub-error.js';

/** 一份 SKILL.md 的上限，与从本地文件夹导入一致。 */
const MAX_CHARS = 200_000;

/**
 * 去掉读者看不见、模型却读得到的字符：Unicode 标签区、方向控制符、空字符。
 * 它们在正常的说明里没有用处，常被用来藏指令。
 */
export const visibleText = (text) => String(text ?? '').replace(/[\u{E0000}-\u{E007F}\u202A-\u202E\u2066-\u2069\0]/gu, '');

/** 技能正文；空的或过长的直接报错，不装一个没有内容的技能。 */
export function skillBody(text, source) {
	const body = visibleText(text).replace(/^\uFEFF/, '');
	if (!body.trim()) throw new HubError(`${source} 没有提供 SKILL.md`, { status: 502, code: 'skill_empty' });
	if (body.length > MAX_CHARS) throw new HubError(`${source} 的 SKILL.md 过长`, { status: 502, code: 'skill_too_large' });
	return body;
}

/** 开头 `---` 之间的顶层字段。只认单行、引号和 `>`、`|` 多行文本，够读名称、描述、许可证。 */
export function readFrontmatter(markdown) {
	const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(String(markdown ?? ''))?.[1];
	const fields = {};
	if (!head) return fields;
	let key = null;
	for (const line of head.split(/\r?\n/)) {
		const field = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
		if (field) {
			key = field[1].toLowerCase();
			fields[key] = /^[>|][+-]?\d*$/.test(field[2].trim()) ? '' : field[2].trim();
		} else if (key && /^\s+\S/.test(line)) {
			fields[key] = `${fields[key]} ${line.trim()}`.trim();
		}
	}
	for (const [name, value] of Object.entries(fields)) {
		const quoted = /^(["'])([\s\S]*)\1$/.exec(value);
		if (quoted) fields[name] = quoted[1] === '"' ? quoted[2].replace(/\\(["\\])/g, '$1') : quoted[2].replaceAll("''", "'");
	}
	return fields;
}

/** 许可证文件的开头 → 名称。认不出就返回 null。 */
export function nameLicense(text) {
	const head = String(text ?? '').slice(0, 4000);
	if (/Apache License\s+Version 2\.0/i.test(head)) return 'Apache-2.0';
	if (/\bMIT No Attribution\b/i.test(head)) return 'MIT-0';
	if (/\bMIT License\b|Permission is hereby granted, free of charge/i.test(head)) return 'MIT';
	if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(head)) return 'AGPL-3.0';
	if (/GNU GENERAL PUBLIC LICENSE/i.test(head)) return 'GPL';
	if (/Creative Commons/i.test(head)) return 'Creative Commons';
	if (/All rights reserved/i.test(head)) return 'All rights reserved';
	return null;
}

/** 声明的许可证；只写了“见 LICENSE.txt”时读那份文件。`readFile` 失败不影响技能本身。 */
export async function findLicense(declared, readFile) {
	const text = String(declared ?? '').trim();
	if (text && !/\bLICEN[SC]E\.\w+|\bLICEN[SC]E file/i.test(text)) return text.slice(0, 80);
	if (typeof readFile === 'function') {
		try { const name = nameLicense(await readFile()); if (name) return name; } catch { /* 读不到就只显示原文 */ }
	}
	return text ? text.slice(0, 80) : null;
}
