// Where Office files are read from and saved to.
//
// A person's own file is never written over: changes to it go to a new file next to it. Covey only updates a file in
// place when its content is still exactly what Covey last wrote there, which a small ledger of hashes records. Once
// somebody has changed the file in Word or WPS, it counts as theirs.
//
// A file also stays as it is for the answer that made it: another conversation, a branch, or an answer that is asked
// for again gets a new name, so every file card keeps the file it was shown with.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { isTemporarySessionId } from '../asapi/temporary-sessions.js';
import { TORA_DIR } from '../config.js';
import { cachedRoots, realpathAllowMissing, resolveInRoots } from '../security.js';

export const OFFICE_KINDS = { docx: 'Word', xlsx: 'Excel', pptx: 'PPT' };
export const MAX_OFFICE_BYTES = 80 * 1024 * 1024;
export const officeKind = path => { const kind = extname(String(path ?? '')).slice(1).toLowerCase(); return Object.hasOwn(OFFICE_KINDS, kind) ? kind : null; };

const ledgerPath = () => join(TORA_DIR, 'asapi', 'office-files.json');
const KEEP = 500;
const hash = data => createHash('sha256').update(data).digest('hex');
function ledger() { try { const list = JSON.parse(readFileSync(ledgerPath(), 'utf8')); return Array.isArray(list) ? list : []; } catch { return []; } }
/** Files a temporary chat made. The files stay, but nothing about the chat is written to disk. */
const unsaved = new Map();
function remember(path, data, owner) {
  const entry = { path, sha: hash(data), ...(owner ? { session: owner.session, reply: owner.reply } : {}) };
  if (isTemporarySessionId(owner?.session)) { unsaved.set(path, entry); return; }
  unsaved.delete(path);
  try {
    const list = [entry, ...ledger().filter(item => item?.path !== path)].slice(0, KEEP);
    mkdirSync(dirname(ledgerPath()), { recursive: true });
    const temp = `${ledgerPath()}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(list), { mode: 0o600 });
    renameSync(temp, ledgerPath());
  } catch { /* Without the entry the next change is simply saved as a copy. */ }
}
/**
 * Whether this answer may write over a file. `made`: it is a new file that happens to have the name of an existing one,
 * rather than a change to that file. ctx.fileOwner: { session, reply, isShown(reply) }; none outside the desktop app.
 */
function mayReplace(path, ctx, made) {
  const entry = unsaved.get(path) ?? ledger().find(item => item?.path === path), owner = ctx?.fileOwner;
  try { if (!entry || entry.sha !== hash(readFileSync(path))) return false; } catch { return false; }
  if (!entry.session || !owner) return !entry.session && !owner;
  return entry.session === owner.session && (entry.reply === owner.reply || (!made && owner.isShown(entry.reply)));
}

const rootsOf = ctx => (ctx?.sandboxRoots?.length ? ctx.sandboxRoots : cachedRoots(ctx?.cwd));
export function resolvePath(path, ctx) {
  const result = resolveInRoots(path, rootsOf(ctx));
  if (!result.ok) throw Object.assign(new Error(result.reason), { kind: 'outside-workspace' });
  return result.path;
}
export function shownPath(path, ctx) {
  const root = rootsOf(ctx)[0];
  const short = root && relative(root, path);
  return short && !short.startsWith('..') && !isAbsolute(short) ? short : path;
}

const NAMES = { docx: 'Word（.docx）', xlsx: 'Excel（.xlsx）', pptx: 'PPT（.pptx）' };
/** Finds the file to read: inside the workspace, or one the person attached to this conversation. */
export function openSource(path, kind, ctx) {
  const extension = extname(String(path ?? '')).toLowerCase();
  if (extension !== `.${kind}`) throw new Error(`path 要指向 ${NAMES[kind]} 文件${/^\.(?:doc|xls|ppt)$/.test(extension) ? '。旧格式请先在 Office 或 WPS 里另存为新格式' : /^\.(?:docm|xlsm|pptm)$/.test(extension) ? '。带宏的文件暂不支持' : ''}`);
  const attached = (typeof ctx.attachedFiles === 'function' ? ctx.attachedFiles() : []).filter(file => officeKind(file.path) === kind);
  const inside = resolveInRoots(path, rootsOf(ctx));
  let file = inside.ok && existsSync(inside.path) ? inside.path : null;
  if (!file) file = attached.find(item => item.path === path || realpathAllowMissing(item.path) === path)?.path ?? attached.findLast(item => item.name === path || item.name === basename(path))?.path ?? null;
  if (!file) throw Object.assign(new Error(inside.ok ? `找不到文件：${path}` : inside.reason), { kind: inside.ok ? 'not-found' : 'outside-workspace' });
  const stat = statSync(file);
  if (!stat.isFile()) throw new Error(`${path} 不是文件`);
  if (stat.size > MAX_OFFICE_BYTES) throw new Error('文件超过 80 MB，无法处理');
  const data = readFileSync(file);
  if (data.length > 8 && data.readUInt32BE(0) === 0xd0cf11e0) throw new Error('文件有密码保护或是旧格式，请先在 Office 或 WPS 里去掉密码，或另存为新格式');
  return { path: file, data, inside: inside.ok && file === inside.path };
}

function free(path) {
  if (!existsSync(path)) return path;
  const extension = extname(path);
  const base = path.slice(0, -extension.length).replace(/ \(\d+\)$/, '');
  for (let number = 2; ; number++) if (!existsSync(`${base} (${number})${extension}`)) return `${base} (${number})${extension}`;
}

/** Names a new or changed file. source: the file being changed, if any. */
export function targetFor(requested, kind, ctx, source) {
  if (requested) {
    if (extname(requested).toLowerCase() !== `.${kind}`) throw new Error(`文件名要以 .${kind} 结尾`);
    // eslint-disable-next-line no-control-regex
    if (/[<>:"|?*\u0000-\u001f]/.test(basename(requested)) || /[. ]$/.test(basename(requested, extname(requested)))) throw new Error('文件名含有 Windows 不支持的字符');
    const path = resolvePath(requested, ctx);
    return existsSync(path) && !mayReplace(path, ctx, path !== source?.path) ? free(path) : path;
  }
  if (source.inside && mayReplace(source.path, ctx, false)) return source.path;
  const folder = source.inside ? dirname(source.path) : rootsOf(ctx)[0];
  const language = ctx.officeLanguage;
  const mark = language === 'en-US' ? ' (edited)' : language === 'zh-TW' ? '（修改版）' : '（修改版）';
  const base = basename(source.path, extname(source.path));
  return free(resolvePath(join(folder, `${base.includes(mark) ? base : base + mark}.${kind}`), ctx));
}

/** Saves in one step, so a crash never leaves half a file. A file open in Office on Windows is saved beside it. */
export function saveOffice(path, data, ctx, source) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.covey-${randomUUID()}.tmp`);
  let target = path;
  try {
    writeFileSync(temp, data, { flag: 'wx' });
    const place = () => {
      if (existsSync(target)) {
        if (!lstatSync(target).isFile() || !mayReplace(target, ctx, target !== source?.path)) target = free(target);
        else { renameSync(temp, target); return; }
      }
      // A hard link fails when somebody created the name meanwhile; a rename would replace their file.
      try { linkSync(temp, target); } catch (error) {
        if (error.code === 'EEXIST') { target = free(target); place(); return; }
        if (existsSync(target)) target = free(target);
        renameSync(temp, target);
      }
    };
    try { place(); } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || !existsSync(target)) throw error;
      target = free(target);
      renameSync(temp, target);
    }
  } finally { rmSync(temp, { force: true }); }
  remember(target, data, ctx?.fileOwner);
  return target;
}
