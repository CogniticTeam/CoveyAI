#!/usr/bin/env node
// Refuse real credentials in the repository. Findings are printed masked: a scan must never leak what it finds.
//   node scripts/scan-secrets.mjs            tracked files in the working tree
//   node scripts/scan-secrets.mjs --staged   the index only (pre-commit hook)
//   node scripts/scan-secrets.mjs --history  every line ever added on any local ref (CI, before publishing)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export const RULES = [
  ['DeepSeek / OpenAI-style key', /\bsk-(?:proj-|ant-[a-z0-9]+-)?[A-Za-z0-9_-]{24,}/g],
  ['Resend API key', /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{16,}/g],
  ['Zhipu API key', /\b[0-9a-f]{32}\.[A-Za-z0-9]{16}\b/g],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/g],
  ['Slack token', /\bxox[abprs]-[0-9]{6,}-[A-Za-z0-9-]{10,}/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Private key block', /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\s*\n?\s*[A-Za-z0-9+/]{60,}/g],
];

// Files that only ever hold secrets: refuse them by name whatever they contain.
export const SECRET_FILES = [/(^|\/)\.dev\.vars$/, /(^|\/)\.env(\.[^/]*)?$/, /(^|\/)bindings(\.[^/]*)?\.json$/, /\.p8$/, /(^|\/)AuthKey_[A-Z0-9]+\.p8$/, /(^|\/)id_(rsa|ed25519|ecdsa)$/];
const SECRET_FILE_EXCEPTIONS = [/\.env\.example$/, /\.env\.sample$/];

// Obvious fixtures: repeated or sequential characters and words that mark test data.
const FIXTURE = /(abcdefg|1234567|0000000|xxxxxx|XXXXXX|AAAAAAAA|fixture|example|dummy|placeholder|redacted|test-?key|fake)/i;

export function mask(value) {
  return value.length <= 10 ? '*'.repeat(value.length) : `${value.slice(0, 4)}…${value.slice(-2)} (${value.length} chars)`;
}

export function findSecrets(text) {
  const hits = [];
  for (const [rule, pattern] of RULES) {
    for (const match of text.matchAll(pattern)) {
      if (FIXTURE.test(match[0])) continue;
      hits.push({ rule, value: match[0], index: match.index });
    }
  }
  return hits;
}

export const isSecretFile = path => SECRET_FILES.some(rule => rule.test(path)) && !SECRET_FILE_EXCEPTIONS.some(rule => rule.test(path));

const git = (args, options = {}) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...options });
const lineOf = (text, index) => text.slice(0, index).split('\n').length;
const binary = text => text.includes('\0');

function scanTree(staged) {
  const files = (staged ? git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']) : git(['ls-files', '-z'])).split('\0').filter(Boolean);
  const findings = [];
  for (const file of files) {
    if (isSecretFile(file)) { findings.push({ where: file, rule: 'File that holds secrets', value: '' }); continue; }
    let text;
    try { text = staged ? git(['show', `:${file}`]) : readFileSync(join(root, file), 'utf8'); } catch { continue; }
    if (binary(text)) continue;
    for (const hit of findSecrets(text)) findings.push({ where: `${file}:${lineOf(text, hit.index)}`, rule: hit.rule, value: hit.value });
  }
  return findings;
}

function scanHistory() {
  const findings = [];
  const seen = new Set();
  const log = git(['log', '--all', '-p', '--no-color', '--no-ext-diff', '--format=commit %h', '-U0']);
  let commit = '', file = '';
  for (const line of log.split('\n')) {
    if (line.startsWith('commit ')) { commit = line.slice(7); continue; }
    if (line.startsWith('+++ ')) {
      file = line.slice(4).replace(/^b\//, '');
      if (file !== '/dev/null' && isSecretFile(file) && !seen.has(`file:${file}`)) { seen.add(`file:${file}`); findings.push({ where: `${commit} ${file}`, rule: 'File that holds secrets', value: '' }); }
      continue;
    }
    if (!line.startsWith('+') || binary(line)) continue;
    for (const hit of findSecrets(line)) {
      if (seen.has(hit.value)) continue;
      seen.add(hit.value);
      findings.push({ where: `${commit} ${file}`, rule: hit.rule, value: hit.value });
    }
  }
  return findings;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const mode = process.argv.includes('--history') ? 'history' : process.argv.includes('--staged') ? 'staged' : 'tree';
  const findings = mode === 'history' ? scanHistory() : scanTree(mode === 'staged');
  if (findings.length) {
    console.error(`Secret scan (${mode}) found ${findings.length} possible credential(s):`);
    for (const item of findings) console.error(`  ${item.where}  ${item.rule}${item.value ? `  ${mask(item.value)}` : ''}`);
    console.error('\nMove the value to the server credentials (bindings.json / LoadCredential) or a git-ignored .dev.vars.');
    console.error('If it was ever pushed, treat it as leaked: revoke it at the provider first, then clean history.');
    process.exit(1);
  }
  console.log(`Secret scan (${mode}): no credentials found.`);
}
