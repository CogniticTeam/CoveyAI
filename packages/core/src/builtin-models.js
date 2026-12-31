import {IMAGE_MIME_TYPES,AUDIO_MIME_TYPES,VIDEO_MIME_TYPES} from './chat-media.js';
// Public metadata; upstream API keys remain in the Covey service.
export const BUILTIN_CREDENTIAL_ID = 'tora-official';
export const BUILTIN_PROVIDER_TYPE = 'tora_official';
export const PUBLIC_OFFICIAL_MODEL = 'deepseek-flash';
// DeepSeek official models open to Desktop.
export const OFFICIAL_DEEPSEEK_MODELS = Object.freeze(['deepseek-flash']);
export const isOfficialDeepSeekModel = id => OFFICIAL_DEEPSEEK_MODELS.includes(id);
// Official Claude models. The service lists them only while they are on sale, in `modelPool` of the quota answer.
export const OFFICIAL_CLAUDE_MODELS = Object.freeze(['claude-haiku-5-5','claude-sonnet-5-6','claude-opus-5-6','claude-fable-5-2']);
// A newer one needs no new version: it counts as soon as the service sells it.
export const isOfficialClaudeModel = id => /^claude-[a-z0-9][a-z0-9.-]{0,60}$/.test(String(id ?? ''));
const isOfficialModel = id => isOfficialDeepSeekModel(id) || isOfficialClaudeModel(id);
/** Joins the Claude models of the quota answer to its model list, so the rest of the app sees one catalog. */
export function withPoolModels(quota) {
  const pool = quota?.modelPool;
  if (!Array.isArray(quota?.models)) return quota;
  // Claude models of earlier generations can still be in the plain list; only what is on sale here is added to it.
  const listed = quota.models.filter(model => !isOfficialClaudeModel(model?.id) || OFFICIAL_CLAUDE_MODELS.includes(model.id));
  if (!pool?.enabled || !Array.isArray(pool.models)) return { ...quota, models: listed };
  const extra = pool.models.filter(model => isOfficialClaudeModel(model?.id) && !listed.some(item => item.id === model.id));
  return { ...quota, models: [...listed, ...extra.map(model => ({ ...model, enabled: true, pool: true }))] };
}
// Desktop shows DeepSeek's full version for Flash; the API model ID stays deepseek-flash.
export const OFFICIAL_MODEL_NAMES = Object.freeze({'deepseek-flash':'DeepSeek-V4.1-Flash-1214'});
// Official models taken down: saved choices move to Flash instead of failing.
export const RETIRED_OFFICIAL_MODELS = Object.freeze(['deepseek-v4-pro']);
export const currentOfficialModel = id => !id || RETIRED_OFFICIAL_MODELS.includes(id) ? PUBLIC_OFFICIAL_MODEL : id;
export const BUILTIN_MODELS = [
  {id:'gpt-6.1-sol',name:'GPT-6.1 Sol',provider:'openai',context:1050000},
  {id:'gpt-6-astra',name:'GPT-6 Astra',provider:'openai',context:1050000},
  {id:'gpt-6-sol',name:'GPT-6 Sol',provider:'openai',context:1050000},
  {id:'gpt-6-luna',name:'GPT-6 Luna',provider:'openai',context:1050000},
  {id:'grok-4.7',name:'Grok 4.7',provider:'xai',context:500000},
  {id:'claude-opus-5-5',name:'Claude Opus 5.5',provider:'anthropic',context:1000000},
  {id:'claude-sonnet-5-5',name:'Claude Sonnet 5.5',provider:'anthropic',context:1000000},
  {id:'claude-haiku-5-5',name:'Claude Haiku 5.5',provider:'anthropic',context:1000000},
  {id:'glm-5.3',name:'GLM 5.3',provider:'bigmodel',context:1000000,inputTypes:['text']},
  {id:'deepseek-flash',name:'DeepSeek-V4.1-Flash-1214',provider:'deepseek',context:1048576},
  {id:'gemini-3.8-flash',name:'Gemini 3.8 Flash',provider:'google',context:1048576},
];
export const isBuiltinCredential = id => id===BUILTIN_CREDENTIAL_ID||id==='tora-tochat-official';
export function isOfficialModelGateway(value) {
  const text = String(value ?? '').toLowerCase();
  if (text.includes('/official/v1')) return true;
  try {
    const url = new URL(text);
    return /^api(?:-global|-cn)?\.cogniticteam\.com$/.test(url.hostname) &&
      /^\/tochat\/v1(?:\/|$)/.test(url.pathname);
  } catch { return false; }
}
let runtimeCatalog=null,runtimeCatalogRevision=0;
export const getBuiltinModels = () => runtimeCatalog ? runtimeCatalog.filter(model => isOfficialModel(model.id)) : BUILTIN_MODELS.filter(model => isOfficialDeepSeekModel(model.id));
export function setBuiltinCatalog(models,revision=undefined){
 if(revision!==undefined&&(!Number.isSafeInteger(revision)||revision<1))throw Error('官方模型目录版本无效');
 if(revision!==undefined&&revision<runtimeCatalogRevision)return runtimeCatalog;
 if(!Array.isArray(models)||models.length>200)throw Error('官方模型目录无效');
 const seen=new Set();
 const catalog=models.map(model=>{
  if(typeof model.id!=='string'||!model.id||seen.has(model.id)||!Number.isSafeInteger(model.context)||model.context<256||model.context>10000000||typeof model.name!=='string'||!Array.isArray(model.modes)||!model.modes.every(mode=>['chat','work','tocode'].includes(mode))||!Array.isArray(model.input_modalities))throw Error('官方模型元数据无效');
  seen.add(model.id);
  const types={text:['text'],image:IMAGE_MIME_TYPES,audio:AUDIO_MIME_TYPES,video:VIDEO_MIME_TYPES};
  return {id:model.id,name:OFFICIAL_MODEL_NAMES[model.id]||model.name,provider:model.provider||'custom',context:model.context,maxOutput:model.maxOutput||16384,efforts:model.efforts,modes:model.modes,inputTypes:model.input_modalities.flatMap(type=>types[type]||[]),enabled:model.enabled};
 });
 runtimeCatalog=catalog;if(revision!==undefined)runtimeCatalogRevision=revision;return catalog;
}
/** 官方目录声明了输入类型时，按它判断能否看图；目录没给就返回 undefined，交给 detectVision。 */
export function builtinModelVision(id){const model=(runtimeCatalog??BUILTIN_MODELS).find(item=>item.id===id);if(!model||!Array.isArray(model.inputTypes))return undefined;return model.inputTypes.some(type=>String(type).startsWith('image/'));}
let officialConcurrency = 2;
/** Official requests this account may have open at a time, as the service last reported it. */
export const builtinConcurrency = () => officialConcurrency;
export const setBuiltinConcurrency = value => { officialConcurrency = Number.isSafeInteger(value) && value > 0 ? value : 2; };
let officialContextLimit = 0;
/** Context tokens the account's plan allows, as the service last reported it; 0 while unknown. */
export const builtinContextLimit = () => officialContextLimit;
export const setBuiltinContextLimit = value => { officialContextLimit = Number.isSafeInteger(value) && value >= 1024 ? value : 0; };
/** The most an official model may write in one response. */
export const builtinModelMaxOutput = id => (runtimeCatalog ?? BUILTIN_MODELS).find(model => model.id === id)?.maxOutput || 16384;
/** Display name of an official model, from the live catalog when loaded. */
export const builtinModelName = id => (runtimeCatalog ?? BUILTIN_MODELS).find(model=>model.id===id)?.name || id;
export const isBuiltinModel = id => getBuiltinModels().some(model=>model.id===id&&model.enabled!==false);
export const builtinModelAllowed = (id,mode) => {
 // Before the catalog is loaded (a scheduled or relayed run right after launch) the service decides about Claude.
 if(!runtimeCatalog&&isOfficialClaudeModel(id))return true;
 const model=getBuiltinModels().find(item=>item.id===id);return !!model&&model.enabled!==false&&(!model.modes||model.modes.includes(mode));};
let runtimeAuth = null;
export const builtinAuth = cfg => runtimeAuth ?? cfg.tochat ?? {};
export const setBuiltinAuth = auth => {if(runtimeAuth?.authToken!==auth.authToken||runtimeAuth?.baseURL!==auth.baseURL){runtimeCatalog=null;runtimeCatalogRevision=0;officialConcurrency=2;officialContextLimit=0;}runtimeAuth = {...auth};};
