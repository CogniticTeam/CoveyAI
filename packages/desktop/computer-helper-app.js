// 电脑控制助手「Covey Computer Use.app」放在哪里运行。
//
// 安装包里的助手在 Covey.app/Contents/Helpers。直接从那里运行时，macOS 查「屏幕录制」会把它算成外层的
// Covey.app（tccd：Sub:{com.cocode.desktop}），而系统设置里开的是「Covey Computer Use」，于是用户开了也永远
// 查不到。「辅助功能」没有这个问题，所以只有录屏一直显示未开启。
//
// 所以先把助手原样拷到 userData/computer-use/ 再运行：签名不变，系统按助手自己的身份认，
// 已有的授权继续有效，更新 Covey 后也不用重新授权。拷贝只在内容变了或被删掉时才做。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** 在另一个 .app 里面：系统会把它的录屏权限算到外层应用头上。 */
export const insideAnotherApp = path => /\.app\//.test(`${dirname(path)}/`);

/** 助手的内容指纹：可执行文件、Info.plist 和签名清单。读不到时返回空串。 */
export function helperBuildId(appPath, name = basename(appPath, '.app')) {
  try {
    const hash = createHash('sha256');
    for (const file of [join('MacOS', name), 'Info.plist', join('_CodeSignature', 'CodeResources')]) {
      hash.update(readFileSync(join(appPath, 'Contents', file)));
    }
    return hash.digest('hex').slice(0, 12);
  } catch { return ''; }
}

const ditto = (from, to) => new Promise((resolve, reject) => {
  execFile('/usr/bin/ditto', ['--noqtn', from, to], error => (error ? reject(error) : resolve()));
});

/**
 * @param {object} o
 * @param {string} o.source  随 Covey 一起装的助手（开发时是 native/build 里构建出来的）
 * @param {string} o.dir     userData/computer-use
 */
export function createHelperApp({ source, dir, copy = ditto }) {
  const appPath = insideAnotherApp(source) ? join(dir, basename(source)) : source;
  let running = null;

  async function install(id) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const next = join(dir, `.next-${process.pid}.app`);
    const old = join(dir, `.old-${process.pid}.app`);
    rmSync(next, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
    try {
      // 先拷到旁边（可执行文件名不变，只是外壳临时改名），核对无误再换上，中途失败不会留下半个助手。
      await copy(source, next);
      if (helperBuildId(next, basename(source, '.app')) !== id) throw new Error('copied helper does not match');
      if (existsSync(appPath)) renameSync(appPath, old);
      renameSync(next, appPath);
    } finally {
      rmSync(next, { recursive: true, force: true });
      if (existsSync(appPath)) rmSync(old, { recursive: true, force: true });
      else if (existsSync(old)) renameSync(old, appPath);
    }
  }

  async function check() {
    const id = helperBuildId(source);
    if (!id) throw Object.assign(new Error(`找不到 ${basename(source, '.app')}（${source}）`), { code: 'missing' });
    if (appPath !== source && helperBuildId(appPath) !== id) {
      try { await install(id); }
      catch (error) { throw Object.assign(new Error(`${basename(source, '.app')} 没能安装：${error?.message || error}`), { code: 'start-failed' }); }
    }
    return id;
  }

  return {
    source,
    appPath,
    name: basename(source, '.app'),
    /** 每次启动助手前调用：确保要运行的那份存在且是当前版本。返回内容指纹。 */
    prepare() { return (running ??= check().finally(() => { running = null; })); },
  };
}
