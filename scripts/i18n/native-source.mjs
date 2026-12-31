// The English of everything the main process shows, and of the image ideas, taken from the modules that hold it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { guideStrings } from '../../packages/desktop/computer-permission-text.js';
import { overlayStrings } from '../../packages/desktop/computer-overlay.js';
import { powerPrompts } from '../../packages/desktop/power.js';
import { IDEAS, SERVICE_IDEAS } from '../../packages/desktop/frontend/src/lib/images/ideas.ts';

/** English of COPY.en in notification-content.js, as sentences with places to fill in. */
const NOTIFICATIONS = {
  comma: ', ', colon: ': ', stop: '. ', andMore: '{names} and more',
  empty: 'The reply has no text. Click to view it.', code: 'The answer is a block of code. Click to view it.',
  temporary: 'Temporary chat', temporaryDone: 'The reply is ready',
  failed: 'Something went wrong', limit: 'Stopped at the step limit before finishing. Click to continue.',
  briefFailed: 'The brief was not created', approval: 'Needs your approval', question: 'Needs your answer',
  computerAccess: 'Needs your permission: screen recording and accessibility access to use this computer',
  tools: {
    Bash: 'run a command', Read: 'read a file', Write: 'write a file', Edit: 'edit a file', Git: 'run a Git command', Computer: 'use this computer',
    Browser: 'use the browser', WebPreview: 'preview a page', WebFetch: 'read a web page', WebSearch: 'search the web', Checkpoint: 'manage checkpoints',
    MemorySave: 'save a memory', MemoryForget: 'delete a memory', Subagent: 'run a subagent', AgentRun: 'run a subagent', mcp: 'use {tool} from {server}', other: 'perform an action',
  },
  targets: {
    Bash: 'run {target}', Read: 'read {target}', Write: 'write {target}', Edit: 'edit {target}', Git: 'run {target}', Computer: 'use {target}',
    Browser: 'open {target} in the browser', WebPreview: 'preview {target}', WebFetch: 'read {target}',
  },
  reasons: {
    auth: 'the model’s API key is missing or invalid', signin: 'your sign-in has expired, sign in again', permission: 'you don’t have access to this model', missing: 'the model or endpoint was not found',
    rate: 'too many requests or not enough quota, try again later', server: 'the model service is unavailable, try again later',
    network: 'can’t reach the model service, check your network', context: 'the conversation is too long for this model',
    disk: 'the disk is full', blocked: 'blocked by a rule', unknown: 'the task stopped unexpectedly, click to view it',
  },
};
const COUNTED = { images: ['Created {n} image', 'Created {n} images'], files: ['Updated {n} file: {names}', 'Updated {n} files: {names}'], questions: ['{n} question', '{n} questions'] };

export function copyFileTexts(root) {
  const json = name => JSON.parse(readFileSync(join(root, 'packages/desktop', name), 'utf8'));
  const list = [], menu = json('native-locales.json'), consent = json('region-consent-locales.json');
  const add = (target, note, value, chinese, path = []) => {
    if (value && typeof value === 'object') { for (const [key, item] of Object.entries(value)) add(target, note, item, chinese?.[key], [...path, key]); return; }
    list.push({ target, path: path.join('\u001f'), key: `@${note}.${path.join('.')}`, english: value, chinese });
  };
  for (const text of Object.keys(menu.en)) list.push({ target: 'menu', path: text, key: '@menu', english: text, chinese: menu['zh-TW'][text] });
  for (const text of Object.keys(consent.zh)) if (!(text in menu.en)) list.push({ target: 'menu', path: text, key: '@region-notice', english: text, chinese: consent.zh[text] });
  add('overlay', 'computer-in-use', overlayStrings('en-US'), overlayStrings('zh'));
  add('permissions', 'mac-permission-guide', guideStrings('en-US'), guideStrings('zh'));
  add('power', 'mac-password-prompt', powerPrompts('en'), powerPrompts('zh'));
  add('notifications', 'notification', NOTIFICATIONS);
  for (const [path, [one, other]] of Object.entries(COUNTED)) list.push({ target: 'notifications', path, key: `@notification.${path}`, english: { one, other }, forms: 'native' });
  const ideas = { ...Object.fromEntries(IDEAS.map(({ id, title, prompt }) => [id, [title[2], prompt[2]]])), ...SERVICE_IDEAS };
  for (const [id, title] of [['photo', 'Photos'], ['illustration', 'Illustration'], ['design', 'Design']]) list.push({ target: 'locale', path: ['images', 'ideaCategory', id].join('\u001f'), key: `images.ideaCategory.${id}`, english: title });
  for (const [id, [title, prompt]] of Object.entries(ideas)) for (const [name, text] of [['title', title], ['prompt', prompt]])
    list.push({ target: 'locale', path: ['images', 'ideas', id, name].join('\u001f'), key: `images.idea.${name}`, english: text });
  return list;
}
