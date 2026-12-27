// What a session that was not started by hand in this app needs to be continued here.
import { loadConfig } from '../config.js';
import { modelAllowedInSession } from '../workspace-models.js';
import { listAgents, listSessionRecords } from './store.js';

/**
 * The model an imported session goes on with: the one last used on this computer.
 * The bare default (credential_id '') is the CLI endpoint in config.json, which the app may never
 * use (a stale key there answers "401 Incorrect API key").
 */
function desktopModelChoice() {
  // Imported sessions belong to Corvo, so a model that only Covey offers is passed over.
  const own = listSessionRecords().filter(record => (record.origin?.type || 'user') === 'user' && record.config?.chat_model_config?.model
    && modelAllowedInSession({ ...record.config, workspace_mode: undefined }));
  const pick = own.find(record => record.config.application_mode !== 'tochat') || own[0];
  if (!pick) return null;
  return {
    chat_model_config: structuredClone(pick.config.chat_model_config),
    ...(pick.config.model_source ? { model_source: pick.config.model_source } : {}),
  };
}

function isBareDefaultModel(config) {
  const model = config?.chat_model_config;
  return !model || (!model.credential_id && model.type === 'openai_compatible' && model.model === loadConfig().model);
}

/** Moves an imported session off the bare default model onto the desktop's choice. */
export function adoptDesktopModel(record) {
  if (!isBareDefaultModel(record.config)) return false;
  const choice = desktopModelChoice();
  if (!choice || isBareDefaultModel(choice)) return false;
  Object.assign(record.config, choice);
  return true;
}

export function defaultAgent() {
  const agents = listAgents();
  return (agents.find(agent => agent.builtin) || agents[0])?.id;
}
