import fs from 'node:fs';
import path from 'node:path';

export const ROLES = Object.freeze(['planner', 'executor', 'reviewer', 'designer', 'qa', 'refactor']);
export const DEFAULT_LAYOUT = Object.freeze({ roles: Object.freeze(['planner', 'executor', 'reviewer']) });
export const AGENTS = Object.freeze(['claude', 'pi']);
// The default team, one row per role: the CLI that runs it and the model and effort (Pi: thinking level) it starts on.
// Changing a default is an edit to this table. A project changes its own team with --agents ROLE=AGENT[:MODEL[:EFFORT]].
export const DEFAULT_TEAM = Object.freeze({
  planner: { agent: 'claude', model: 'claude-fable-5-2', effort: 'medium' },
  designer: { agent: 'claude', model: 'claude-fable-5-2', effort: 'high' },
  executor: { agent: 'claude', model: 'claude-opus-5-5', effort: 'high' },
  reviewer: { agent: 'pi', model: 'openai/gpt-6.2-sol', effort: 'medium' },
  refactor: { agent: 'pi', model: 'openai/gpt-6.2-sol', effort: 'medium' },
  qa: { agent: 'pi', model: 'openai/gpt-6.1-terra', effort: 'medium' },
});
export const defaultAgent = role => DEFAULT_TEAM[role].agent;
// What the setup picker offers per CLI. Any other model ID still works through --agents or .harness/models.json.
export const MODEL_CHOICES = Object.freeze({
  claude: Object.freeze(['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']),
  pi: Object.freeze(['openai/gpt-6.2-sol', 'openai/gpt-6.1-sol', 'openai/gpt-6.1-terra']),
});
export const EFFORT_CHOICES = Object.freeze({
  claude: Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']),
  pi: Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
});
const MAX_BYTES = 16 * 1024;

// Older layout.json files also carry a backstage `panes` order; it is ignored because only the console shows role panes.
// `agents` maps each selected role to the CLI that runs it; roles without an entry (older files) get their default.
export function validateLayout(layout) {
  if (!layout || typeof layout !== 'object' || Array.isArray(layout) || !Array.isArray(layout.roles) || layout.roles.length < 1 ||
      layout.roles.some(role => !ROLES.includes(role)) || new Set(layout.roles).size !== layout.roles.length) throw new Error('Invalid role/layout configuration.');
  if (!['planner', 'executor'].every(role => layout.roles.includes(role))) throw new Error('Both planner and executor roles are required.');
  const given = layout.agents ?? {};
  if (typeof given !== 'object' || Array.isArray(given) || Object.entries(given).some(([role, agent]) => !layout.roles.includes(role) || !AGENTS.includes(agent))) throw new Error('Invalid agent configuration.');
  return { roles: [...layout.roles], agents: Object.fromEntries(layout.roles.map(role => [role, given[role] ?? defaultAgent(role)])) };
}

// Same roles (in any order) with the same agent each: a running session matches it, so attaching needs no restart.
export function sameLayout(a, b) {
  const x = validateLayout(a), y = validateLayout(b);
  return x.roles.length === y.roles.length && x.roles.every(role => y.roles.includes(role) && x.agents[role] === y.agents[role]);
}
export const describeLayout = layout => { const valid = validateLayout(layout); return valid.roles.map(role => `${role}=${valid.agents[role]}`).join(', '); };

// Whether an executable named after the agent is on PATH. The picker only annotates with it; setup still runs --version.
export function agentInstalled(agent, env = process.env) {
  return (env.PATH ?? '').split(path.delimiter).filter(Boolean).some(dir => {
    try { fs.accessSync(path.join(dir, agent), fs.constants.X_OK); return true; } catch { return false; }
  });
}

