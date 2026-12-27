// Settings → Custom models: the account's own models, grouped by where they come from.
import { Box, Check, CircleAlert, Ellipsis, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ModelForm } from './ModelForm';
import { ModelPicker } from './ModelPicker';
import { buildProviders, endpointHost, ProviderIcon, unlistedProvider, type ModelItem, type ProviderDef } from './modelProviders';
import { apiBase, apiUrl, PageHeader } from './shared';
import { resolveModelProtocol } from '../../../../../../core/src/api-protocols.js';
import { codexApi, CODEX_PROVIDER } from '@/api/codex';
import { CodexSubscriptionView } from '@/components/dialog/CodexSubscriptionView';
import { DeleteDialog } from '@/components/dialog/DeleteDialog';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { AVAILABLE_MODELS_KEY } from '@/hooks/useAvailableModels';
import { useTranslation } from '@/i18n/useI18n';
import { checkModelConnection, type ConnectionFailure } from '@/lib/modelConnection';
import { queryClient } from '@/lib/query-client';
import { IN_BROWSER, offersProvider } from '@/lib/runtime';
import { getToken } from '@/utils/authStore';
import { cloudFetch, syncLocalModelMirror } from '@/utils/modelSync';

type View =
	| { name: 'list' | 'picker' }
	| { name: 'codex'; from: 'list' | 'picker' }
	| { name: 'form'; provider: ProviderDef; from: 'list' | 'picker'; item?: ModelItem; baseURL?: string };

/** What stops the account's list from loading; the saved copy is shown read-only for the first two. */
type ListProblem = 'offline' | 'server' | 'signedOut' | 'expired';

interface SourceGroup { key: string; provider: ProviderDef; title: string; models: ModelItem[] }
type GroupCheck = 'checking' | 'ok' | ConnectionFailure;

class ListError extends Error {
	readonly problem: ListProblem;
	constructor(problem: ListProblem) { super(problem); this.problem = problem; }
}

async function readCloudModels(): Promise<ModelItem[]> {
	let response: Response;
	try { response = await cloudFetch('/models', { signal: AbortSignal.timeout(10000) }); }
	catch { throw new ListError('offline'); }
	if (response.status === 401) throw new ListError('expired');
	if (!response.ok) throw new ListError('server');
	const body = await response.json().catch(() => { throw new ListError('server'); }) as { models?: ModelItem[] };
	return (Array.isArray(body.models) ? body.models : []).filter((model) => !model.isOfficial).map((model) => ({ ...model, localOnly: false }));
}

/** The copy this device runs on. It never includes keys. */
async function readDeviceModels(): Promise<ModelItem[]> {
	try {
		const response = await fetch(apiUrl('/admin/models-config'), { signal: AbortSignal.timeout(5000) });
		const body = await response.json() as { models?: ModelItem[] };
		return response.ok && Array.isArray(body.models) ? body.models : [];
	} catch { return []; }
}

