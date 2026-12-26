/**
 * Display-only masking of credentials in the chat. The conversation itself is never changed: what the
 * model gets, what is saved and what is synced stay as written.
 *
 * A scope is one message or card. Text inside it goes through useMaskedText(); when something was
 * hidden, the scope can offer one "show" button, and it hides everything again once the reader leaves.
 */
import type { ToolCallBlock, ToolResultBlock } from '@agentscope-ai/agentscope/message';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';

import { findSecrets, MASK, maskDeep, maskSecrets, maskStreaming, maskValue } from '../../../../core/src/secret-text.js';

interface SecretScope {
	revealed: boolean;
	/** Shown at least once: text replaced by a toggle appears at once instead of flowing in again. */
	settled: boolean;
	report: (id: string, found: boolean) => void;
}

export const SecretScopeContext = createContext<SecretScope>({ revealed: false, settled: false, report: () => {} });

/** Grace period after the pointer or focus leaves, so a short slip does not hide the text mid-read. */
const LEAVE_MS = 2000;
/** Only one place shows its credentials at a time. */
let hideCurrent: (() => void) | null = null;

export function useSecretScope() {
	const [open, setOpen] = useState(false);
	const [settled, setSettled] = useState(false);
	const [found, setFound] = useState(false);
	const reports = useRef(new Set<string>());
	const timer = useRef(0);
	const report = useCallback((id: string, has: boolean) => {
		if (has) reports.current.add(id); else reports.current.delete(id);
		setFound(reports.current.size > 0);
	}, []);
	const hide = useCallback(() => { window.clearTimeout(timer.current); setOpen(false); }, []);
	const revealed = open && found;

	useEffect(() => {
		if (!revealed) return;
		if (hideCurrent !== hide) hideCurrent?.();
		hideCurrent = hide;
		window.addEventListener('blur', hide);
		return () => {
			window.removeEventListener('blur', hide);
			window.clearTimeout(timer.current);
			if (hideCurrent === hide) hideCurrent = null;
		};
	}, [revealed, hide]);
	// Everything that held a credential was folded away: start hidden when it comes back.
	useEffect(() => { if (open && !found) setOpen(false); }, [open, found]);

	const leave = () => {
		if (!revealed) return;
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(hide, LEAVE_MS);
	};
	const stay = () => window.clearTimeout(timer.current);
	return {
		scope: useMemo(() => ({ revealed, settled, report }), [revealed, settled, report]),
		found,
		revealed,
		toggle: () => { setSettled(true); if (revealed) hide(); else setOpen(true); },
		/** For the element that holds the scope's text and its button. */
		areaProps: {
			onPointerEnter: stay,
			onPointerLeave: leave,
			onFocus: stay,
			onBlur: (event: React.FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leave(); },
		},
	};
}

function useReport(found: boolean) {
	const id = useId();
	const { report } = useContext(SecretScopeContext);
	useEffect(() => {
		report(id, found);
		return () => report(id, false);
	}, [id, found, report]);
}

/** `text` with its credentials hidden unless the scope shows them. `streaming`: more text is still arriving. */
export function useMaskedText(text: string, streaming = false): string {
	const { revealed } = useContext(SecretScopeContext);
	const masked = useMemo(() => streaming ? maskStreaming(text) : maskSecrets(text), [text, streaming]);
	const found = useMemo(() => masked !== text && masked.split(MASK).length > text.split(MASK).length, [masked, text]);
	useReport(found);
	return revealed ? text : masked;
}

/** Like useMaskedText, but a hidden block keeps its line breaks, so line N of the result is still line N. */
export function useMaskedLines(text: string): string {
	const { revealed } = useContext(SecretScopeContext);
	const masked = useMemo(() => maskSecrets(text, {
		mask: (value: string, kind: string) => value.includes('\n') ? value.split('\n').map(() => MASK).join('\n') : maskValue(value, kind),
	}), [text]);
	useReport(masked !== text);
	return revealed ? text : masked;
}

// A tool call keeps its objects while the rest of the reply streams, so each text is scanned once.
const cache = new WeakMap<object, Map<string, { from: unknown; to: unknown }>>();
function once<T>(owner: object, field: string, from: T, make: () => T): T {
	let fields = cache.get(owner);
	if (!fields) cache.set(owner, fields = new Map());
	const hit = fields.get(field);
	if (hit && hit.from === from) return hit.to as T;
	const to = make();
	fields.set(field, { from, to });
	return to;
}

function maskInput(call: ToolCallBlock, streaming: boolean): string {
	return once(call, streaming ? 'live' : 'input', call.input, () => {
		try {
			const parsed: unknown = JSON.parse(call.input);
			const masked = maskDeep(parsed);
			return masked === parsed ? call.input : JSON.stringify(masked);
		} catch {
			return streaming ? maskStreaming(call.input) : maskSecrets(call.input);
		}
	});
}

function maskResult(result: ToolResultBlock): ToolResultBlock {
	const streaming = result.state === 'running';
	const text = (owner: object, field: string, value: string) => once(owner, field, value, () => streaming ? maskStreaming(value) : maskSecrets(value));
	const output = typeof result.output === 'string'
		? text(result, `output:${streaming}`, result.output)
		: result.output.map(block => {
			if (block.type !== 'text') return block;
			const shown = text(block, `text:${streaming}`, block.text);
			return shown === block.text ? block : { ...block, text: shown };
		});
	const diff = result.metadata?.diff;
	const shownDiff = typeof diff === 'string' ? text(result, 'diff', diff) : diff;
	const same = typeof output === 'string' ? output === result.output : output.every((block, index) => block === result.output[index]);
	return same && shownDiff === diff ? result : { ...result, output, ...(shownDiff === diff ? {} : { metadata: { ...result.metadata, diff: shownDiff } }) } as ToolResultBlock;
}

type Pair = { call: ToolCallBlock; result?: ToolResultBlock };

/** Tool calls for display: parameters, output and diffs with credentials hidden. Never pass these back to the server. */
export function useMaskedCalls<T extends Pair>(calls: T[]): T[] {
	const { revealed } = useContext(SecretScopeContext);
	const masked = calls.map(pair => {
		const input = maskInput(pair.call, !pair.result && pair.call.state !== 'asking' && pair.call.state !== 'finished');
		const result = pair.result && maskResult(pair.result);
		if (input === pair.call.input && result === pair.result) return pair;
		return { ...pair, call: input === pair.call.input ? pair.call : { ...pair.call, input }, result };
	});
	useReport(masked.some((pair, index) => pair !== calls[index]));
	return revealed ? calls : masked;
}

const titles = new Map<string, string>();
/** Conversation titles, tab names and other one-line labels. A title may stop in the middle of a key. */
export function maskTitle(title: string): string {
	const known = titles.get(title);
	if (known !== undefined) return known;
	const masked = findSecrets(title, { clipped: true }).length ? maskSecrets(title, { clipped: true }) : title;
	if (titles.size > 1000) titles.clear();
	titles.set(title, masked);
	return masked;
}

/** A link whose address holds a hidden credential: opening it as shown would go to the wrong place. */
export const isMaskedUrl = (url: string) => url.includes('•') || /%E2%80%A2/i.test(url);