// 'planner=claude:opus:high,reviewer=pi' (the --agents flag) → agent per role, plus `set` (model and effort) when the
// entry has a model part. An empty part ('qa=pi:' or 'qa=pi::high') leaves that setting to the CLI.
const SETTING = /^[\w./-]{1,100}$/;
export function parseTeam(text) {
  const team = {};
  for (const item of text.split(',')) {
    const [role, value = '', ...extra] = item.split('='), [agent, model, effort = '', ...more] = value.split(':');
    if (!ROLES.includes(role) || !AGENTS.includes(agent) || extra.length || more.length || Object.hasOwn(team, role) || [model ?? '', effort].some(part => part && !SETTING.test(part)))
      throw new Error(`Invalid --agents entry: ${item || '(empty)'}; use role=claude|pi, optionally role=agent:model or role=agent:model:effort.`);
    team[role] = { agent, ...(model === undefined ? {} : { set: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } }) };
  }
  return team;
}
export const parseAgents = text => Object.fromEntries(Object.entries(parseTeam(text)).map(([role, entry]) => [role, entry.agent]));

function safePaths(root) {
  const base = path.resolve(root), dir = path.join(base, '.harness'), file = path.join(dir, 'layout.json');
  for (const target of [dir, file]) {
    try { if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Layout config paths must not be symlinks.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { dir, file };
}

export function readLayout(root) {
  const { file } = safePaths(root);
  let data, fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('Layout config is not a bounded regular file.');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (size > MAX_BYTES) throw new Error('Layout config is too large.');
    data = buffer.subarray(0, size).toString('utf8');
  } catch (error) { if (error.code === 'ENOENT') return validateLayout(DEFAULT_LAYOUT); throw error; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
  return validateLayout(JSON.parse(data));
}

function readModels(root) {
  const { dir } = safePaths(root), file = path.join(dir, 'models.json');
  let given = {};
  try {
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > MAX_BYTES) throw new Error('Model config is not a bounded regular file.');
    given = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const text = value => value === undefined || (typeof value === 'string' && SETTING.test(value));
  if (!given || typeof given !== 'object' || Array.isArray(given) || Object.entries(given).some(([name, entry]) => !ROLES.includes(name) || !entry || typeof entry !== 'object' || Array.isArray(entry) ||
      Object.keys(entry).some(key => !['model', 'effort'].includes(key)) || !text(entry.model) || !text(entry.effort))) throw new Error('Invalid .harness/models.json: use { ROLE: { "model": ID, "effort": LEVEL } }.');
  return { file, given };
}

// Model and effort for a role launch. `.harness/models.json` holds the project's own choice per role; a role it leaves
// out starts on its DEFAULT_TEAM model while it runs on its default agent, and on the CLI's own setting otherwise.
export function roleModel(root, role, agent) {
  const { given } = readModels(root), { agent: usual, model, effort } = DEFAULT_TEAM[role];
  return given[role] ?? (agent === usual ? { model, effort } : {});
}

// Applies the model part of a team ({ ROLE: { agent, set? } }, or the --agents text): a given model/effort is saved for
// the role, and a role moved to the other CLI without one drops its saved model, which belonged to the CLI it left.
// A choice equal to what the role would start on anyway is not saved, so it keeps following DEFAULT_TEAM.
// `before` is the agent each role had until now.
export function saveModels(root, team, before = {}) {
  const { file, given } = readModels(root), next = { ...given };
  for (const [role, { agent, set }] of Object.entries(typeof team === 'string' ? parseTeam(team) : team)) {
    const { agent: usual, model, effort } = DEFAULT_TEAM[role], fallback = agent === usual ? { model, effort } : {};
    if (set === undefined) { if (before[role] !== agent) delete next[role]; }
    else if (set.model === fallback.model && set.effort === fallback.effort) delete next[role];
    else next[role] = set;
  }
  if (JSON.stringify(next) === JSON.stringify(given)) return next;
  if (Object.keys(next).length) fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  else fs.rmSync(file, { force: true });
  return next;
}

export function writeLayout(root, layout) {
  const valid = validateLayout(layout), { dir, file } = safePaths(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('Layout config paths must not be symlinks.');
  const temp = path.join(dir, `.layout-${process.pid}-${Math.random().toString(16).slice(2)}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(valid, null, 2)}\n`);
    fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('Layout config paths must not be symlinks.');
    fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return valid;
}
