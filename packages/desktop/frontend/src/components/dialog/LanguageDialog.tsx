import { Check, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { followSystemLanguage, isFollowingSystemLanguage, LANGUAGE_OPTIONS, normalizeLanguage, setAppLanguage } from '@/i18n';
import { useTranslation } from '@/i18n/useI18n';
import './language-dialog.css';

const AUTO = 'auto';

type Option = { value: string; name: string; english: string; lang?: string };

/** Columns currently laid out by the grid (3, 2 or 1 depending on the window width). */
function gridColumns(grid: HTMLElement | null): number {
	if (!grid) return 1;
	return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
}

/**
 * Language picker: a centred modal with a search field and a grid of cards showing each
 * language's own name with its English name underneath. `allowAuto` adds "Auto-detect".
 */
export function LanguageDialog({ onClose, allowAuto = false, fallbackFocus }: {
	onClose: () => void;
	allowAuto?: boolean;
	/** Where focus goes when the element that opened the dialog (e.g. a menu item) is gone. */
	fallbackFocus?: () => HTMLElement | null;
}) {
	const { i18n, t } = useTranslation();
	const input = useRef<HTMLInputElement>(null);
	const grid = useRef<HTMLDivElement>(null);
	const returnFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const [search, setSearch] = useState('');
	// Closing first flips `open` so Radix plays the fade-out; the parent unmounts us once it has finished.
	const [open, setOpen] = useState(true);
	const finished = useRef(false);
	const finishClose = useCallback(() => {
		if (finished.current) return;
		finished.current = true;
		onClose();
	}, [onClose]);
	const requestClose = useCallback(() => setOpen(false), []);
	useEffect(() => {
		if (open) return;
		// Fallback in case the exit animation never reports its end.
		const timer = window.setTimeout(finishClose, 1000);
		return () => window.clearTimeout(timer);
	}, [open, finishClose]);
	const language = normalizeLanguage(i18n.language) ?? 'en-US';
	const current = allowAuto && isFollowingSystemLanguage() ? AUTO : language;

	const options = useMemo<Option[]>(() => {
		const query = search.trim().normalize('NFKC').toLocaleLowerCase();
		const matches = (text: string) => !query || text.normalize('NFKC').toLocaleLowerCase().includes(query);
		const languages = [...LANGUAGE_OPTIONS]
			.sort((a, b) => a.englishName.localeCompare(b.englishName, 'en'))
			.filter(option => matches(`${option.value} ${option.nativeName} ${option.englishName} ${option.chineseName} ${option.aliases} ${t(`settings.general.language.${option.key}`, { defaultValue: option.nativeName })}`))
			.map(option => ({ value: option.value as string, name: option.nativeName as string, english: option.englishName as string, lang: option.value as string }));
		if (!allowAuto) return languages;
		const auto = { value: AUTO, name: t('languageDialog.auto'), english: t('languageDialog.autoHint') };
		return matches(`${auto.name} ${auto.english} auto system 自动 自動 系统 系統`) ? [auto, ...languages] : languages;
	}, [allowAuto, search, t]);

	const select = async (value: string) => {
		if (busy) return;
		if (value === current) { requestClose(); return; }
		setBusy(true);
		setError(false);
		try {
			if (value === AUTO) await followSystemLanguage();
			else {
				const next = normalizeLanguage(value);
				if (!next) throw new Error('unsupported language');
				await setAppLanguage(next);
			}
			requestClose();
		} catch {
			setError(true);
			setBusy(false);
		}
	};

	const cards = () => Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('button[data-language]') ?? []);

	const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === 'Enter' && options[0]) {
			event.preventDefault();
			void select(options[0].value);
		} else if (event.key === 'ArrowDown') {
			const list = cards();
			if (!list.length) return;
			event.preventDefault();
			(list.find(card => card.dataset.language === current) ?? list[0]).focus();
		}
	};

	const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
		const list = cards();
		const index = list.indexOf(document.activeElement as HTMLButtonElement);
		if (index < 0) return;
		const columns = gridColumns(grid.current);
		const rtl = getComputedStyle(grid.current!).direction === 'rtl';
		let next: number;
		switch (event.key) {
			case 'ArrowRight': next = index + (rtl ? -1 : 1); break;
			case 'ArrowLeft': next = index + (rtl ? 1 : -1); break;
			case 'ArrowDown': next = index + columns; break;
			case 'ArrowUp':
				if (index < columns) { event.preventDefault(); input.current?.focus(); return; }
				next = index - columns;
				break;
			case 'Home': next = 0; break;
			case 'End': next = list.length - 1; break;
			default: return;
		}
		event.preventDefault();
		list[Math.min(list.length - 1, Math.max(0, next))]?.focus();
	};

	return <Dialog open={open} onOpenChange={next => { if (!next) requestClose(); }}>
		<DialogContent showCloseButton={false} aria-describedby={undefined}
			overlayClassName="language-dialog-overlay z-[110]"
			className="language-dialog z-[111]"
			onCloseAutoFocus={event => {
				const target = returnFocus.current?.isConnected ? returnFocus.current : fallbackFocus?.();
				if (target?.isConnected) { event.preventDefault(); target.focus(); }
				// Fires when the content unmounts, i.e. after the fade-out (immediately with reduced motion).
				window.setTimeout(finishClose, 0);
			}}
			onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}>
			<div className="language-dialog-header">
				<DialogTitle className="language-dialog-title">{t('languageDialog.title')}</DialogTitle>
				<button type="button" className="language-dialog-close" aria-label={t('languageDialog.close')} onClick={requestClose}>
					<X aria-hidden="true" />
				</button>
			</div>
			<label className="language-dialog-search">
				<Search aria-hidden="true" />
				<input ref={input} type="search" autoComplete="off" spellCheck={false} dir="auto"
					value={search} onChange={event => setSearch(event.target.value)} onKeyDown={onSearchKey}
					placeholder={t('languageDialog.search')} aria-label={t('languageDialog.search')} />
			</label>
			<div ref={grid} className="language-dialog-grid" role="group" aria-label={t('languageDialog.title')}
				aria-busy={busy} onKeyDown={onGridKey}>
				{options.map(option => {
					const selected = current === option.value;
					return <button key={option.value} type="button" data-language={option.value}
						aria-pressed={selected} disabled={busy} onClick={() => void select(option.value)}
						className="language-dialog-card">
						<span className="language-dialog-card-text">
							<span className="language-dialog-card-name" lang={option.lang} dir="auto">{option.name}</span>
							<span className="language-dialog-card-english" lang={option.lang ? 'en' : undefined}>{option.english}</span>
						</span>
						{selected && <Check className="language-dialog-check" aria-hidden="true" />}
					</button>;
				})}
				{!options.length && <p role="status" className="language-dialog-empty">{t('languageDialog.noResults')}</p>}
			</div>
			{error && <p role="alert" className="language-dialog-error">{t('languageDialog.switchError')}</p>}
		</DialogContent>
	</Dialog>;
}
