// How a reply in a project's conversation differs from an ordinary one. bridge.js asks here and needs to know no more:
// ordinary conversations get null and run exactly as before.
import { realpathAllowMissing } from '../security.js';
import { projectFolders } from '../tools/shell-sandbox.js';
import { openCopy, pendingChanges } from './copies.js';
import { coordinatorGuide, threadGuide } from './guide.js';
import { changeProject, getProject, settingOf, threadOf } from './store.js';
import { projectTools } from './tools.js';

/** What the coordinator may use besides the project's own tools: looking things up, never changing or running anything. */
const COORDINATOR_TOOLS = ['Read', 'Glob', 'Grep', 'Search', 'RepoMap', 'Git', 'WebSearch', 'WebFetch', 'AskUserQuestion', 'Skill', 'ToolOutput',
  'Word', 'Excel', 'PowerPoint', 'MemorySave', 'MemorySearch', 'MemoryList', 'MemoryForget', 'StartThread', 'ThreadControl', 'ProjectMemory', 'ProjectFiles', 'ProjectView', 'OtherProjects'];

export const projectPart = record => {
  const part = record?.config?.project;
  return part && typeof part.id === 'string' && ['chat', 'thread'].includes(part.role) ? part : null;
};
/** The folder a person knows this conversation by: a thread's copy stands for the folder it was made from. */
export const ownFolderOf = record => projectPart(record)?.folder ?? record?.config?.cwd ?? null;

/** Facts written into shared memory by someone who had read outside text (content-guard.js). */
const memoryFacts = project => { const entry = project.memory.find(item => item.outside); return entry ? { outside: entry.outside } : null; };

/**
 * @returns {null | { cfg: object, cwd: string|null, mode: string|null, options: object, prepare: (signal: AbortSignal) => Promise<void> }}
 *   mode: a permission mode that holds whatever the conversation says
 */
export function projectRun(record) {
  const part = projectPart(record);
  const project = part && getProject(part.id);
  if (!project) return null;
  if (part.role === 'chat') {
    const [folder = null, ...others] = project.folders;
    return {
      cfg: { mcpServers: {}, allowedRoots: others },
      cwd: folder, mode: 'explore', prepare: async () => {},
      options: {
        toolNames: COORDINATOR_TOOLS, loadExtraTools: async () => [], checkpoint: null, computerConsent: null,
        project: { tools: projectTools(project.id, { role: 'chat' }), guide: coordinatorGuide(project), folder, guardFacts: memoryFacts(project) },
      },
    };
  }
  const thread = threadOf(project, record.id);
  if (!thread) return null;
  const copy = thread.access === 'copy';
  const others = project.folders.filter(path => path !== thread.folder), offline = settingOf(project, 'network') === 'off' ? { shellNetworkAccess: false } : {};
  return {
    // A copy keeps the thread to itself: folders opened for every conversation would be shared with the other threads.
    cfg: { ...offline, ...(copy ? { allowedRoots: [] } : thread.access === 'read' ? { allowedRoots: others } : {}) },
    cwd: record.config.cwd ?? null, mode: null,
    prepare: async signal => { if (copy) await openCopy(project.id, thread.id, thread.folder, { signal }); },
    options: {
      ...(copy ? { shellReadable: [thread.folder, ...projectFolders(thread.folder)].map(realpathAllowMissing) } : {}),
      project: {
        tools: projectTools(project.id, { role: 'thread', thread }), guide: threadGuide(project, thread),
        folder: thread.folder, copy, noNetwork: settingOf(project, 'network') === 'off', trusted: () => settingOf(getProject(project.id), 'trusted_folders').includes(thread.folder), guardFacts: memoryFacts(project),
        pending: async paths => (await pendingChanges(project.id, thread.id)).filter(change => !paths?.length || paths.includes(change.path)),
      },
    },
  };
}

/** Set by manager.js: what the model is told with a message, apart from the message. */
let news = () => '';
export function setProjectNews(provider) { news = provider; }
export function projectNews(record, how) {
  const part = projectPart(record);
  return part && getProject(part.id) ? news(record, part, how) : '';
}

/** The person wrote in the project's conversation: the coordinator may go on by itself again. */
export function noteOwnWords(projectId) {
  if (getProject(projectId)?.own_rounds) changeProject(projectId, draft => { draft.own_rounds = 0; }, { touch: false });
}
