/**
 * An input box that shows credentials masked while its real value stays intact.
 *
 * The box holds the masked text, so what is on screen, what a screen reader reads and what a copy
 * takes are the same thing. These functions map between that text and the real one: each hidden
 * credential is one span, and an edit that touches part of a span replaces all of it.
 * Pure functions; `hooks/useSecretDraft.ts` connects them to an element.
 */
import { findSecrets, maskValue } from '../../../../core/src/secret-text.js';

/** A hidden part of the real text ([start, end) of it) and what is shown instead. */
export type Span = { start: number; end: number; mask: string };

/** No tail characters here: while a key is being typed they would show it one letter at a time. */
export function draftSpans(raw: string, clipped = false): Span[] {
	return findSecrets(raw, { clipped }).map(({ start, end, kind }) => ({ start, end, mask: maskValue(raw.slice(start, end), kind, { tail: false }) }));
}

export function renderDraft(raw: string, spans: readonly Span[]): string {
	let out = '';
	let at = 0;
	for (const span of spans) {
		out += raw.slice(at, span.start) + span.mask;
		at = span.end;
	}
	return out + raw.slice(at);
}

/** Where a position of the real text appears. Inside a span: after its mask. */
export function toDisplay(spans: readonly Span[], index: number): number {
	let shift = 0;
	for (const span of spans) {
		if (index <= span.start) break;
		if (index < span.end) return span.start + shift + span.mask.length;
		shift += span.mask.length - (span.end - span.start);
	}
	return index + shift;
}

/** The real position behind a shown one. Inside a mask it snaps to the given edge of the span. */
export function toRaw(spans: readonly Span[], index: number, edge: 'start' | 'end' = 'end'): number {
	let shift = 0;
	for (const span of spans) {
		const from = span.start + shift;
		if (index <= from) break;
		if (index < from + span.mask.length) return edge === 'start' ? span.start : span.end;
		shift += span.mask.length - (span.end - span.start);
	}
	return index - shift;
}

/** Masks are atomic: a caret or selection edge inside one moves to the edge it was heading for. */
export function snapSelection(spans: readonly Span[], start: number, end: number, previous: number): [number, number] {
	const snap = (index: number, forward: boolean) => toDisplay(spans, toRaw(spans, index, forward ? 'end' : 'start'));
	if (start === end) { const at = snap(start, start >= previous); return [at, at]; }
	return [snap(start, false), snap(end, true)];
}

export type DraftEdit = { raw: string; spans: Span[]; caret: number };

/**
 * Applies what the user just did to the box. `next` is its new text and `caret` the caret after the
 * edit, which tells apart edits that look the same (deleting one of several equal characters).
 * `restore` can swap inserted text, e.g. a masked piece cut from this box, for the real one.
 */
export function applyEdit(raw: string, spans: readonly Span[], next: string, caret: number, restore: (inserted: string) => string = text => text): DraftEdit {
	const shown = renderDraft(raw, spans);
	let suffix = next.length - caret;
	if (suffix < 0 || suffix > shown.length || !shown.endsWith(next.slice(caret))) {
		const room = Math.min(shown.length, next.length);
		suffix = 0;
		while (suffix < room && shown[shown.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix += 1;
	}
	const removedEnd = shown.length - suffix;
	const insertedEnd = next.length - suffix;
	const limit = Math.min(removedEnd, insertedEnd);
	let from = 0;
	while (from < limit && shown[from] === next[from]) from += 1;

	const removing = removedEnd > from;
	const start = toRaw(spans, from, removing ? 'start' : 'end');
	const end = removing ? toRaw(spans, removedEnd, 'end') : start;
	const inserted = restore(next.slice(from, insertedEnd));
	const delta = inserted.length - (end - start);
	return {
		raw: raw.slice(0, start) + inserted + raw.slice(end),
		spans: spans.flatMap(span => span.end <= start ? [span] : span.start >= end ? [{ ...span, start: span.start + delta, end: span.end + delta }] : []),
		caret: start + inserted.length,
	};
}
