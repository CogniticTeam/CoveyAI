// Servers that arrive with a plugin are someone else's program. They run in the same kind of sandbox as shell commands:
// they can use the network (most exist to reach a service), but write only in the plugin's own folder and cannot
// read credentials, Covey's data or other plugins. Servers the person configured by hand are their own choice and
// are not changed.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { prepareShellSandbox } from './shell-sandbox.js';

const UNREADABLE = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Library/Mail', 'Library/Messages', 'Library/Calendars', 'Library/Mobile Documents'];

export function isolateServer({ command, args = [] }, { directory, home = homedir() }) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Package runners (npx, uvx) keep their caches here instead of in the person's home folder.
  const env = { HOME: directory, npm_config_cache: join(directory, 'npm'), UV_CACHE_DIR: join(directory, 'uv'), UV_TOOL_DIR: join(directory, 'uv-tools'), PIP_CACHE_DIR: join(directory, 'pip'), XDG_CACHE_HOME: join(directory, 'cache'), XDG_DATA_HOME: join(directory, 'data') };
  // No sandbox on this system (Windows): the server still gets its own home folder, and the plugin review says so.
  if (!['darwin', 'linux'].includes(process.platform)) return { command, args, cwd: directory, env };
  const sandbox = prepareShellSandbox(directory, { enabled: true, roots: [directory], networkAccess: true, home, scratchParent: directory, alsoProtected: UNREADABLE.map((path) => join(home, path)), readable: args.filter((arg) => arg.startsWith('/')) });
  return { command: sandbox.executable, args: [...sandbox.args, command, ...args], cwd: directory, env: { ...env, TMPDIR: sandbox.env.TMPDIR, TMP: sandbox.env.TMP } };
}
