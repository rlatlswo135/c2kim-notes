#!/usr/bin/env node
// Claude Code hooks and status line attached only to the harness executor launch (claude --settings).
// Live state is display evidence; questions and permissions are always answered in Claude's own dialog.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import * as runtime from './runtime.mjs';
import { claudeUsage, recordUsage } from './usage.mjs';

const TOOL = /^[A-Za-z0-9_.:-]{1,80}$/ , NATIVE = ['permission_prompt', 'elicitation_dialog'];
const hostPid = () => Number(process.env.C2H_HOST_PID) || process.ppid;
const sessionOwner = input => typeof input.session_id === 'string' ? `${process.env.C2H_SESSION ?? `pid:${hostPid()}`}:${createHash('sha256').update(input.session_id).digest('hex').slice(0, 16)}` : null;
function assertSession(root, role, input) {
  const expected = sessionOwner(input);
  if (expected && runtime.workSession(root, role)?.owner !== expected) throw new Error('Native role session changed. Do not act on an old prompt or delivery; rejoin the current session.');
}
function holdWork(root, role, state, note) {
  // The executor's work is recorded by its waiter, not accepted per turn: an automatic hold would never be lifted and
  // the board would show "사용자 재개 대기" while it keeps working. Only a provider failure hands the scope back to it.
  if (role === 'executor' && state !== 'ready') return;
  const session = runtime.workSession(root, role);
  if (!session) return;
  for (const task of runtime.roleWork(root, role).obligations ?? []) if (task.owner === session.owner && ['running', 'offered'].includes(task.status))
    runtime.releaseWork(root, role, task.key, { owner: session.owner, state, note });
}
function outputText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(outputText).join('\n');
  return value && typeof value === 'object' ? ['stdout', 'output', 'text', 'content'].map(key => outputText(value[key])).join('\n') : '';
}

// An AskUserQuestion answer is a choice when every answer is one of its option labels (multi-select joins labels with
// ", "). Anything else is the user's own words: the decision stays open as a conversation (display only).
export function questionOutcome(toolInput, response) {
  const questions = Array.isArray(toolInput?.questions) ? toolInput.questions : [];
  const answers = response && typeof response === 'object' && response.answers && typeof response.answers === 'object' ? response.answers : null;
  if (!questions.length || !answers || !Object.keys(answers).length) return null;
  const typed = questions.find(question => {
    const answer = answers[question?.question];
    if (typeof answer !== 'string') return false;
    const labels = new Set((question.options ?? []).map(option => option?.label));
    return !(labels.has(answer) || question.multiSelect && answer.split(', ').every(part => labels.has(part)));
  });
  return typed ? { discussion: typed.question } : { choice: true };
}
const firstQuestion = toolInput => (Array.isArray(toolInput?.questions) ? toolInput.questions : []).map(question => question?.question).find(text => typeof text === 'string' && text.trim());

async function retry(operation, attempts = 40) {
  for (let attempt = 1; ; attempt++) {
    try { return await operation(); }
    catch (error) { if (error.code !== 'C2H_LOCK_BUSY' || attempt >= attempts) throw error; await sleep(50); }
  }
}

