// The designer's two design skills, installed into the project at setup for the designer's agent only.
// Hallmark designs a new product direction (or a full redesign); Impeccable refines and reviews screens inside an existing
// design. Both are pinned so a harness version always runs the same skill text. Installing is best effort: a failure is
// recorded in .harness/design-skills.json, the board shows it on the designer row, and the designer works without them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const DESIGN_SKILLS = {
  hallmark: { repo: 'Nutlope/hallmark', ref: '04977e15f3dfd6ee4b74c887dac3eb52665d6c92', dir: 'skills/hallmark', payload: ['SKILL.md', 'LICENSE', 'references', 'scripts', 'agents'] },
  impeccable: { version: '4.13.0' },
};
const SKILL_FOLDER = { claude: '.claude/skills', pi: '.pi/skills' };
const RECORD = '.harness/design-skills.json';
// Machine-local installs: kept out of Git through .git/info/exclude so no product file changes.
const EXCLUDE = ['/.claude/skills/hallmark/', '/.claude/skills/impeccable/', '/.claude/agents/impeccable-*.md', '/.pi/skills/hallmark/', '/.pi/skills/impeccable/'];
const MARK = '# c2kim harness design skills';

export function designSkillStatus(root) {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(root, RECORD), 'utf8'));
    return record && typeof record === 'object' ? record : null;
  } catch { return null; }
}

// A short Korean line for the board when a skill the designer relies on is missing, or null.
export function designSkillProblem(root) {
  const record = designSkillStatus(root);
  if (!record) return '디자인 스킬 미설치 — setup 다시 실행';
  const missing = Object.keys(DESIGN_SKILLS).filter(name => !record[name]?.ok);
  return missing.length ? `디자인 스킬 미설치: ${missing.join(', ')} — 기본 방식으로 진행` : null;
}

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 300000, ...options });
  if (result.error || result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} failed: ${(result.error?.message ?? result.stderr ?? '').trim().split('\n').at(-1) || `exit ${result.status}`}`);
  return result;
}

function copyTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || ['.DS_Store', 'node_modules', '.hallmark'].includes(entry.name)) continue;
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to); else fs.copyFileSync(from, to);
  }
}

function installHallmark(root, agent, env) {
  const spec = DESIGN_SKILLS.hallmark;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'c2h-hallmark-'));
  try {
    // C2H_HALLMARK_SOURCE is a local checkout (offline machines, scenarios); otherwise the pinned commit's archive.
    let checkout = env.C2H_HALLMARK_SOURCE;
    if (!checkout) {
      const archive = path.join(scratch, 'hallmark.tgz'), unpacked = path.join(scratch, 'src');
      run('curl', ['-fsSL', '--max-time', '180', '-o', archive, `https://codeload.github.com/${spec.repo}/tar.gz/${spec.ref}`], { env });
      fs.mkdirSync(unpacked);
      run('tar', ['-xzf', archive, '-C', unpacked], { env });
      const [top] = fs.readdirSync(unpacked);
      checkout = path.join(unpacked, top);
    }
    const skill = path.join(checkout, spec.dir);
    if (!fs.existsSync(path.join(skill, 'SKILL.md'))) throw new Error(`Hallmark skill not found in ${checkout}`);
    const target = path.join(root, SKILL_FOLDER[agent], 'hallmark'), staged = `${target}.c2h-install`;
    fs.rmSync(staged, { recursive: true, force: true });
    for (const item of spec.payload) {
      const from = path.join(skill, item);
      if (!fs.existsSync(from)) continue;
      if (fs.statSync(from).isDirectory()) copyTree(from, path.join(staged, item));
      else { fs.mkdirSync(staged, { recursive: true }); fs.copyFileSync(from, path.join(staged, item)); }
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(staged, target);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

function installImpeccable(root, agent, env) {
  // --no-hooks: the detector hook would run on every UI edit, including the executor's and refactor's. The designer runs
  // detect itself during its own review instead.
  // It runs in an empty folder and only its output is copied in: inside the product, npm reads the product's
  // package.json, whose devEngines (a pnpm-only project, say) can refuse npx before the installer even starts.
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'c2h-impeccable-'));
  try {
    run('npx', ['-y', `impeccable@${DESIGN_SKILLS.impeccable.version}`, 'install', '--yes', `--providers=${agent}`, '--scope=project', '--no-hooks', '--force'], { cwd: staging, env });
    const base = path.dirname(SKILL_FOLDER[agent]), built = path.join(staging, base);
    if (!fs.existsSync(path.join(staging, SKILL_FOLDER[agent], 'impeccable', 'SKILL.md'))) throw new Error('Impeccable installer finished without a skill folder.');
    fs.rmSync(path.join(root, SKILL_FOLDER[agent], 'impeccable'), { recursive: true, force: true });
    copyTree(built, path.join(root, base));
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

function exclude(root) {
  const file = path.join(root, '.git', 'info', 'exclude');
  if (!fs.existsSync(path.join(root, '.git')) || !fs.statSync(path.join(root, '.git')).isDirectory()) return;
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (current.includes(MARK)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${MARK}\n${EXCLUDE.join('\n')}\n`);
}

// Installs what is missing or out of date for the designer's agent and returns the saved record.
// C2H_DESIGN_SKILLS=off skips the network entirely (scenarios, air-gapped machines); the record then says so.
export function installDesignSkills(root, agent, { env = process.env } = {}) {
  if (!SKILL_FOLDER[agent]) throw new Error(`Unknown designer agent: ${agent}`);
  const previous = designSkillStatus(root) ?? {};
  const record = { agent, at: new Date().toISOString() };
  const steps = {
    hallmark: { pin: { ref: DESIGN_SKILLS.hallmark.ref }, install: () => installHallmark(root, agent, env) },
    impeccable: { pin: { version: DESIGN_SKILLS.impeccable.version }, install: () => installImpeccable(root, agent, env) },
  };
  for (const [name, step] of Object.entries(steps)) {
    const present = fs.existsSync(path.join(root, SKILL_FOLDER[agent], name, 'SKILL.md'));
    const same = previous.agent === agent && previous[name]?.ok && Object.entries(step.pin).every(([key, value]) => previous[name][key] === value);
    if (present && same) { record[name] = previous[name]; continue; }
    if (env.C2H_DESIGN_SKILLS === 'off') { record[name] = { ...step.pin, ok: false, error: 'C2H_DESIGN_SKILLS=off' }; continue; }
    try { step.install(); record[name] = { ...step.pin, ok: true }; }
    catch (error) { record[name] = { ...step.pin, ok: false, error: String(error.message ?? error).slice(0, 300) }; }
  }
  if (Object.keys(DESIGN_SKILLS).some(name => record[name].ok)) exclude(root);
  fs.mkdirSync(path.join(root, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}
