export type ReleaseNotes = {
	version: string;
	title?: string;
	notes: string;
	url: string;
	status: 'loading' | 'ready' | 'empty' | 'error';
};
export type ReleaseNotesBridge = {
	getReleaseNotes?: (version?: string) => Promise<ReleaseNotes | null>;
	getInstalledReleaseNotes?: () => Promise<ReleaseNotes | null>;
	acknowledgeReleaseNotes?: (version: string) => Promise<unknown>;
	openReleaseNotes?: (version: string) => Promise<unknown>;
};
export const releaseNotesBridge = () => (window as unknown as { toraWindow?: ReleaseNotesBridge }).toraWindow;

const ENGLISH_HEADING = /^#{1,3}\s*English\s*$/im;
const CHINESE_HEADING = /^#{1,3}\s*(?:简体中文|中文|繁體中文|Chinese)\s*$/im;

/**
 * Release notes are written once with a Chinese section and an "## English" section.
 * Show only the part that matches the interface language, without the language links
 * or the top-level title (the update page already names the version).
 */
export function localizeReleaseNotes(text: string, language: string): string {
	const english = !/^zh|^lzh/i.test(language || '');
	const split = ENGLISH_HEADING.exec(text);
	let part = text;
	if (split) {
		const before = text.slice(0, split.index), after = text.slice(split.index + split[0].length);
		const chosen = english ? after : before;
		if (chosen.trim()) part = chosen;
	}
	return part
		.split('\n')
		.filter(line => !/^\s*\[[^\]]+\]\(#[^)]*\)(?:\s*[·|•]\s*\[[^\]]+\]\(#[^)]*\))*\s*$/.test(line))
		.filter(line => !/^#\s+\S/.test(line) && !CHINESE_HEADING.test(line))
		.join('\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}