export async function recordEvent(root, role, event, input, at = Date.now()) {
  const tool = TOOL.test(input.tool_name ?? '') ? input.tool_name : undefined, source = 'claude-hook';
  const set = (state, extra = {}) => runtime.setLive(root, role, state, { at, source, ...extra });
  if (event === 'session' || event === 'submit') {
    const owner = sessionOwner(input);
    if (owner) runtime.openWorkSession(root, role, { owner, pid: hostPid() });
    if (event === 'session') return null;
    const launch = typeof input.prompt === 'string' && Boolean(process.env.C2H_BOOTSTRAP) && createHash('sha256').update(input.prompt).digest('hex') === process.env.C2H_BOOTSTRAP;
    try { runtime.setTurn(root, role, launch); } catch {}
    return set('working');
  }
  if (event === 'end') {
    try { runtime.setDiscussion(root, role, null, { at, source }); } catch {}
    const owner = sessionOwner(input);
    return owner ? runtime.closeWorkSession(root, role, owner) : null;
  }
  assertSession(root, role, input);
  // 'ask' is the event name older executor settings used for AskUserQuestion.
  if (event === 'pre' || event === 'ask') {
    if (tool === 'AskUserQuestion') return set('native', { tool });
    // PreToolUse precedes PermissionRequest; process start jitter must not hide an open permission dialog.
    let current = null; try { current = runtime.liveState(root, role); } catch {}
    if (current?.state === 'native' && current.tool === tool && Math.abs(at - current.at) < 2000) return current;
    return set('working', { tool });
  }
  if (event === 'post') {
    const output = [input.tool_response, input.stdout, input.output].map(outputText).join('\n');
    const marker = output.match(/\[c2h work ([^\s\]]+) ([^\s\]]+)\]/);
    if (marker && tool === 'Bash' && /c2h\.mjs['"]?\s+(?:next|work-next)\s/.test(input.tool_input?.command ?? ''))
      runtime.acceptWork(root, role, marker[1], marker[2], sessionOwner(input) ?? undefined);
    if (tool === 'AskUserQuestion' && (/cancelled|canceled|dismissed|user rejected|사용자.*취소/i.test(output) || input.tool_response?.answers && !Object.keys(input.tool_response.answers).length))
      holdWork(root, role, 'waiting_user', 'Native question was cancelled; wait for explicit user resume.');
    else if (tool === 'AskUserQuestion') {
      const result = questionOutcome(input.tool_input, input.tool_response);
      if (result) try { runtime.setDiscussion(root, role, result.discussion ?? null, { at, source }); } catch {}
    }
    return set('working', { tool });
  }
  if (event === 'permission') return set('native', { tool });
  if (event === 'notify') return NATIVE.includes(input.notification_type) ? set('native') : input.notification_type === 'idle_prompt' ? set('idle') : null;
  if (event === 'tool-failure') {
    holdWork(root, role, 'waiting_user', 'Tool permission or execution failed; explicit resume must recheck it.');
    // "Chat about this" rejects the dialog with a request to clarify: a conversation, not a cancel.
    const question = firstQuestion(input.tool_input);
    if (tool === 'AskUserQuestion' && question && /clarify/i.test([input.error, outputText(input.tool_response)].map(String).join('\n'))) {
      try { runtime.setDiscussion(root, role, question, { at, source }); } catch {}
      return set('working', { tool });
    }
    return set('native', { tool });
  }
  if (event === 'failure') { holdWork(root, role, 'ready', 'Provider response failed; reuse the same unfinished scope.'); return set('failed'); }
  if (event === 'stop') {
    const record = set('idle'), text = input.last_assistant_message;
    let launch = false; try { launch = runtime.bootstrapTurn(root, role); } catch {}
    if (!launch && typeof text === 'string' && text.trim()) await retry(() => runtime.appendActivity(root, role, text, { source: 'claude-assistant' }));
    return record;
  }
  return null;
}

// Status line: records account rate limits and this role's context use, then prints one short line.
export function statusLine(root, role, input, at = Date.now()) {
  const parts = [], usage = claudeUsage(input, at), context = input?.context_window?.used_percentage;
  if (typeof context === 'number' && Number.isFinite(context) && context >= 0 && context <= 100) {
    parts.push(`ctx ${Math.round(context)}%`);
    try { runtime.setContext(root, role, context, { at, source: 'claude-statusline' }); } catch {}
  }
  if (usage) {
    parts.push(...usage.windows.map(window => `${window.label} ${Math.round(window.used)}%`));
    try { recordUsage({ ...usage, source: 'statusline' }); } catch {}
  }
  return parts.join(' · ');
}