export function ModelSection() {
	const { t } = useTranslation();
	const providers = useMemo(() => buildProviders(t).flatMap(provider => offersProvider(provider)), [t]);
	const codexProvider: ProviderDef = { key: 'openai', label: 'ChatGPT', baseURL: '', defaultModel: '', protocol: 'openai_chat', icon: Box, color: 'bg-foreground text-background' };
	const providerOf = (item: ModelItem) => item.provider === CODEX_PROVIDER ? codexProvider : providers.find((provider) => provider.key === item.provider) ?? unlistedProvider(item);

	const [view, setView] = useState<View>({ name: 'list' });
	const [items, setItems] = useState<ModelItem[]>([]);
	const [loading, setLoading] = useState(true);
	const [problem, setProblem] = useState<ListProblem | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [pending, setPending] = useState<Set<string>>(new Set());
	const [checks, setChecks] = useState<Record<string, GroupCheck>>({});
	const [deleting, setDeleting] = useState<ModelItem | null>(null);
	const listRequest = useRef(0);
	const root = useRef<HTMLDivElement>(null);

	async function loadList(silent = false) {
		const request = ++listRequest.current;
		const token = getToken();
		const current = () => request === listRequest.current && getToken() === token;
		if (!silent) setLoading(true);
		if (!token) {
			setItems([]);
			setProblem('signedOut');
			setLoading(false);
			return;
		}
		const [cloud, local] = await Promise.allSettled([readCloudModels(), codexApi.status()]);
		if (!current()) return;
		const failure = cloud.status === 'rejected' ? (cloud.reason instanceof ListError ? cloud.reason.problem : 'server') : null;
		const saved = cloud.status === 'fulfilled' ? cloud.value : failure === 'expired' ? [] : await readDeviceModels();
		if (!current()) return;
		setItems([...saved, ...(local.status === 'fulfilled' ? local.value.models : [])]);
		setProblem(failure);
		setActionError(local.status === 'rejected' ? t('codex.error') : null);
		setLoading(false);
		if (cloud.status === 'fulfilled') {
			try { await syncLocalModelMirror(saved, token); }
			catch { if (current()) setActionError(t('modelSection.errors.deviceSync')); }
		}
		if (current()) void queryClient.invalidateQueries({ queryKey: AVAILABLE_MODELS_KEY });
	}

	useEffect(() => {
		const requests = listRequest;
		void loadList();
		const online = () => { void loadList(true); };
		window.addEventListener('online', online);
		return () => { requests.current++; window.removeEventListener('online', online); };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Every step starts at its top; the settings page scrolls as a whole.
	useEffect(() => { root.current?.closest('.overflow-y-auto')?.scrollTo(0, 0); }, [view.name]);

	const readOnly = problem !== null;

	async function updateCodexItem(item: ModelItem, enabled?: boolean) {
		const status = await codexApi.status();
		const models = enabled === undefined ? status.models.filter((model) => model.model !== item.model)
			: status.models.map((model) => model.model === item.model ? { ...model, enabled } : model);
		const next = await codexApi.saveModels(models.map((model) => ({ model: model.model, enabled: model.enabled })));
		setItems((current) => [...current.filter((model) => !model.localOnly), ...next.models]);
	}

	/** Runs one change to a model, then reloads; a failure restores the list and says so. */
	async function change(item: ModelItem, optimistic: (models: ModelItem[]) => ModelItem[], request: () => Promise<void>) {
		if (pending.has(item.id)) return;
		setPending((current) => new Set(current).add(item.id));
		setActionError(null);
		const before = items;
		setItems(optimistic);
		try {
			await request();
			await loadList(true);
		} catch {
			setItems(before);
			setActionError(t(item.localOnly ? 'codex.error' : 'modelSection.errors.changeFailed'));
		} finally {
			setPending((current) => { const next = new Set(current); next.delete(item.id); return next; });
		}
	}

	async function cloudChange(path: string, init: RequestInit) {
		const response = await cloudFetch(path, init);
		if (!response.ok) throw new Error('model update failed');
	}

	const toggle = (item: ModelItem, enabled: boolean) => change(item,
		(models) => models.map((model) => model.id === item.id ? { ...model, enabled } : model),
		() => item.localOnly ? updateCodexItem(item, enabled) : cloudChange(`/models/${item.id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }));

	const remove = (item: ModelItem) => change(item,
		(models) => models.filter((model) => model.id !== item.id),
		() => item.localOnly ? updateCodexItem(item) : cloudChange(`/models/${item.id}`, { method: 'DELETE' }));

	function edit(item: ModelItem) {
		setView(item.localOnly ? { name: 'codex', from: 'list' } : { name: 'form', provider: providerOf(item), item, from: 'list' });
	}

	async function testGroup(group: SourceGroup) {
		const model = group.models.find((entry) => entry.apiKey) ?? group.models[0];
		setChecks((current) => ({ ...current, [group.key]: 'checking' }));
		const result = await checkModelConnection(apiBase(), {
			baseURL: model.baseURL, apiKey: model.apiKey ?? '', provider: model.provider, protocol: resolveModelProtocol(model),
		});
		setChecks((current) => ({ ...current, [group.key]: result.ok ? 'ok' : result.reason }));
	}

	if (view.name === 'codex') {
		return <div ref={root}><CodexSubscriptionView onBack={() => setView({ name: view.from })} onChanged={() => { void loadList(true); }} onDone={() => setView({ name: 'list' })} /></div>;
	}
	if (view.name === 'picker') {
		return <div ref={root}><ModelPicker providers={providers} codex={codexProvider} onBack={() => setView({ name: 'list' })}
			onCodex={() => setView({ name: 'codex', from: 'picker' })}
			onPick={(key) => { const provider = providers.find((entry) => entry.key === key); if (provider) setView({ name: 'form', provider, from: 'picker' }); }} /></div>;
	}
	if (view.name === 'form') {
		return <div ref={root}><ModelForm provider={view.provider} item={view.item} baseURL={view.baseURL} items={items} onBack={() => setView({ name: view.from })}
			onSaved={() => { setChecks({}); setView({ name: 'list' }); void loadList(true); }} /></div>;
	}

	// Models that share a provider and an endpoint share a key, so they are listed together.
	const groups: SourceGroup[] = [];
	for (const item of items) {
		const key = item.localOnly ? CODEX_PROVIDER : `${item.provider}|${item.baseURL}`;
		let group = groups.find((entry) => entry.key === key);
		if (!group) {
			const provider = providerOf(item);
			const official = item.localOnly || provider.baseURL === item.baseURL && item.provider !== 'custom';
			group = { key, provider, models: [], title: official ? provider.label : item.provider === 'custom' ? endpointHost(item.baseURL) : `${provider.label} · ${endpointHost(item.baseURL)}` };
			groups.push(group);
		}
		group.models.push(item);
	}
	const defaultId = items.find((item) => item.enabled && !item.localOnly)?.id;

	return (
		<div ref={root} data-model-list>
			<PageHeader title={t('modelSection.title')}>
				{items.length > 0 && !readOnly && <Button type="button" size="sm" variant="outline" onClick={() => setView({ name: 'picker' })}><Plus />{t('modelSection.addModel')}</Button>}
			</PageHeader>

			{problem && !loading && (
				<div role="status" data-model-problem={problem} className="mb-5 flex min-h-11 items-center justify-between gap-4 rounded-lg bg-muted px-3 py-2 text-[13px] text-foreground">
					<span className="flex min-w-0 items-start gap-2"><CircleAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" />{t(`modelSection.problem.${problem}`)}</span>
					{problem !== 'signedOut' && <Button type="button" size="sm" variant="ghost" onClick={() => void loadList()}>{t('error.retry')}</Button>}
				</div>
			)}
			{actionError && <p role="alert" className="mb-4 flex items-start gap-1.5 text-[13px] leading-5 text-destructive"><CircleAlert className="mt-0.5 size-4 shrink-0" />{actionError}</p>}

			{loading ? (
				<div role="status" aria-label={t('modelSection.loading')} className="space-y-px">
					{['w-32', 'w-44', 'w-36'].map((width) => (
						<div key={width} className="flex h-11 items-center justify-between border-b border-border last:border-b-0"><Skeleton className={`h-3.5 ${width}`} /><Skeleton className="h-4 w-7 rounded-full" /></div>
					))}
				</div>
			) : groups.length === 0 ? (
				problem ? null : (
					<div data-model-empty className="flex flex-col items-center px-6 py-16 text-center">
						<div className="text-sm font-medium">{t('modelSection.empty')}</div>
						<p className="mt-1 max-w-96 text-balance text-[13px] leading-5 text-muted-foreground">{t(IN_BROWSER ? 'modelSection.emptyHintWeb' : 'modelSection.emptyHint')}</p>
						<Button type="button" className="mt-4" onClick={() => setView({ name: 'picker' })}><Plus />{t('modelSection.addModel')}</Button>
					</div>
				)
			) : groups.map((group) => {
				const local = group.key === CODEX_PROVIDER;
				const check = checks[group.key];
				const failed = check && check !== 'ok' && check !== 'checking' ? check : null;
				return (
					<section key={group.key} data-model-group={group.key} className="settings-group">
						<div className="flex min-h-9 items-center gap-2">
							<ProviderIcon p={group.provider} size="size-5" />
							<h3 className="min-w-0 truncate text-[13px] font-medium text-foreground">{group.title}</h3>
							{local && <span className="shrink-0 text-xs text-muted-foreground">{t('codex.localOnly')}</span>}
							<div className="ms-auto flex shrink-0 items-center gap-1">
								{local ? (
									<Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setView({ name: 'codex', from: 'list' })}>{t('modelSection.manage')}</Button>
								) : !readOnly && <>
									{check === 'ok' && <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3.5 text-emerald-600 dark:text-emerald-500" />{t('modelSection.connection.ok')}</span>}
									{group.provider.modelList !== false && (
										<Button type="button" size="xs" variant="ghost" className="text-muted-foreground" disabled={check === 'checking'} onClick={() => void testGroup(group)}>
											{check === 'checking' && <Loader2 className="animate-spin" />}{t(check === 'checking' ? 'modelSection.connection.checking' : 'modelSection.connection.test')}
										</Button>
									)}
									<Button type="button" size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label={t('modelSection.addTo', { name: group.title })}
										onClick={() => setView({ name: 'form', provider: group.provider, baseURL: group.models[0].baseURL, from: 'list' })}><Plus className="size-3.5" /></Button>
								</>}
							</div>
						</div>
						{failed && <p role="alert" className="pb-2 text-xs leading-[18px] text-destructive">{t(`modelSection.connection.${failed}`)}</p>}
						<div className="settings-group-body">
							{group.models.map((item) => {
								const busy = pending.has(item.id);
								const locked = busy || (readOnly && !item.localOnly);
								const keyMissing = !item.localOnly && !item.apiKeySet && group.provider.needKey !== false && item.provider !== 'custom';
								return (
									<div key={item.id} data-settings-row data-model-source={item.localOnly ? 'codex' : 'cloud'} data-model={item.model}
										className="flex min-h-11 items-center gap-3 border-b border-border py-1.5 last:border-b-0">
										<button type="button" disabled={locked} onClick={() => edit(item)}
											className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md text-start text-sm disabled:cursor-default">
											<span className={`truncate ${item.enabled ? 'text-foreground' : 'text-muted-foreground'}`}>{item.model}</span>
											{item.id === defaultId && <span data-model-default className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] leading-4 text-muted-foreground">{t('modelSection.default')}</span>}
											{keyMissing && <span className="shrink-0 text-xs text-destructive">{t('modelSection.keyMissing')}</span>}
										</button>
										<DropdownMenu>
											<DropdownMenuTrigger asChild>
												<Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground" disabled={locked} aria-label={t('modelSection.aria.more', { model: item.model })}><Ellipsis /></Button>
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end" className="w-36">
												<DropdownMenuItem onSelect={() => edit(item)}><Pencil />{t('modelSection.aria.edit')}</DropdownMenuItem>
												<DropdownMenuItem variant="destructive" onSelect={() => setDeleting(item)}><Trash2 />{t('modelSection.aria.delete')}</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
										<Switch size="sm" checked={item.enabled} disabled={locked} aria-label={t('modelSection.aria.enable', { model: item.model })} onCheckedChange={(enabled) => void toggle(item, enabled)} />
									</div>
								);
							})}
						</div>
					</section>
				);
			})}

			<DeleteDialog
				open={!!deleting}
				onOpenChange={(open) => { if (!open) setDeleting(null); }}
				title={t('modelSection.deleteTitle', { model: deleting?.model ?? '' })}
				description={t(deleting?.localOnly ? 'modelSection.deleteLocalHint' : 'modelSection.deleteHint')}
				confirmLabel={t('modelSection.aria.delete')}
				onConfirm={async () => { if (deleting) await remove(deleting); }}
			/>
		</div>
	);
}
