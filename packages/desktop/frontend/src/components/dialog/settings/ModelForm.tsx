// Settings → Custom models → add or edit: connection, models, folded advanced options.
import { Check, ChevronLeft, CircleAlert, ExternalLink, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ProviderIcon, type ModelItem, type ProviderDef } from './modelProviders';
import { apiBase, Disclosure, Group, Row } from './shared';
import { API_PROTOCOLS, normalizeProtocol, protocolsForProvider, resolveModelProtocol } from '../../../../../../core/src/api-protocols.js';
import { Button } from '@/components/ui/button';
import { DropdownSelect } from '@/components/ui/dropdown-select';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n/useI18n';
import { checkModelConnection, type ConnectionFailure } from '@/lib/modelConnection';
import { serviceMessage } from '@/lib/serviceError';
import { cloudFetch, localModelProtocol, rememberModelProtocol } from '@/utils/modelSync';

type Vision = 'auto' | 'on' | 'off';
type CheckState = { state: 'idle' } | { state: 'checking' } | { state: 'ok'; count: number } | { state: 'failed'; reason: ConnectionFailure };

interface Props {
	provider: ProviderDef;
	/** The model being edited; absent when adding. */
	item?: ModelItem;
	/** Endpoint to add to, when it differs from the preset (a saved custom endpoint). */
	baseURL?: string;
	items: ModelItem[];
	onBack: () => void;
	onSaved: () => void;
}

const trimURL = (url: string) => url.trim().replace(/\/+$/, '');
const sameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isDefaultOf = (field: 'defaultBaseURL' | 'defaultModel', value: string) => !value.trim() || API_PROTOCOLS.some((protocol) => protocol[field] === value.trim());