// Claude non-executor roles only (claude-role.mjs): stdout is the hook reply, so nothing else may print there.
async function roleHook(root, role, event, input) {
  if (role === 'executor') return;
  const claudeRole = await import('./claude-role.mjs');
  if (event === 'snapshot') { claudeRole.snapshot(root, role); return; }
  const { block, notice } = claudeRole.settle(root, role, { stopHookActive: input.stop_hook_active === true });
  if (block) process.stdout.write(JSON.stringify({ decision: 'block', reason: block, ...(notice && notice !== block ? { systemMessage: notice } : {}) }) + '\n');
  else if (notice) process.stdout.write(JSON.stringify({ systemMessage: notice }) + '\n');
}

// Every Claude role, at Stop: a turn that ends without a live `listen` leaves the role deaf to requests sent meanwhile.
// A waiter opened at the very end of the turn may still be starting, so it gets a moment to register. One reminder per stop.
async function waiterHook(root, role, input) {
  if (input.stop_hook_active === true) return;
  for (let tries = 0; tries < 12; tries++) { if (runtime.waiterAlive(root, role)) return; await sleep(250); }
  const check = role === 'executor' ? 'resume executor' : `next ${role}`, listen = `node .harness/bin/c2h.mjs listen ${role} --timeout 0 을 Bash run_in_background: true로 하나 연 뒤`;
  // A turn that ended on the user's question or a "Chat about this" waits for the user: reopening the work would bury it.
  let discussing = false; try { discussing = Boolean(runtime.discussionState(root, role)); } catch {}
  const reason = discussing
    ? `대기(waiter)가 열려 있지 않다. 지금은 사용자와 논의 중이다: ${listen} 바로 멈추고 사용자의 다음 말을 기다린다. 남은 요청을 처리하거나 선택창을 다시 열지 않는다.`
    : `대기(waiter)가 열려 있지 않다. 이대로 끝나면 이 역할에 오는 요청을 받지 못한다. node .harness/bin/c2h.mjs ${check} 로 남은 요청부터 확인해 처리하고, 끝나면 ${listen} 대기한다. 사용자에게 받은 다른 지시는 그대로 이어간다.`;
  process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');
}

async function main() {
  // Spawn time, not post-import time: Claude starts hook processes in event order, so startup jitter must not reorder them.
  const event = process.argv[2], at = Math.floor(performance.timeOrigin);
  let text = ''; for await (const chunk of process.stdin) text += chunk;
  let input = {}; try { input = JSON.parse(text || '{}'); } catch { return; }
  const role = process.env.C2H_ROLE ?? 'executor';
  let root; try { root = fs.realpathSync(process.env.C2H_PROJECT ?? input.cwd); } catch { return; }
  try {
    if (event === 'snapshot') await retry(() => roleHook(root, role, event, input), 200);
    else if (event === 'settle') await roleHook(root, role, event, input);
    else if (event === 'waiter') await waiterHook(root, role, input);
    else if (event === 'adhd') {
      // SessionStart stdout becomes context: the i-have-adhd ruleset, re-sent after compaction like the plugin's own hook.
      const { adhdRules } = await import('./launch.mjs');
      const rules = adhdRules();
      if (rules) process.stdout.write(`ADHD MODE ACTIVE. "stop adhd mode" turns it off for this session.\n\n${rules}\n`);
    }
    else if (event === 'statusline') process.stdout.write(statusLine(root, role, input, Date.now()) + '\n');
    // Several roles start at once and share one protocol lock. A busy lock is waited out (up to ~10s) instead of
    // blocking the prompt: a blocked launch prompt leaves the role without its waiter, deaf to every request.
    else await retry(() => recordEvent(root, role, event, input, at), 200);
  } catch (error) {
    process.stderr.write(`c2h hook ${event}: ${error.message}\n`);
    if (['pre', 'post', 'submit'].includes(event)) process.stdout.write(JSON.stringify(event === 'pre'
      ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: error.message } }
      : { decision: 'block', reason: error.message }) + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();
