// Settings → Custom models → Add: choose where the model comes from.
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useState } from 'react';

import { ProviderIcon, type ProviderDef } from './modelProviders';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n/useI18n';
import { offers } from '@/lib/runtime';

interface Props {
	providers: ProviderDef[];
	codex: ProviderDef;
	onBack: () => void;
	onCodex: () => void;
	onPick: (key: string) => void;
}

export function ModelPicker({ providers, codex, onBack, onCodex, onPick }: Props) {
	const { t } = useTranslation();
	const [query, setQuery] = useState('');
	const needle = query.trim().toLowerCase();
	const custom = providers.find((provider) => provider.key === 'custom');
	const matches = providers.filter((provider) => provider.key !== 'custom'
		&& (!needle || provider.label.toLowerCase().includes(needle) || provider.key.includes(needle)));

	const source = 'flex min-h-13 w-full items-center gap-3 border-b border-border py-2.5 text-start transition-colors hover:bg-accent/60';
	return (
		<div data-model-picker className="animate-in fade-in-0 slide-in-from-right-2 duration-200">
			<div className="mb-4 flex items-center gap-1">
				<Button type="button" size="icon-sm" variant="ghost" className="-ms-1.5" aria-label={t('modelSection.aria.back')} onClick={onBack}><ChevronLeft /></Button>
				<h3 className="settings-section-title">{t('modelSection.addModel')}</h3>
			</div>

			<div className="border-t border-border">
				{offers('codex') && <button type="button" data-testid="add-codex-subscription" className={source} onClick={onCodex}>
					<ProviderIcon p={codex} />
					<span className="min-w-0 flex-1">
						<span className="block text-sm">{t('codex.title')}</span>
						<span className="block text-xs text-muted-foreground">{t('codex.subtitle')}</span>
					</span>
					<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
				</button>}
				{custom && (
					<button type="button" data-provider="custom" className={source} onClick={() => onPick('custom')}>
						<ProviderIcon p={custom} />
						<span className="min-w-0 flex-1">
							<span className="block text-sm">{t('modelSection.customEndpoint')}</span>
							<span className="block text-xs text-muted-foreground">{t('modelSection.customEndpointHint')}</span>
						</span>
						<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
					</button>
				)}
			</div>

			<div className="mb-2 mt-6 flex items-center justify-between gap-4">
				<h4 className="settings-group-title mb-0!">{t('modelSection.form.provider')}</h4>
				<label className="flex h-7 w-48 items-center gap-1.5 rounded-lg bg-muted px-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/25">
					<Search className="size-3.5 shrink-0" />
					<input
						type="text"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder={t('modelSection.searchProviders')}
						aria-label={t('modelSection.searchProviders')}
						className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
					/>
				</label>
			</div>
			{matches.length ? (
				<div className="-mx-2 grid grid-cols-2 gap-x-2">
					{matches.map((provider) => (
						<button key={provider.key} type="button" data-provider={provider.key}
							className="flex h-10 min-w-0 items-center gap-2.5 rounded-lg px-2 text-start text-sm transition-colors hover:bg-accent"
							onClick={() => onPick(provider.key)}>
							<ProviderIcon p={provider} size="size-6" />
							<span className="min-w-0 flex-1 truncate">{provider.label}</span>
						</button>
					))}
				</div>
			) : (
				<p className="py-6 text-center text-[13px] text-muted-foreground">{t('modelSection.noProviderMatch')}</p>
			)}
		</div>
	);
}
