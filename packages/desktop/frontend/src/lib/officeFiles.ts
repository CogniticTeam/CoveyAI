import { client } from '@/api/client';
import type { ToolCallWithResult } from '@/components/chat/tool-renderers/types';

/** Word, Excel and PowerPoint files the assistant made or changed (core tools/office.js). */
export type OfficeKind = 'docx' | 'xlsx' | 'pptx';
export interface OfficeFile {
	/** The tool call that last saved it; the preview is looked up by this, never by path. */
	callId: string;
	path: string;
	name: string;
	kind: OfficeKind;
	bytes: number;
	count?: number;
	state: 'created' | 'updated' | 'copied';
}

const KINDS = new Set(['docx', 'xlsx', 'pptx']);

/** One entry per file, in the order they first appeared, each with its latest state. */
export function collectOfficeFiles(calls: ToolCallWithResult[]): OfficeFile[] {
	const files = new Map<string, OfficeFile>();
	for (const { call, result } of calls) {
		const file = result?.state === 'success' ? (result.metadata?.office_file as Partial<OfficeFile> | undefined) : undefined;
		if (!file || typeof file.path !== 'string' || typeof file.name !== 'string' || !KINDS.has(String(file.kind))) continue;
		const known = files.get(file.path);
		files.set(file.path, { ...(file as OfficeFile), bytes: Number(file.bytes) || 0, state: known?.state === 'created' ? 'created' : (file.state ?? 'created'), callId: call.id });
	}
	return [...files.values()];
}

export type OfficeAction = 'open' | 'reveal' | 'save-as';
type OfficeActionResult = { status: 'ok' | 'canceled' | 'missing' | 'failed' | 'denied'; name?: string };
interface OfficeBridge { platform?: string; officeFile?: (action: OfficeAction, path: string) => Promise<OfficeActionResult> }

const bridge = () => (window as unknown as { toraWindow?: OfficeBridge }).toraWindow;
/** False in a browser, which has no way to open a file on this computer. */
export const canOpenOfficeFiles = () => typeof bridge()?.officeFile === 'function';
export const officePlatform = () => bridge()?.platform ?? '';
export const officeAction = async (action: OfficeAction, path: string): Promise<OfficeActionResult> => {
	try { return (await bridge()?.officeFile?.(action, path)) ?? { status: 'failed' }; } catch { return { status: 'failed' }; }
};

export interface OfficeChart { type: string; title: string; categories: string[]; series: { name: string; values: (number | null)[]; format?: string; line?: boolean }[]; colors: string[] }
export interface OfficeRun { text: string; size: number; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; color?: string; code?: boolean; link?: boolean }
export type WordBlock =
	| { type: 'paragraph'; runs: OfficeRun[]; align: 'left' | 'center' | 'right'; heading?: number; list?: { text: string; level: number; indent: number }; before: number; after: number; line: number; indent: number; first: number; fill?: string; rule?: boolean }
	| { type: 'table'; widths: number[]; rows: { blocks: WordBlock[]; span?: number; fill?: string; merged?: boolean }[][] }
	| { type: 'image'; width: number; height: number; src: string | null; alt: string }
	| { type: 'chart'; width: number; height: number; chart: OfficeChart | null }
	| { type: 'pagebreak' };
export interface WordPreviewData { kind: 'docx'; page: { width: number; height: number; left: number; right: number; top: number; bottom: number }; blocks: WordBlock[]; truncated: boolean }

export interface SheetLook { bold?: boolean; italic?: boolean; color?: string; size: number; fill?: string | null; align?: string; wrap?: boolean; top?: string }
export type SheetCell = { text?: string; style?: number; number?: boolean; error?: boolean; formula?: string; merge?: { rows: number; columns: number }; merged?: boolean } | null;
export interface ExcelPreviewData { kind: 'xlsx'; looks: SheetLook[]; sheets: { name: string; widths: number[]; rows: { height: number; cells: SheetCell[] }[]; charts: OfficeChart[]; total: { rows: number; columns: number } }[] }

export interface SlidePara { level: number; align: string; runs: OfficeRun[]; spacing: number; before: number; indent: number; hang: number; size: number; bullet?: string }
export interface SlideItem {
	id: number; x: number; y: number; w: number; h: number; kind: 'shape' | 'line' | 'image' | 'chart' | 'table' | 'other'; rotate?: number; shape?: string; fill?: string | null; line?: string | null; lineWidth?: number;
	paras?: SlidePara[]; inset?: number[]; anchor?: string; wrap?: boolean; src?: string | null; alt?: string; crop?: number[]; chart?: OfficeChart | null; text?: string;
	table?: { widths: number[]; rows: { height: number; cells: { paras: SlidePara[]; fill?: string | null; span?: number; rowSpan?: number; merged?: boolean }[] }[] };
}
export interface SlidePreviewData { kind: 'pptx'; width: number; height: number; slides: { background: string; items: SlideItem[]; notes: string }[]; total: number }
export type OfficePreview = WordPreviewData | ExcelPreviewData | SlidePreviewData;

export const officePreview = (sessionId: string, callId: string, signal?: AbortSignal) =>
	client.get<OfficePreview>(`/sessions/${sessionId}/office/${encodeURIComponent(callId)}`, undefined, { silent: true, signal });

export function fileSize(bytes: number): string {
	return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
