// Windows PowerShell as the shell of the command sandbox. Git's Bash cannot start in there before Git 2.98; Windows PowerShell 5.1
// is part of every Windows. It runs the small program below, which takes commands from standard input, one line each:
// "<mark> <the command in base64>". The output of a command ends with "<mark><exit code>|<folder>", as with the other shells (shell.js).
// With "!" as the mark it is the only command, and PowerShell ends with its exit code.
import { utimesSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';

import { spawnOwnedProcess } from '../process-tree.js';

const variable = (env, name) => env[Object.keys(env).find((key) => key.toUpperCase() === name)];
export const powershellPath = (env = process.env) => win32.join(variable(env, 'SYSTEMROOT') ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
/** Without the person's own modules: they lie in Documents, and PowerShell finds no command at all when it cannot list one of these folders. */
export const powershellModules = (env = process.env) => [win32.join(win32.dirname(powershellPath(env)), 'Modules'), variable(env, 'PROGRAMFILES') && win32.join(variable(env, 'PROGRAMFILES'), 'WindowsPowerShell', 'Modules')].filter(Boolean).join(';');

// Text goes through as it is; objects are laid out as a table or list without being cut at the width of a window that is not there.
// PowerShell's own messages go into the output in their place; what a program writes to its error output keeps its own pipe.
// $? is asked for inside the command, because it is about the last statement only. A program's exit code wins over a plain "failed".
// The everyday commands are loaded by name first: looking for one goes through every installed module, which can take half a minute.
const HOST = String.raw`
$PSModuleAutoLoadingPreference='None'
foreach ($n in 'Management','Utility','Security') { Import-Module "$PSHOME\Modules\Microsoft.PowerShell.$n" }
Remove-Variable PSModuleAutoLoadingPreference
$ProgressPreference='SilentlyContinue'
try { [Console]::OutputEncoding=New-Object Text.UTF8Encoding $false } catch { }
try { [Console]::SetError([Console]::Out) } catch { }
$OutputEncoding=New-Object Text.UTF8Encoding $false
foreach ($n in 'Out-File','Set-Content','Add-Content','Export-Csv') { $PSDefaultParameterValues[$n+':Encoding']='utf8' }
$__held=New-Object Collections.ArrayList
function __CoveyLay { if ($__held.Count) { foreach ($l in (($__held | Out-String -Width 4096).TrimEnd() -split '\r?\n')) { [Console]::Out.WriteLine($l.TrimEnd()) }; $__held.Clear() } }
filter __CoveyShow { if ($_ -is [string]) { __CoveyLay; [Console]::Out.WriteLine($_) } else { [void]$__held.Add($_) } }
if ($env:COVEY_ALIVE) {
  $__watch=[powershell]::Create().AddScript({ param($file,$own) $last=''; $same=0
    while ($same -lt 8) { Start-Sleep 5; $now=try { [IO.File]::GetLastWriteTimeUtc($file).Ticks } catch { '' }; if ($now -eq $last) { $same++ } else { $same=0; $last=$now } }
    # First what the command started: only Microsoft's sandbox ends that by itself.
    & "$env:SystemRoot\System32\taskkill.exe" /F /T /PID $own 2>&1 | Out-Null
    [Diagnostics.Process]::GetProcessById($own).Kill() }).AddArgument($env:COVEY_ALIVE).AddArgument($PID)
  [void]$__watch.BeginInvoke(); Remove-Item Env:COVEY_ALIVE
}
while ($null -ne ($__line=[Console]::In.ReadLine())) {
  $__mark,$__code=$__line.Split(' ')
  $global:LASTEXITCODE=0; $global:__done=$true
  try {
    $__code=[scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($__code))+"${'`'}n${'`'}$global:__done=${'`'}$?")
    . $__code | __CoveyShow
    __CoveyLay
  } catch { $global:__done=$false; __CoveyLay; [Console]::Out.WriteLine(($_ | Out-String -Width 4096).TrimEnd()) }
  $__exit=if ($global:__done) { 0 } elseif ($global:LASTEXITCODE) { $global:LASTEXITCODE } else { 1 }
  if ($__mark -eq '!') { [Console]::Out.Flush(); exit $__exit }
  [Console]::Out.WriteLine($__mark+$__exit+'|'+(Get-Location -PSProvider FileSystem).ProviderPath); [Console]::Out.Flush()
}`;

/** The arguments of a PowerShell that waits for commands. It reads no profile and asks nothing. With -EncodedCommand it would write its messages as XML, and late. */
export const powershellArgs = () => ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `Invoke-Expression ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(HOST).toString('base64')}')))`];
export const powershellLine = (command, mark) => `${mark} ${Buffer.from(String(command), 'utf8').toString('base64')}\n`;

const PROXIES = /^(?:https?|all)_proxy$/i;
/**
 * Starts a PowerShell that waits for commands, inside the sandbox of `launch` (prepareShellSandbox) when it has one.
 * Covey touches a file every few seconds. PowerShell ends itself, and with it everything it started in the sandbox, once
 * that stops: after a crash of Covey nobody else would. `direct` leaves out the proxy, which is another program.
 */
export function startPowerShell(launch, { cwd, env, direct = false }) {
  const alive = launch.env.TMPDIR && join(launch.env.TMPDIR, 'covey-alive');
  if (alive) writeFileSync(alive, '');
  const own = Object.fromEntries(Object.entries(env).filter(([name]) => !/^PSModulePath$/i.test(name) && !(direct && PROXIES.test(name))));
  Object.assign(own, { PSModulePath: powershellModules(), ...(alive ? { COVEY_ALIVE: alive } : {}) });
  const program = [powershellPath(), ...powershellArgs()];
  const proc = spawnOwnedProcess(launch.executable || program.shift(), launch.executable ? [...launch.args, ...program] : program, { cwd, env: launch.childEnv(own), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const beat = alive && setInterval(() => { try { const now = new Date(); utimesSync(alive, now, now); } catch { /* the folder is gone, and soon the program */ } }, 4000);
  if (beat) { beat.unref(); proc.once('close', () => clearInterval(beat)); proc.once('error', () => clearInterval(beat)); }
  return proc;
}
/** The one command of a PowerShell that ends with it. */
export function onlyCommand(proc, command) {
  proc.stdin.on('error', () => {}); // it ended before it could read
  proc.stdin.end(powershellLine(command, '!'));
}
