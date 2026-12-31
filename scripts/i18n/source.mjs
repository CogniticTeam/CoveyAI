// Texts written into the code instead of the language files, and keys the files do not have. Part of `npm run check:languages`.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../../packages/desktop/frontend/src/', import.meta.url));
/** Chinese that nobody reads on the screen, or that is there on purpose: names of languages, words to look for, texts for the model. */
const ALLOWED = {
  'i18n/languages.ts': 'names of the languages', 'lib/images/ideas.ts': 'Chinese texts of the ideas; other languages have theirs in the files',
  'lib/plainError.ts': 'words the core uses', 'components/dialog/AccountSection.tsx': 'words the service uses', 'lib/releaseNotes.ts': 'headings of the release notes',
  'components/panel/BrowserPanel.tsx': 'answers to the model; plainError() words them for the person', 'components/dialog/LanguageDialog.tsx': 'search words',
  'lib/chatFileAttachments.ts': 'file name of a screenshot', 'lib/coveyService.ts': 'name of the edition for China', 'lib/messageTurns.ts': 'titles of older branches',
  'lib/smartInput.ts': 'text for the model', 'lib/toolOutput.ts': 'sentences of the core, to be replaced', 'lib/uiFonts.ts': 'a letter to load a font with', 'lib/voice/readAloud.ts': 'recognises the language',
  'components/chat/tool-renderers/TaskCreateRenderer.tsx': 'an answer of the core',
};
const files = readdirSync(src, { recursive: true }).map(String).filter(name => /\.tsx?$/.test(name) && !name.includes('locales'));
function keysOf(language) {
  const keys = new Set();
  (function walk(value, path) {
    for (const [key, item] of Object.entries(value)) {
      const at = path ? `${path}.${key}` : key;
      keys.add(at.replace(/_(?:zero|one|two|few|many|other)$/, ''));
      if (item && typeof item === 'object') walk(item, at);
    }
  })(JSON.parse(readFileSync(join(src, `i18n/locales/${language}.json`), 'utf8')), '');
  return keys;
}
const keys = keysOf('en');

export function sourceProblems() {
  const problems = [];
  // sheets.mjs compares the translated languages; the two Chinese ones that are written by hand are compared here.
  for (const language of ['zh', 'zh-TW']) {
    const own = keysOf(language);
    for (const key of keys) if (!own.has(key)) problems.push(`${language}: no text for ${key}`);
    for (const key of own) if (!keys.has(key)) problems.push(`${language}: ${key} is not in English`);
  }
  for (const name of files) {
    const code = readFileSync(join(src, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, text => text.replace(/[^\n]/g, '')).split('\n').map(line => line.replace(/(^|\s)\/\/.*$/, ''));
    code.forEach((line, index) => {
      const at = `${relative('', name)}:${index + 1}`;
      if (/\p{Script=Han}/u.test(line) && !Object.hasOwn(ALLOWED, name)) problems.push(`${at}: Chinese in the code`);
      if (/\s(?:aria-label|title|placeholder|alt)="[A-Z][a-z]+ [a-z]/.test(line)) problems.push(`${at}: English in the code`);
      // Complete keys only: components that put a prefix in front of theirs use short ones.
      for (const [, key] of line.matchAll(/\bi18n\.t\('([\w-]+(?:\.[\w-]+)+)'/g)) if (!keys.has(key)) problems.push(`${at}: no text for ${key}`);
      if (name === 'lib/serviceError.ts') for (const [, key] of line.matchAll(/'((?:serviceError|authFlow|images|settings|regionNotice)\.[\w.]+)'/g)) if (!keys.has(key)) problems.push(`${at}: no text for ${key}`);
    });
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = sourceProblems();
  console.log(problems.length ? problems.join('\n') : `${files.length} source files: no texts outside the language files`);
  process.exitCode = problems.length ? 1 : 0;
}
