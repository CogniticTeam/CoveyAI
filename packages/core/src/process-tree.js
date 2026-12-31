// POSIX children get their own process group. Windows taskkill walks the live
// parent/child tree. Never signal an inherited group or a caller-supplied PID.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const owned = new WeakSet();

export function spawnOwnedProcess(command, args, options) {
  const proc = spawn(command, args, { ...options, detached: process.platform !== 'win32' });
  owned.add(proc);
  proc.once('close', () => owned.delete(proc));
  return proc;
}

export function signalOwnedProcessTree(proc, signal) {
  if (!proc?.pid || !owned.has(proc)) return false;
  const signalParent = () => {
    try { return owned.has(proc) && proc.kill(signal); } catch { return false; }
  };
  if (process.platform === 'win32') {
    // A numeric PID is no longer safe for taskkill after the parent exits.
    if (proc.exitCode !== null || proc.signalCode !== null) return false;
    try {
      const command = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'taskkill.exe') : 'taskkill';
      const killer = spawn(command, ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', signalParent);
      killer.once('exit', code => { if (code !== 0) signalParent(); });
      killer.unref();
      return true;
    } catch { return signalParent(); }
  }
  try { process.kill(-proc.pid, signal); return true; }
  catch { return signalParent(); }
}

// ---------------------------------------------------------------- commands that cannot outlive Covey
//
// Such a command is tied to Covey by an open pipe (descriptor 3). Its first process is the small fixed script below,
// outside the command's sandbox: it runs the command and leaves a watcher in the same process group. The watcher only
// reads the pipe. A "stop" line asks the group to end and gives it three seconds; a closed pipe ends it at once. The
// system closes the pipe when Covey is gone for whatever reason, a crash included, so there is nothing to clean up later.
//
// No process id is remembered for this: the watcher is itself a member of the group it ends, so that number cannot have
// passed to another program. Programs that left the group (daemons) are found by a mark in their environment. macOS does
// not show the environment of its own system programs, so one of those that also left the group would be missed.
const MARK = 'COVEY_COMMAND_ID';
const STRAYS = process.platform === 'linux'
  ? `for f in $(grep -lsF "${MARK}=$${MARK}" /proc/[0-9]*/environ); do p=\${f#/proc/}; p=\${p%/environ}; [ "$(ps -o pgid= -p $p | tr -d ' ')" = $$ ] || echo $p; done`
  // Reading the environment of every process is slow on a busy computer. Only what is younger than the command can be its own.
  : `young=$(/bin/ps -Ao pid=,pgid=,etime= | /usr/bin/awk -v g=$$ '
      function s(t, a, n) { n = split(t, a, /[-:]/); return n == 4 ? ((a[1] * 24 + a[2]) * 60 + a[3]) * 60 + a[4] : n == 3 ? (a[1] * 60 + a[2]) * 60 + a[3] : a[1] * 60 + a[2] }
      { age[$1] = s($3); group[$1] = $2 }
      END { for (p in age) if (group[p] != g && age[p] <= age[g] + 1) l = l (l ? "," : "") p; print l }')
    [ -z "$young" ] || /bin/ps -ww -E -o pid=,command= -p "$young" | /usr/bin/awk -v m="${MARK}=$${MARK}" 'index($0, m) { print $1 }'`;
// Ends the group first and only then looks for what has left it. On macOS pkill spares its own parents, so the watcher
// goes on; elsewhere the last line of the watcher ends the group.
const END_GROUP = process.platform === 'darwin' ? '/usr/bin/pkill -KILL -g $$' : ':';
const supervisor = merge => `exec 4>&2 2>/dev/null
trap : TERM INT HUP
(
  trap : TERM INT HUP
  exec </dev/null >/dev/null 4>&-
  strays() { ${STRAYS}; }
  while :; do order=; read -r order <&3; [ $? -gt 128 ] || break; done
  if [ "$order" = stop ]; then
    for p in $(strays); do kill -TERM $p; done
    kill -TERM 0
    n=0; while [ $n -lt 30 ] && kill -0 $$; do sleep 0.1; n=$((n+1)); done
  fi
  ${END_GROUP}
  for p in $(strays); do kill -KILL $p; done
  kill -KILL 0
) &
"$@" ${merge ? '2>&1' : '2>&4'} 3<&- 4>&-
exit $?`;
// Git for Windows passes on no extra descriptors, so standard input is the pipe there. taskkill follows the live process
// tree: a program whose parent has already ended is not in it.
const windowsSupervisor = merge => `( while read -r order; do :; done; taskkill //F //T //PID "$(cat /proc/$$/winpid)" ) >/dev/null 2>&1 &
"$@" ${merge ? '2>&1' : ''}
exit $?`;

/**
 * Starts a command that ends with Covey. End it with stopSupervised or endSupervised.
 * @param {{ merge?: boolean, bash?: string }} how
 *   merge: errors go into the output, in the order they were written; bash: Git's Bash, which Windows needs
 */
export function spawnSupervised(command, args, options, { merge = false, bash = '' } = {}) {
  const windows = process.platform === 'win32';
  const proc = spawnOwnedProcess(windows ? bash : '/bin/sh', ['-c', (windows ? windowsSupervisor : supervisor)(merge), 'covey', command, ...args], {
    ...options, env: { ...options.env, [MARK]: randomUUID() }, windowsHide: true, stdio: windows ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  proc.lifeline = windows ? proc.stdin : proc.stdio[3];
  proc.lifeline?.on('error', () => {});
  // The command itself is over: whatever it left running goes with it.
  proc.once('exit', () => proc.lifeline?.destroy());
  return proc;
}

/** Ends the command and everything it started, at once. */
export function endSupervised(proc) {
  if (process.platform === 'win32') signalOwnedProcessTree(proc, 'SIGKILL');
  proc?.lifeline?.destroy();
}

/** Asks the command to end. What is still there after three seconds is ended. */
export function stopSupervised(proc) {
  if (process.platform === 'win32') return endSupervised(proc);
  try { proc?.lifeline?.write('stop\n'); } catch { endSupervised(proc); }
}
