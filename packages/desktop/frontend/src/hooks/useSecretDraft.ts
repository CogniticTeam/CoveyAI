import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { MASK } from '../../../../core/src/secret-text.js';
import { applyEdit, draftSpans, renderDraft, snapSelection, toDisplay, toRaw, type Span } from '@/lib/secretDraft';

type Field = HTMLTextAreaElement | HTMLInputElement;
type Step = { value: string; caret: number };

const HISTORY = 200;
/** Typing without a pause is undone together. */
const TYPING_MS = 600;
const NONE: Span[] = [];

/**
 * Hides credentials typed or pasted into a controlled text field. `value` stays the real text and is
 * what gets sent or saved; put `display` in the field and spread `fieldProps` on it.
 *
 * - Nothing changes under an input method: masks are recomputed when composition ends.
 * - The browser drops its undo history when a field's text is replaced, so from the first mask until the
 *   field is emptied, undo and redo come from here.
 * - `reveal` shows the real text until focus leaves `scopeProps`' element or the window.
 */
export function useSecretDraft({ value, setValue, ref, clipped = false }: {
	value: string;
	setValue: (next: string) => void;
	ref: RefObject<Field | null>;
	clipped?: boolean;
}) {
	const [revealed, setRevealed] = useState(false);
	// Spans as they were when composition began, moved along with the edits since.
	const [frozen, setFrozen] = useState<Span[] | null>(null);
	const composing = useRef(false);
	const detected = useMemo(() => draftSpans(value, clipped), [value, clipped]);
	const spans = revealed ? NONE : frozen ?? detected;
	const display = useMemo(() => renderDraft(value, spans), [value, spans]);

	const pendingCaret = useRef<number | null>(null);
	const lastCaret = useRef(0);
	const clip = useRef<{ text: string; raw: string } | null>(null);
	const undoStack = useRef<Step[]>([]);
	const redoStack = useRef<Step[]>([]);
	const lastEdit = useRef({ at: 0, end: -1 });
	const managed = useRef(false);

	useEffect(() => {
		if (detected.length) managed.current = true;
		if (!value) {
			managed.current = false;
			undoStack.current = [];
			redoStack.current = [];
			clip.current = null;
			setRevealed(false);
		}
	}, [value, detected]);

	// Replacing a field's text sends the caret to the end; put it back where the edit left it.
	useLayoutEffect(() => {
		const field = ref.current;
		const caret = pendingCaret.current;
		if (caret === null || composing.current) return;
		pendingCaret.current = null;
		if (!field || document.activeElement !== field) return;
		const at = toDisplay(spans, caret);
		if (field.selectionStart === at && field.selectionEnd === at) return;
		field.setSelectionRange(at, at);
		if (at === field.value.length) field.scrollTop = field.scrollHeight;
	});

	const keepCaret = useCallback(() => {
		const field = ref.current;
		if (field && document.activeElement === field) pendingCaret.current = toRaw(spans, field.selectionEnd ?? field.value.length);
	}, [ref, spans]);

	const hide = useCallback(() => {
		keepCaret();
		setRevealed(false);
	}, [keepCaret]);

	useEffect(() => {
		if (!revealed) return;
		window.addEventListener('blur', hide);
		return () => window.removeEventListener('blur', hide);
	}, [revealed, hide]);

	const remember = (caret: number, single: boolean) => {
		const now = performance.now();
		const together = single && now - lastEdit.current.at < TYPING_MS && lastEdit.current.end === caret - 1 && undoStack.current.length > 0;
		if (!together) {
			undoStack.current.push({ value, caret: lastCaret.current });
			if (undoStack.current.length > HISTORY) undoStack.current.shift();
		}
		redoStack.current = [];
		lastEdit.current = { at: now, end: caret };
	};

	const travel = (from: Step[], to: Step[]) => {
		const step = from.pop();
		if (!step) return;
		to.push({ value, caret: toRaw(spans, ref.current?.selectionEnd ?? 0) });
		pendingCaret.current = Math.min(step.caret, step.value.length);
		lastEdit.current = { at: 0, end: -1 };
		setValue(step.value);
	};

	/** The selected text as shown and as it really is, so moving it inside the box keeps the real one. */
	const take = (field: Field) => {
		const { selectionStart: start, selectionEnd: end } = field;
		if (start === null || end === null || start === end) return;
		const text = display.slice(start, end);
		clip.current = text.includes(MASK) ? { text, raw: value.slice(toRaw(spans, start, 'start'), toRaw(spans, end)) } : null;
	};

	return {
		display,
		/** Credentials in the text, hidden or shown. */
		count: detected.length,
		revealed,
		toggle: () => {
			if (revealed) { hide(); return; }
			keepCaret();
			setRevealed(true);
		},
		/** Call first in onKeyDown; true when the key was undo or redo and has been handled. */
		handleUndo: (event: React.KeyboardEvent) => {
			if (!managed.current || composing.current || event.altKey || !(event.metaKey || event.ctrlKey)) return false;
			const key = event.key.toLowerCase();
			const redo = (key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey);
			if (!redo && key !== 'z') return false;
			event.preventDefault();
			if (redo) travel(redoStack.current, undoStack.current);
			else travel(undoStack.current, redoStack.current);
			return true;
		},
		fieldProps: {
			onChange: (event: React.ChangeEvent<Field>) => {
				const field = event.target;
				const edit = applyEdit(value, spans, field.value, field.selectionEnd ?? field.value.length, inserted => inserted === clip.current?.text ? clip.current.raw : inserted);
				remember(edit.caret, Math.abs(edit.raw.length - value.length) === 1);
				lastCaret.current = edit.caret;
				if (composing.current) setFrozen(revealed ? null : edit.spans);
				else pendingCaret.current = edit.caret;
				setValue(edit.raw);
			},
			onCompositionStart: () => { composing.current = true; setFrozen(revealed ? null : spans); },
			onCompositionEnd: () => { composing.current = false; keepCaret(); setFrozen(null); },
			onSelect: (event: React.SyntheticEvent<Field>) => {
				const field = event.currentTarget;
				const { selectionStart: start, selectionEnd: end } = field;
				if (composing.current || start === null || end === null) return;
				const [from, to] = snapSelection(spans, start, end, toDisplay(spans, lastCaret.current));
				if (from !== start || to !== end) field.setSelectionRange(from, to, field.selectionDirection ?? 'none');
				lastCaret.current = toRaw(spans, to);
			},
			onCopy: (event: React.ClipboardEvent<Field>) => take(event.currentTarget),
			onCut: (event: React.ClipboardEvent<Field>) => take(event.currentTarget),
			onDragStart: (event: React.DragEvent<Field>) => take(event.currentTarget),
		},
		/** For the element around the field and its reveal button. */
		scopeProps: {
			onBlur: (event: React.FocusEvent) => {
				if (revealed && !event.currentTarget.contains(event.relatedTarget as Node | null)) hide();
			},
		},
	};
}