export function ModelForm({ provider, item, baseURL: presetURL, items, onBack, onSaved }: Props) {
	const { t } = useTranslation();
	const custom = provider.key === 'custom';
	const urlEditable = custom || !!provider.editableBaseURL;
	const [baseURL, setBaseURL] = useState(item?.baseURL ?? presetURL ?? provider.baseURL);
	const [protocol, setProtocol] = useState<string>(() => {
		const sibling = presetURL ? items.find((model) => model.provider === provider.key && model.baseURL === presetURL) : undefined;
		return resolveModelProtocol(item ?? sibling ?? { provider: provider.key });
	});
	const [apiKey, setApiKey] = useState('');
	const [manual, setManual] = useState(item?.model ?? provider.defaultModel ?? '');
	const [manualTouched, setManualTouched] = useState(false);
	const [models, setModels] = useState<string[]>([]);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [filter, setFilter] = useState('');
	const [vision, setVision] = useState<Vision>(item?.vision === true ? 'on' : item?.vision === false ? 'off' : 'auto');
	const [check, setCheck] = useState<CheckState>({ state: 'idle' });
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const checkRequest = useRef(0);
	const checkedKey = useRef('');
	const advanced = useRef<HTMLDivElement>(null);
	const protocolTouched = useRef(false);

	const endpoint = trimURL(baseURL);
	// The account already holds a key for this provider and endpoint: an empty field keeps using it.
	const savedKey = item?.apiKey || (item ? '' : items.find((model) => !model.localOnly && model.provider === provider.key && trimURL(model.baseURL) === endpoint && model.apiKey)?.apiKey) || '';
	const hasSavedKey = !!savedKey || !!item?.apiKeySet;
	const keyNeeded = provider.needKey !== false;
	const listAvailable = provider.modelList !== false;
	const protocols = protocolsForProvider(provider.key);

	const isAdded = (model: string) => !item && items.some((entry) => entry.provider === provider.key && trimURL(entry.baseURL) === endpoint && entry.model === model);
	const urlProblem = (url: string) => /\{[^}]*\}/.test(url) ? t('modelSection.errors.baseUrlPlaceholder')
		: !/^https?:\/\/[^/\s]+/i.test(url) ? t('modelSection.errors.baseUrlInvalid') : null;

	async function runCheck(key = apiKey.trim() || savedKey) {
		if (!listAvailable) return;
		const problem = urlProblem(endpoint);
		if (problem) { setError(problem); return; }
		const request = ++checkRequest.current;
		checkedKey.current = apiKey.trim();
		setError(null);
		setCheck({ state: 'checking' });
		const result = await checkModelConnection(apiBase(), { baseURL: endpoint, apiKey: key, provider: provider.key, protocol });
		if (request !== checkRequest.current) return;
		if (!result.ok) {
			setCheck({ state: 'failed', reason: result.reason });
			return;
		}
		setModels(result.models);
		setCheck({ state: 'ok', count: result.models.length });
		// The suggested model moves from the text field to the list once the list is known.
		if (!item && !manualTouched && result.models.length) {
			if (manual && result.models.includes(manual) && !isAdded(manual)) setSelected((current) => current.size ? current : new Set([manual]));
			setManual('');
		}
	}

	/** A changed connection makes the last check (and any reply still on its way) out of date. */
	function connectionChanged() {
		checkRequest.current++;
		setCheck({ state: 'idle' });
		setError(null);
	}

	useEffect(() => {
		const requests = checkRequest;
		// Nothing to type first: a local service, or a provider whose key is already saved.
		if (!item && !custom && !/\{/.test(endpoint) && (!keyNeeded || savedKey)) void runCheck();
		// An older cloud row carries no protocol; use the one this device saved for the model.
		let alive = true;
		if (item && !item.protocol) void localModelProtocol(item.id).then((saved) => { if (alive && saved && !protocolTouched.current) setProtocol(resolveModelProtocol({ provider: provider.key, protocol: saved })); });
		return () => { alive = false; requests.current++; };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	function changeProtocol(value: string) {
		protocolTouched.current = true;
		setProtocol(value);
		connectionChanged();
		const next = protocols.find((entry) => entry.id === value);
		// Offer the protocol's usual address and model, but never replace something typed.
		if (custom && !item && next) {
			if (isDefaultOf('defaultBaseURL', baseURL)) setBaseURL(next.defaultBaseURL);
			if (isDefaultOf('defaultModel', manual)) setManual(next.defaultModel);
		}
	}

	const typed = manual.trim();
	const chosen = item ? (typed ? [typed] : []) : [...selected, ...(typed && ![...selected].some((model) => sameText(model, typed)) ? [typed] : [])];
	const keyMissing = !item && keyNeeded && !custom && !apiKey.trim() && !hasSavedKey;
	const canSubmit = !!endpoint && chosen.length > 0 && !keyMissing && !submitting;
	// The account keeps one entry per provider, protocol and model name; adding it again moves it here.
	const moved = item ? undefined : items.find((model) => !model.localOnly && model.provider === provider.key && trimURL(model.baseURL) !== endpoint
		&& normalizeProtocol(model.protocol) === protocol && chosen.some((name) => sameText(name, model.model)));

	async function send(path: string, method: string, payload: Record<string, unknown>) {
		let response: Response;
		try { response = await cloudFetch(path, { method, body: JSON.stringify(payload) }); }
		catch { throw new Error(t('modelSection.errors.offlineSave')); }
		if (response.ok) return;
		if (response.status === 401) throw new Error(t('modelSection.errors.sessionExpired'));
		const body = await response.json().catch(() => null) as { code?: string; detail?: string } | null;
		throw new Error(t('modelSection.errors.submitFailed', { error: body?.detail ? serviceMessage({ code: body.code, status: response.status, detail: body.detail }) : t('modelSection.errors.backend', { status: response.status }) }));
	}

	async function submit() {
		if (!canSubmit) return;
		const problem = urlProblem(endpoint);
		if (problem) { setError(problem); return; }
		setSubmitting(true);
		setError(null);
		const visionValue = vision === 'auto' ? null : vision === 'on';
		try {
			if (item) {
				// Only what changed, so everything else on the saved model stays as it was.
				const payload: Record<string, unknown> = {};
				if (typed !== item.model) payload.model = typed;
				if (endpoint !== trimURL(item.baseURL)) payload.baseURL = endpoint;
				if (protocol !== item.protocol) payload.protocol = protocol;
				if (visionValue !== (item.vision ?? null)) payload.vision = visionValue;
				if (apiKey.trim()) payload.apiKey = apiKey.trim();
				rememberModelProtocol(provider.key, endpoint, [typed], protocol);
				if (Object.keys(payload).length) await send(`/models/${item.id}`, 'PATCH', payload);
			} else {
				rememberModelProtocol(provider.key, endpoint, chosen, protocol);
				const payload: Record<string, unknown> = { models: chosen, baseURL: endpoint, provider: provider.key, label: provider.label, protocol, vision: visionValue };
				if (apiKey.trim()) payload.apiKey = apiKey.trim();
				await send('/models', 'POST', payload);
			}
			onSaved();
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : String(reason));
			setSubmitting(false);
		}
	}

	const needle = filter.trim().toLowerCase();
	const visible = needle ? models.filter((model) => model.toLowerCase().includes(needle)) : models;
	const allVisibleSelected = visible.length > 0 && visible.every((model) => selected.has(model));
	const toggleModel = (model: string, on: boolean) => {
		if (item) { setManual(model); return; }
		setSelected((current) => { const next = new Set(current); if (on) next.add(model); else next.delete(model); return next; });
	};
	const field = 'w-56 md:w-72';

	const protocolRow = protocols.length > 1 ? (
		<Row title={t('modelSection.form.protocol')}>
			<DropdownSelect className={field} aria-label={t('modelSection.form.protocol')} value={protocol} onChange={changeProtocol}
				options={protocols.map((entry) => ({ value: entry.id, label: entry.label }))} />
		</Row>
	) : (
		<Row title={t('modelSection.form.protocol')}><span className="text-sm text-muted-foreground">{API_PROTOCOLS.find((entry) => entry.id === protocol)?.label}</span></Row>
	);

	return (
		<form data-model-form className="animate-in fade-in-0 slide-in-from-right-2 duration-200" autoComplete="off" noValidate
			onSubmit={(event) => { event.preventDefault(); void submit(); }}>
			<div className="mb-5 flex items-center gap-1">
				<Button type="button" size="icon-sm" variant="ghost" className="-ms-1.5" aria-label={t('modelSection.aria.back')} onClick={onBack}><ChevronLeft /></Button>
				<ProviderIcon p={provider} size="size-6" />
				<h3 className="settings-section-title ms-1.5 min-w-0 truncate">{item ? item.model : custom ? t('modelSection.customEndpoint') : provider.label}</h3>
			</div>

			<Group title={t('modelSection.form.connection')}>
				{urlEditable && (
					<Row title={t('modelSection.form.baseUrl')}>
						<Input type="url" className={field} aria-label={t('modelSection.form.baseUrl')} value={baseURL} spellCheck={false} autoFocus={!item && !presetURL}
							placeholder={protocols.find((entry) => entry.id === protocol)?.defaultBaseURL}
							onChange={(event) => { setBaseURL(event.target.value); connectionChanged(); }} />
					</Row>
				)}
				{custom && protocolRow}
				{keyNeeded && (
					<Row title={t('modelSection.form.apiKey')} description={provider.keyUrl && (
						<a href={provider.keyUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline">
							{t('modelSection.form.getApiKey')}<ExternalLink className="size-3" />
						</a>
					)}>
						<Input type="password" className={`${field} aria-invalid:ring-0!`} aria-label={t('modelSection.form.apiKey')} value={apiKey} autoComplete="new-password" spellCheck={false}
							autoFocus={!item && !urlEditable && !hasSavedKey}
							aria-invalid={check.state === 'failed' && check.reason === 'key' ? true : undefined}
							placeholder={t(hasSavedKey ? 'modelSection.form.apiKeySaved' : 'modelSection.form.apiKeyPlaceholder')}
							onChange={(event) => { setApiKey(event.target.value); connectionChanged(); }}
							onBlur={() => { if (apiKey.trim() && apiKey.trim() !== checkedKey.current && !urlProblem(endpoint)) void runCheck(); }} />
					</Row>
				)}
				{listAvailable && (
					<Row data-connection={check.state} title={t('modelSection.form.status')}
						description={check.state === 'failed' ? <span role="alert" className="text-destructive">{t(`modelSection.connection.${check.reason}`)}</span> : undefined}>
						{check.state === 'ok' && <span role="status" className="flex items-center gap-1 text-[13px] text-muted-foreground"><Check className="size-3.5 text-emerald-600 dark:text-emerald-500" />{t('modelSection.connection.ok')}</span>}
						<Button type="button" size="sm" variant="outline" disabled={!endpoint || check.state === 'checking'} onClick={() => void runCheck()}>
							{check.state === 'checking' && <Loader2 className="animate-spin" />}
							{t(check.state === 'checking' ? 'modelSection.connection.checking' : 'modelSection.connection.test')}
						</Button>
					</Row>
				)}
			</Group>

			<Group title={t('modelSection.form.model')}>
				{models.length > 0 && (
					<div className="border-b border-border py-2.5">
						<div className="mb-1 flex items-center gap-3">
							{models.length > 8 && <Input type="text" className="h-7 max-w-60 text-[13px]!" value={filter} onChange={(event) => setFilter(event.target.value)}
								placeholder={t('modelSection.form.searchModels')} aria-label={t('modelSection.form.searchModels')} />}
							{!item && <>
								<span className="ms-auto text-xs text-muted-foreground">{t('modelSection.form.selectedCount', { count: selected.size })}</span>
								<Button type="button" size="xs" variant="ghost" disabled={!visible.length} onClick={() => setSelected((current) => {
									const next = new Set(current);
									for (const model of visible) { if (allVisibleSelected) next.delete(model); else next.add(model); }
									return next;
								})}>{t(allVisibleSelected ? 'modelSection.form.deselectAll' : 'modelSection.form.selectAll')}</Button>
							</>}
						</div>
						<div data-model-options role={item ? 'radiogroup' : 'group'} aria-label={t('modelSection.form.model')} className="-mx-2 max-h-64 overflow-y-auto">
							{visible.map((model) => {
								const added = isAdded(model);
								const checked = item ? typed === model : selected.has(model);
								return (
									<label key={model} className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-[13px] hover:bg-accent/60">
										<input type={item ? 'radio' : 'checkbox'} name="covey-model" checked={checked} onChange={(event) => toggleModel(model, event.target.checked)} className="size-3.5 shrink-0 accent-primary" />
										<span className="min-w-0 flex-1 truncate">{model}</span>
										{added && <span className="shrink-0 text-xs text-muted-foreground">{t('modelSection.form.alreadyAdded')}</span>}
									</label>
								);
							})}
							{!visible.length && <p className="px-2 py-4 text-center text-[13px] text-muted-foreground">{t('modelSection.form.noModelMatch')}</p>}
						</div>
					</div>
				)}
				<Row title={t(models.length && !item ? 'modelSection.form.otherModel' : 'modelSection.form.modelId')}
					description={!listAvailable ? t('modelSection.form.manualModelOnly') : check.state === 'ok' && !models.length ? t('modelSection.errors.noModels') : undefined}>
					<Input type="text" className={field} aria-label={t('modelSection.form.modelId')} value={manual} spellCheck={false}
						placeholder={t('modelSection.form.modelInputPlaceholder')}
						onChange={(event) => { setManual(event.target.value); setManualTouched(true); }} />
				</Row>
				{/* Opening near the bottom would hide the options behind the save bar. */}
				<div ref={advanced} className="scroll-mb-24" onClick={() => requestAnimationFrame(() => advanced.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))}>
				<Disclosure title={t('modelSection.form.advanced')} testId="model-advanced">
					{!urlEditable && <Row title={t('modelSection.form.baseUrl')}><span className="max-w-80 truncate text-sm text-muted-foreground select-text" title={baseURL}>{baseURL}</span></Row>}
					{!custom && protocolRow}
					<Row title={t('modelSection.form.vision.title')} description={t('modelSection.form.vision.hint')}>
						<div className="ink-seg" role="group" aria-label={t('modelSection.form.vision.title')}>
							{(['auto', 'on', 'off'] as const).map((value) => (
								<button key={value} type="button" aria-pressed={vision === value} onClick={() => setVision(value)}>{t(`modelSection.form.vision.${value}`)}</button>
							))}
						</div>
					</Row>
				</Disclosure>
				</div>
			</Group>

			<div className="sticky bottom-0 z-1 mt-4 bg-background pb-4 pt-3">
				{moved && <p className="mb-3 text-[13px] text-muted-foreground">{t('modelSection.form.movesModel', { model: moved.model })}</p>}
				{error && <p role="alert" className="mb-3 flex items-start gap-1.5 text-[13px] leading-5 text-destructive"><CircleAlert className="mt-0.5 size-4 shrink-0" />{error}</p>}
				<div className="flex items-center justify-between gap-4">
					<span className="min-w-0 text-xs text-muted-foreground">{t('modelSection.form.saveHint')}</span>
					<div className="flex shrink-0 items-center gap-2">
						<Button type="button" variant="outline" disabled={submitting} onClick={onBack}>{t('common.cancel')}</Button>
						<Button type="submit" disabled={!canSubmit}>
							{submitting && <Loader2 className="animate-spin" />}
							{item ? t('common.save') : chosen.length > 1 ? t('modelSection.form.saveAddCount', { count: chosen.length }) : t('modelSection.addModel')}
						</Button>
					</div>
				</div>
			</div>
		</form>
	);
}
