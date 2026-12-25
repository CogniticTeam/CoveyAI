// 电脑控制助手「Covey Computer Use」的客户端。
//
// 桌面端把助手应用的路径交给 createComputerHelper，之后 Computer 工具的截屏和鼠标键盘
// 都经助手执行：屏幕录制和辅助功能权限授给助手，而不是 Covey 本体（和 ChatGPT 的做法一样）。
//
// · 启动：经 Launch Services（open -g -j -a），这样助手是自己的「负责进程」，系统按它的身份判权限；
// · 通信：本机 Unix 套接字，一行一个 JSON；连接后第一条消息带令牌（令牌文件只有本用户可读）；
// · 助手闲置十分钟自己退出，下次用到时再拉起来。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export const HELPER_NAME = 'Covey Computer Use';
const SOCKET_MAX = 100;  // sockaddr_un.sun_path 是 104 字节，留点余量

export class HelperError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

/** 令牌：第一次生成，之后复用（助手每次有连接都重新读文件）。 */
export function ensureToken(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'token');
  let token = '';
  try { token = readFileSync(file, 'utf8').trim(); } catch { /* 还没有 */ }
  if (!/^[0-9a-f]{64}$/.test(token)) {
    token = randomBytes(32).toString('hex');
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
  }
  try { chmodSync(file, 0o600); } catch { /* ignore */ }
  return { file, token };
}

/** 套接字路径：优先放在 dir 里；路径太长（系统限制）时退到临时目录。 */
export function socketPathFor(dir, uid = process.getuid?.() ?? 0, build = '') {
  const name = build ? `helper-${build}.sock` : 'helper.sock';
  const preferred = join(dir, name);
  if (Buffer.byteLength(preferred) <= SOCKET_MAX) return preferred;
  return join(tmpdir(), `covey-cu-${uid}`, name);
}

/**
 * @param {object} o
 * @param {string} o.appPath   助手 .app 的路径
 * @param {string} o.dir       令牌和套接字所在目录（桌面端传 userData/computer-use）
 * @param {() => Promise<string>} [o.prepare]  启动前调用：把助手放到能运行的位置，返回它的内容指纹。
 *   指纹写进套接字名：更新后、或开发版和正式版同时在用时，不会连到另一份助手上。
 * @param {(appPath: string, args: string[]) => Promise<void>} [o.launch]  测试可替换
 * @param {(path: string) => import('node:net').Socket} [o.connect]         测试可替换
 */
export function createComputerHelper({ appPath, dir, prepare = null, launch = launchWithOpen, connect = (p) => createConnection(p), startTimeoutMs = 8000, log = null } = {}) {
  let socket = null;
  let connecting = null;
  let status = null;
  let nextId = 1;
  let buffer = '';
  const pending = new Map();

  let build = '';
  const socketPath = () => socketPathFor(dir, undefined, build);

  async function ready() {
    if (prepare) {
      try { build = await prepare(); }
      catch (e) { throw new HelperError(e?.code || 'start-failed', e?.message); }
    }
    if (!existsSync(appPath)) throw new HelperError('missing', `找不到 ${HELPER_NAME}（${appPath}）`);
  }

  function failAll(err) {
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(err); }
    pending.clear();
  }

  function onData(chunk) {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const p = pending.get(msg?.id);
      if (!p) continue;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new HelperError(msg.code || 'failed', msg.error));
    }
  }

  function send(sock, op, params, timeoutMs) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HelperError('timeout', `${HELPER_NAME} 超过 ${Math.round(timeoutMs / 1000)} 秒没有响应`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      sock.write(`${JSON.stringify({ ...params, id, op })}\n`);
    });
  }

  function tryConnect() {
    return new Promise((resolve, reject) => {
      const sock = connect(socketPath());
      const onError = (e) => { sock.destroy(); reject(e); };
      sock.once('error', onError);
      sock.once('connect', () => { sock.off('error', onError); resolve(sock); });
    });
  }

  async function open() {
    await ready();
    const { file, token } = ensureToken(dir);
    let sock;
    try {
      sock = await tryConnect();
    } catch {
      await launch(appPath, ['--socket', socketPath(), '--token-file', file]);
      const deadline = Date.now() + startTimeoutMs;
      while (!sock) {
        try { sock = await tryConnect(); }
        catch (e) {
          if (Date.now() > deadline) throw new HelperError('start-failed', `${HELPER_NAME} 没能启动：${e?.code || e?.message || e}`);
          await new Promise((r) => setTimeout(r, 150));
        }
      }
    }
    sock.setEncoding('utf8');
    buffer = '';
    sock.on('data', onData);
    sock.on('error', (e) => log?.warn?.('[computer-helper]', e?.message || e));
    sock.on('close', () => {
      if (socket === sock) { socket = null; status = null; }
      failAll(new HelperError('disconnected', `${HELPER_NAME} 断开了连接`));
    });
    status = await send(sock, 'hello', { token }, 5000);
    socket = sock;
    return sock;
  }

  async function ensure() {
    if (socket && !socket.destroyed) return socket;
    if (!connecting) connecting = open().finally(() => { connecting = null; });
    return connecting;
  }

  return {
    appPath,
    get status() { return status; },
    /** 调助手的一个操作；失败抛 HelperError（code 见助手 main.m）。 */
    async call(op, params = {}, { timeoutMs = 20000 } = {}) {
      const sock = await ensure();
      return send(sock, op, params, timeoutMs);
    },
    /** 助手当前的权限状态 { accessibility, screen, version, ... }，助手起不来时抛错。 */
    async refreshStatus() {
      status = await this.call('status', {}, { timeoutMs: 5000 });
      return status;
    },
    /**
     * 另起一份助手只读一次权限状态（--check-status）。屏幕录制刚在系统设置里打开时，
     * 已在运行的助手要重启才看得到，权限引导用这个判断用户是否已经打开了开关。
     */
    async freshStatus({ timeoutMs = 6000 } = {}) {
      await ready();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = join(dir, `check-${process.pid}-${nextId++}.json`);
      await launch(appPath, ['--check-status', file]);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const st = JSON.parse(readFileSync(file, 'utf8'));
          try { rmSync(file, { force: true }); } catch { /* ignore */ }
          return st;
        } catch { await new Promise((r) => setTimeout(r, 100)); }
      }
      throw new HelperError('timeout', `${HELPER_NAME} 没有返回权限状态`);
    },
    /** 已在运行的助手（若有）退出，下次用到时重新启动 —— 权限刚打开后用它让新权限生效。 */
    restart() {
      this.quitIfRunning();
    },
    /** Covey 退出时让已在运行的助手一起退出（没在运行就什么也不做，不会把它拉起来）。 */
    quitIfRunning() {
      if (!socket || socket.destroyed) return;
      try { socket.write(`${JSON.stringify({ id: nextId++, op: 'quit' })}\n`); socket.end(); } catch { /* ignore */ }
      socket = null;
    },
    close() {
      if (socket) { try { socket.end(); } catch { /* ignore */ } }
      socket = null;
    },
  };
}

/**
 * 经 Launch Services 启动（-g 不抢前台，-j 隐藏启动）。-n：总是启动这个路径上的这一份，不因为别处有同名的
 * 助手在运行就转去激活它；同一个套接字上已有助手时，新启动的会自己退出。
 */
function launchWithOpen(appPath, args) {
  return new Promise((resolve, reject) => {
    const p = spawn('open', ['-n', '-g', '-j', '-a', appPath, '--args', ...args], { stdio: 'ignore' });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new HelperError('start-failed', `open 退出码 ${code}`))));
  });
}
