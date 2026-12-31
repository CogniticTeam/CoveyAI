import type { PriceSchedule } from './priceSchedule';
import { remoteContent } from './remoteContentState';
import {isRetiredDoubao} from '../../../../core/src/retired-doubao.js';
/** Public model metadata only; credentials and upstream routing live in the Worker. */
export const TOCHAT_MODELS = [
	{ id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash-1214', efforts: ['low', 'high', 'max'] },
	{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ id: 'claude-opus-5-6', name: 'Claude Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
	{ id: 'claude-fable-5-2', name: 'Claude Fable 5.2', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
] as const;
/** Official models with an explanation beside their name. */
export const hasModelInfo = (id: string) => id === 'deepseek-flash';
/** Desktop display names win over the server's catalog names (the API model ID is unchanged); the console can change them. */
export const officialModelName = (id: string): string | undefined => remoteContent().models[id] ?? TOCHAT_MODELS.find(model => model.id === id)?.name;
/** Core lets a Claude model this version does not know through only while the service has it on sale. */
const isOfficialModel = (id: string) => TOCHAT_MODELS.some(model => model.id === id) || id.startsWith('claude-');
/** The place in the picker: the models known here in their order, newer ones after them. */
export const officialModelOrder = (id: string) => { const at = TOCHAT_MODELS.findIndex(model => model.id === id); return at < 0 ? TOCHAT_MODELS.length : at; };
export type ToChatModelId = string;
export const modelAllowedInMode = (id: string, mode: string, models?: ToChatModelAvailability[]) =>
 isOfficialModel(id) && (!models || models.some(model => model.id === id && !isRetiredDoubao(model.provider) && (model.modes?.includes(mode) ?? true)));
export const BUILTIN_CREDENTIAL_ID = 'tora-official';
/** Official models taken down; a saved choice of one moves to Flash instead of locking the composer. */
const RETIRED_OFFICIAL_MODELS: readonly string[] = ['deepseek-v4-pro'];
export function withCurrentOfficialModel<T extends { credential_id?: string; model: string }>(config: T): T;
export function withCurrentOfficialModel<T extends { credential_id?: string; model: string }>(config: T | null | undefined): T | null | undefined;
export function withCurrentOfficialModel<T extends { credential_id?: string; model: string }>(config: T | null | undefined) {
	return config && isBuiltinCredential(config.credential_id) && RETIRED_OFFICIAL_MODELS.includes(config.model) ? { ...config, model: TOCHAT_MODELS[0].id } : config;
}
export const isBuiltinCredential = (id?: string) => id === BUILTIN_CREDENTIAL_ID || id === 'tora-tochat-official';
export type AgentQuota = { remainingPercent: number; canUseAgent: boolean; /** One allowance for every official model; `windows` then holds it, for accounts without a plan too. */ sharedPool?: boolean; /** Set while the shared allowance is used up: the one official model that still answers, without thinking and without charge. */ usedUp?: { model: string; thinking: boolean; /** Today's free answers are used up as well, until then. */ until?: string }; chatUnlimited?: boolean; subscription: { planId: string; name: string; expiresAt: string } | null; windows: { key: 'fiveHour' | 'week' | 'month'; remainingPercent: number; resetAt: string | null }[] };
export type ModelTrial = {model:string;total:number;used:number;remaining:number};
export type PlanLimits = { contextTokens: number; maxAttachments: number; maxFileBytes: number };
/** Covey 模式额度：Free / Chat+ 为月额度（每月 1 日重置），Pro 及以上沿用订阅窗口。服务端是唯一权威。 */
export type CoveyAllowance =
 | { source: 'subscription'; exhausted: boolean }
 | { source: 'monthly'; month: string; limitCredits: number; usedCredits: number; remainingCredits: number; remainingPercent: number; resetsAt: string; exhausted: boolean; chatFreeWhenExhausted?: boolean };
/** The shared allowance as the service sends it with the Claude models. */
export type ModelPoolAllowance = { enabled: boolean; eligible: boolean; planId: string | null; windows: { key: 'fiveHour' | 'week'; limitCredits: number; usedCredits: number; remainingPercent: number; resetAt: string | number | null }[] };
export type BuiltinQuota = AgentQuota & { modelPool?: ModelPoolAllowance; limits?: PlanLimits; catalogRevision?: number; enabled: boolean; models?: ToChatModelAvailability[]; trial?: ModelTrial; covey?: CoveyAllowance };
export const newerBuiltinQuota=(previous:BuiltinQuota|null,next:BuiltinQuota):BuiltinQuota=>previous?.catalogRevision!==undefined&&next.catalogRevision!==undefined&&next.catalogRevision<previous.catalogRevision?previous:next;
export type ToChatModelAvailability = { id: string; enabled: boolean; allowed?: boolean; workAllowed?: boolean; minimumWorkPlan?: string; minimumPlan?: string | null; name?: string; provider?: string; context?: number; maxOutput?: number; efforts?: readonly string[]; input_modalities?: string[]; modes?: string[]; /** Claude models, which the service sends apart from its catalog. */ pool?: boolean; rates?: Record<string,number>; /** Only for models that charge by the clock. */ schedule?: PriceSchedule };
export function officialModels(models?: ToChatModelAvailability[]) {
 return models ? models.filter(model=>isOfficialModel(model.id)&&!isRetiredDoubao(model.id,model.name,model.provider)).map(model=>({...toChatModel(model.id),...model,name:toChatModel(model.id).name,efforts:model.efforts||toChatModel(model.id).efforts})).filter(model=>model.enabled) : TOCHAT_MODELS.slice(0,1);
}
export function toChatModel(id?: string, models?: ToChatModelAvailability[]) {
 const fallback=TOCHAT_MODELS.find(model=>model.id===id);
 const model=models?.find(model=>model.id===id);
 return {id:id||'deepseek-flash',name:id&&officialModelName(id)||model?.name||id||officialModelName(TOCHAT_MODELS[0].id)||TOCHAT_MODELS[0].name,efforts:model?.efforts||fallback?.efforts||['low','medium','high'],context:model?.context,provider:model?.provider};
}
export const modelAvailable = (id: string, models?: ToChatModelAvailability[], mode = 'chat') => isOfficialModel(id) && (models ? models.some(model => model.id === id && model.enabled && model.allowed !== false && modelAllowedInMode(id,mode,models) && (mode === 'chat' || model.workAllowed !== false)) : isOfficialModel(id));
export type ToChatEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const toChatEffort = (id: string, effort: string, models?: ToChatModelAvailability[]): ToChatEffort => {
 const levels: readonly string[] = toChatModel(id,models).efforts;
 return (levels.includes(effort) ? effort : levels.includes('high')?'high':levels[0]) as ToChatEffort;
};

/** Without a shared allowance (older service), Claude models have one of their own next to the DeepSeek work Credits. */
const poolModel = (id: string, quota?: BuiltinQuota | null) => !quota?.sharedPool && !!quota?.models?.some(model => model.id === id && model.pool);
/** When free DeepSeek comes back after its daily limit; null while it answers. */
export const freeAnswersReturnAt = (quota?: BuiltinQuota | null) => {
 const until = quota?.usedUp?.until ? new Date(quota.usedUp.until) : null;
 return until && until.getTime() > Date.now() ? until : null;
};
/** The allowance is used up and this model is not the one that stays. */
export const needsAllowance = (id: string, quota?: BuiltinQuota | null) => !!quota?.usedUp && (quota.usedUp.model !== id || freeAnswersReturnAt(quota) !== null);
export const canUseWorkModel = (id: string, quota?: BuiltinQuota | null, mode='work') => !!quota && modelAvailable(id,quota.models,mode) &&
 (poolModel(id,quota) || quota.canUseAgent && !needsAllowance(id,quota));
/** Covey 模式：有订阅窗口按窗口判断；月额度账户始终可以发送（额度用完时服务端只保留普通聊天）。 */
export const canUseCoveyModel = (id: string, quota?: BuiltinQuota | null) => !!quota && modelAvailable(id,quota.models,'tocode') &&
 (poolModel(id,quota) || quota.covey?.source === 'monthly' || quota.canUseAgent && !needsAllowance(id,quota));
export const coveyMonthlyExhausted = (id: string, quota?: BuiltinQuota | null) => !poolModel(id,quota) && quota?.covey?.source === 'monthly' && quota.covey.exhausted;
/** When the used-up allowance starts to come back, or null. */
export function quotaReturnsAt(quota?: BuiltinQuota | null){
 const tight=quota?.windows?.length?quota.windows.reduce((least,window)=>window.remainingPercent<least.remainingPercent?window:least):null;
 return tight?.resetAt?new Date(tight.resetAt):null;
}
/** Name of the lowest plan that opens this model, or '' when the account may use it. */
export function modelRequiredPlan(id: string, models: ToChatModelAvailability[] | undefined, mode = 'tocode'){
 const info=models?.find(model=>model.id===id);
 const minimum=mode!=='chat'&&info?.workAllowed===false?info.minimumWorkPlan:info?.allowed===false?info.minimumPlan:null;
 if(!minimum)return '';
 const plan=remoteContent().plans.names[minimum]||({plus:'Chat+',pro:'Pro',max5:'Max',max20:'Max+',ultra:'Ultra',ultrax:'Ultra x'} as Record<string,string>)[minimum]||minimum;
 return plan;
}
export function modelRequirementLabel(id: string, models: ToChatModelAvailability[] | undefined, t: (key:string,params?:Record<string,unknown>)=>string, mode = 'tocode'){
 const plan=modelRequiredPlan(id,models,mode);
 return plan?t('llm-select.requiresPlan',{plan}):'';
}

