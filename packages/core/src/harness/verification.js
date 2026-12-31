// What is known about the correctness of the work, from observed tool results only.
//
// The model's own "done" is never evidence. This module watches edits and check commands, keeps the
// status shown on the changed-files card, adds short notes where a result is easy to misread, and says
// before a run ends what is still open. It runs nothing itself.
import { existsSync } from 'node:fs';
import { contentToText, excerptChars } from '../context.js';
import { redact } from '../security.js';
import { codeCheckHint, emptyNodeTestReason, fileOnlyNodeTestRun, isSourcePath, nodeDiscoveryNameHint, verificationCommand, isTestCommand, observedTestRun, zeroCaseGuidance } from '../tools/verification-feedback.js';
import { checkKind, projectChecks } from './project-checks.js';

const MAX_COMPLETION_CHECKS = 10;
const MAX_FAILING_ASKS = 3;
const MAX_RECORDED_CHECKS = 12;
/** Commands that run the project's own code. Not a check by name, but somebody has looked at what the change does. */
const RUNS_CODE = /(?:^|[;&|(]\s*|\s)(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+\S+|start)|(?:node|python3?|deno|bun|ruby|php|tsx)\s+(?!-v\b|--version\b)\S+|go\s+run|cargo\s+run|swift\s+run|curl\s[^\n]*(?:localhost|127\.0\.0\.1))/;
// The person decided that nothing is to be run; reminding the model would argue with them.
const NO_CHECKS_WANTED = /(?:不用|不要|别|无需|不必|先不|勿)[^，。；！？\n]{0,6}(?:测试|验证|运行|跑|编译|构建|检查)|\b(?:don'?t|do not|no need to|without|skip(?:ping)?)\s+(?:\w+\s+){0,2}(?:run|test|build|verif|check|compil)\w*|\bno tests?\b/i;

/**
 * @param {object} opts
 * @param {boolean} opts.enabled        desktop harness runs
 * @param {boolean} opts.asksAtEnd      compare the claim with the evidence before the run ends
 * @param {object}  opts.context        the run's tool context (cwd, sandboxRoots, cfg)
 * @param {object}  opts.metrics        run counters
 * @param {object}  opts.holder         receives `verification`, the summary stored with the reply
 * @param {string}  opts.request        the person's current request
 * @param {(tool: string, args: object) => 'allow'|'ask'|'deny'} opts.permission
 * @param {() => Array} opts.readTasks
 */
export function createVerification({ enabled, asksAtEnd, context, metrics, holder, request = '', permission, readTasks, resumed: resumedRun, resume, emit = () => {} }) {
  if (enabled && resume) {
    const { testStatus, files, lastCheck } = resume;
    holder.verification = { testStatus, projectChecksPassed: 0, resumed: { files: [...files], lastCheck } };
  }
  let lastPassingCheck = null, lastObservedTest = null, nodeTestCwd = null, advisedSinceCheck = false;
  /** Failed test runs that have not passed since, by command. */
  const failingTests = new Map();
  const changedPaths = new Set();
  let lastSourcePath = '', checkedAt = -1; // value of appliedEdits when a check last ran
  let checks = [];
  const mayRun = command => permission('Bash', { command }) !== 'deny';
  const stillFailing = () => [...failingTests.values()].some(test => test.edits === metrics.appliedEdits);
  const observedCommand = args => String(args?.command ?? '');

  function recordCheck(kind, command, status) {
    checkedAt = metrics.appliedEdits;
    const shown = excerptChars(redact(command), 200);
    checks = [...checks.filter(check => check.command !== shown), { kind, command: shown, status }].slice(-MAX_RECORDED_CHECKS);
    if (holder.verification) holder.verification.checks = checks;
    emit({ type: 'verification-completed', kind, command: shown, status });
  }

  const insertAfterFirstLine = (res, note) => {
    const end = res.result.indexOf('\n'), split = end < 0 ? res.result.length : end;
    res.result = res.result.slice(0, split) + '\n' + note + res.result.slice(split);
  };

  /** @returns {'test'|'types'|'lint'|'build'|null} */
  function kindOf(name, args) {
    if (name !== 'Bash') return null;
    const command = observedCommand(args);
    return isTestCommand(verificationCommand(command)) || observedTestRun(command, 'exit_code: 0\n', true) ? 'test' : checkKind(command);
  }

  /** Reads one finished call. Returns whether it was a test run that reached its end. */
  function observe({ id, name, args, res, appliedEdit, changedBeforeHook }) {
    if (appliedEdit) changedPaths.add(redact(String(args.path)));
    if (!enabled) return false;
    const source = appliedEdit && isSourcePath(args.path);
    if (source || (holder.verification && (appliedEdit || changedBeforeHook))) {
      const resumed = holder.verification?.resumed;
      const path = source ? redact(args.path) : null;
      if (path) lastSourcePath = String(args.path);
      if (resumed && path && !resumed.files.includes(path)) resumed.files.push(path);
      checks = []; // they were about the code before this edit
      holder.verification = { testStatus: 'not-run', projectChecksPassed: 0, ...(resumed && { resumed }) };
      res.verificationEvent = { id, type: 'edit', ...(path && { path }) };
    }
    const cwd = context.cwd;
    const ranBash = name === 'Bash' && /^exit_code: -?\d+\n/.test(res.result);
    // Still running in the background: no result yet, until BackgroundCommand reports one.
    const interruptedBash = name === 'Bash' && /^(?:命令超时|命令在 .*已转到后台|已在后台运行|命令已被用户中止|命令执行结果未知|exit_code: null\n)/.test(res.result);
    const check = ranBash || interruptedBash ? verificationCommand(args.command) : null;
    const isTest = isTestCommand(check);
    const observed = name === 'Bash' ? observedTestRun(args?.command, res.result, res.ok) : null;
    if (observed) {
      const key = `${cwd}\n${observed.key}`;
      failingTests.delete(key);
      if (observed.status === 'failed') failingTests.set(key, { command: args.command, edits: metrics.appliedEdits, cwd });
      else if (observed.whole) for (const [other, test] of failingTests) if (test.cwd === cwd) failingTests.delete(other);
    }
    const emptyTest = isTest && res.ok && emptyNodeTestReason(res.result);
    const fileOnly = isTest && res.ok && !emptyTest && fileOnlyNodeTestRun(res.result, check, cwd);
    if (holder.verification && isTest) {
      const emptyPytest = check.includes('pytest') && /^exit_code: 5\n/.test(res.result) && /\bno tests (?:ran|collected)\b/i.test(res.result);
      holder.verification.testStatus = interruptedBash ? 'incomplete'
        : emptyTest || emptyPytest ? 'no-tests' : fileOnly ? 'file-only' : res.ok ? 'passed' : 'failed';
      // A part that passes does not outweigh a wider run that fails on the same code.
      if (holder.verification.testStatus === 'passed' && stillFailing()) holder.verification.testStatus = 'failed';
      const lastCheck = { command: redact(args.command), status: holder.verification.testStatus };
      if (holder.verification.resumed) holder.verification.resumed.lastCheck = lastCheck;
      res.verificationEvent = { id, type: 'check', ...lastCheck };
    }
    if (holder.verification && !isTest && observed?.status === 'failed') holder.verification.testStatus = 'failed';
    if (isTest) nodeTestCwd = check[0] === 'node' ? cwd : null;
    if (ranBash && isTest && !emptyTest && !fileOnly && !/missing script|no test specified|command not found|no tests (?:ran|collected)|file or directory not found/i.test(res.result)) {
      lastObservedTest = { cwd, command: args.command, nodeTest: check[0] === 'node' };
    }
    const kind = ranBash || interruptedBash ? observed || isTest ? 'test' : checkKind(args.command) : null;
    if (kind) recordCheck(kind, args.command, interruptedBash ? 'incomplete' : emptyTest ? 'no-tests' : fileOnly ? 'file-only' : (observed ? observed.status === 'passed' : res.ok) ? 'passed' : 'failed');
    if (ranBash && res.ok && RUNS_CODE.test(observedCommand(args))) checkedAt = metrics.appliedEdits;
    addNote({ name, args, res, appliedEdit, check: interruptedBash ? null : check, isTest, emptyTest, fileOnly });
    return Boolean(isTest && ranBash);
  }

  function addNote({ name, args, res, appliedEdit, check, isTest, emptyTest, fileOnly }) {
    if (check && res.ok && !emptyTest && !fileOnly) {
      const key = JSON.stringify([context.cwd, check, Boolean(args.reset)]);
      const count = lastPassingCheck?.key === key ? lastPassingCheck.count + 1 : 1;
      lastPassingCheck = { key, count };
      if (isTest) advisedSinceCheck = false;
      const outcome = count === 1 ? '本次验证命令已通过。' : `同一验证命令已连续通过 ${count} 次。`;
      const note = outcome + '仅在相关内容又有改动或任务要求重复采样时重跑。请处理其余要求，全部满足后直接答复。';
      res.result = res.result.replace('exit_code: 0\n', `exit_code: 0\n[Covey Harness] ${note}\n`);
      return;
    }
    lastPassingCheck = null;
    if (emptyTest) {
      metrics.emptyTestRuns++;
      const next = emptyTest === 'zero' && check[0] === 'node' ? zeroCaseGuidance : '';
      res.result = res.result.replace('exit_code: 0\n', 'exit_code: 0\n[Covey Harness] 此次没有执行测试断言（零用例、跳过或待办），请核对测试发现路径及实际运行的用例。' + next + '\n');
    } else if (fileOnly) {
      metrics.fileOnlyNodeChecks++;
      res.result = res.result.replace('exit_code: 0\n', 'exit_code: 0\n[Covey Harness] 本次通过项仅列出文件级结果。顶层断言可能已执行；要验证所需行为，请核对断言，或运行包含具名用例的实际测试文件。\n');
    } else if (appliedEdit && !advisedSinceCheck && isSourcePath(args.path) && !res.result.includes('\nNode 语法检查：')) {
      const hint = codeCheckHint(args.path, context, lastObservedTest, (tool, input) => {
        const behavior = permission(tool, input);
        return behavior === 'allow' || (tool === 'Bash' && behavior === 'ask');
      });
      if (!hint) return;
      nodeTestCwd = hint.nodeTest ? context.cwd : null;
      metrics.verificationHints++;
      advisedSinceCheck = true;
      insertAfterFirstLine(res, hint.text);
    } else if (appliedEdit && name === 'Write' && nodeTestCwd === context.cwd && res.meta?.diff?.startsWith('--- /dev/null\n')) {
      const hint = nodeDiscoveryNameHint(args.path);
      if (hint) insertAfterFirstLine(res, hint);
    }
  }

  const tasksAtStart = new Map(readTasks().map(task => [task.id, task.state]));
  /** Tasks this run took up and left open. A plan nobody started is not unfinished work. */
  function openWork() {
    const tasks = readTasks();
    const moved = tasks.filter(task => task.state !== 'pending' && (resumedRun || task.state !== tasksAtStart.get(task.id)));
    if (!moved.length) return [];
    // Touching an earlier task takes up the rest of that list too.
    const earlierList = moved.some(task => tasksAtStart.has(task.id));
    return tasks.filter(task => task.state === 'in_progress' || (task.state === 'pending' && (earlierList || !tasksAtStart.has(task.id))));
  }

  /** Code was changed, nothing at all has been run since, and the project has a check that may be run. */
  function uncheckedChange() {
    if (!lastSourcePath || checkedAt === metrics.appliedEdits || NO_CHECKS_WANTED.test(request)) return null;
    const root = context.sandboxRoots?.[0];
    if (!root || !existsSync(root)) return null;
    let found = [];
    try { found = projectChecks(root, lastSourcePath); } catch { return null; }
    const usable = found.map(check => check.directory ? { ...check, command: `cd ${JSON.stringify(check.directory)} && ${check.command}` } : check)
      .filter(check => mayRun(check.command));
    return usable.length ? usable.slice(0, 2).map(check => check.command) : null;
  }

  // Before a run ends, compare the claim with what was observed. Another turn is asked for
  // only while each one brings progress, so a stuck model is asked once and then believed.
  // A question to the user, or a refusal by them, ends the run as it is.
  let lastAsked = '', failingAsks = 0, askedToCheck = false;
  /** @returns {string|null} what to put to the model before the run may end */
  function unfinished(lastMessage, { declinedTurn, lastTurn }) {
    if (!enabled || !asksAtEnd || lastTurn || metrics.completionChecks >= MAX_COMPLETION_CHECKS) return null;
    const answer = contentToText(lastMessage?.content).trimEnd();
    if (/[?？]$/.test(answer) || declinedTurn === metrics.actionTurns - 1) return null;
    const open = declinedTurn < 0 ? openWork() : [];
    const failing = metrics.appliedEdits > 0 && failingAsks < MAX_FAILING_ASKS ? [...failingTests.values()].slice(-3) : [];
    const cutShort = metrics.toolCalls > 0 && /[:：]$/.test(answer);
    const unchecked = !failing.length && !askedToCheck && declinedTurn < 0 ? uncheckedChange() : null;
    if (!open.length && !failing.length && !cutShort && !unchecked) return null;
    const progressed = JSON.stringify([metrics.appliedEdits, readTasks().map(task => task.state), [...failingTests.keys()], cutShort, unchecked]);
    if (progressed === lastAsked) return null;
    lastAsked = progressed;
    metrics.completionChecks++;
    if (failing.length) failingAsks++;
    if (unchecked) askedToCheck = true;
    return [
      '[Covey Harness] 结束前的核对结果：',
      ...failing.map(test => `- 测试失败后没有再通过：${excerptChars(redact(test.command), 200)}${test.edits < metrics.appliedEdits ? '（之后有改动，但没有重新运行）' : ''}`),
      ...open.slice(0, 10).map(task => `- 任务未完成 #${task.id} [${task.state}] ${excerptChars(redact(String(task.subject)), 120)}`),
      ...(cutShort ? ['- 上一条回复停在“接下来要做什么”，对应的操作没有执行'] : []),
      ...(unchecked ? [`- 改了代码，但之后没有运行过任何检查。这个项目可用的检查：${unchecked.join('；')}`] : []),
      '能继续就在用户原有要求和授权内做完并验证。清单只是没有更新时，更新即可。确实受阻、失败与本次改动无关、不适合运行检查或需要用户决定时，用一两句话说明实际状态，不要重复之前的答复。',
    ].join('\n');
  }

  return {
    observe, unfinished, kindOf,
    /** For the summary written at compaction. */
    stateLines() {
      const changed = [...new Set([...(holder.verification?.resumed?.files ?? []), ...changedPaths])];
      return [
        ...(changed.length ? [`改动过的文件：${changed.slice(-40).join('、')}`] : []),
        ...[...failingTests.values()].slice(-3).map(test => `仍未通过的测试：${excerptChars(redact(test.command), 200)}`),
        ...(checks.length ? [`改动后运行过的检查：${checks.slice(-4).map(check => `${check.command}（${check.status === 'passed' ? '通过' : check.status === 'failed' ? '失败' : '没有得出结论'}）`).join('；')}`] : []),
      ];
    },
    finish(reason, projectChecksPassed = 0) {
      if (holder.verification) holder.verification.projectChecksPassed = reason === 'completed' ? projectChecksPassed : 0;
      return holder.verification;
    },
  };
}
