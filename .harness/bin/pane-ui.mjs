import { emitKeypressEvents, cursorTo, moveCursor, clearScreenDown } from 'node:readline';
import { DEFAULT_LAYOUT, DEFAULT_TEAM, MODEL_CHOICES, EFFORT_CHOICES, ROLES, AGENTS, defaultAgent, validateLayout, agentInstalled } from './layout.mjs';

const cancelled = () => Object.assign(new Error('설정을 취소했습니다. 변경한 파일은 없습니다.'), { code: 'ABORT_ERR' });
function fit(text, columns) { let width = 0, result = ''; for (const char of text) { width += char.codePointAt(0) > 127 ? 2 : 1; if (width > columns - 1) break; result += char; } return result; }

const COLUMNS = ['agent', 'model', 'effort'], AUTO = 'CLI 설정';
// notice: extra lines under the list (e.g. a running session keeps its roles). installed: agent → on PATH, annotation only.
// models: { ROLE: { model?, effort? } } the roles currently start on (roleModel); omitted roles show their default.
// Resolves to the layout plus `models` for the selected roles, where a missing model or effort means the CLI's own setting.
export async function selectRoles({ input = process.stdin, output = process.stdout, initial = DEFAULT_LAYOUT, notice = '', installed = agentInstalled, models = {} } = {}) {
  if (!input.isTTY || !output.isTTY) throw new Error('Role selection requires an interactive terminal.');
  const start = validateLayout(initial), selected = new Set(start.roles);
  const agents = Object.fromEntries(ROLES.map(role => [role, start.agents[role] ?? defaultAgent(role)]));
  const available = Object.fromEntries(AGENTS.map(agent => [agent, installed(agent)]));
  // Each role remembers a model and effort per CLI, so switching the agent back and forth does not lose a choice.
  const usual = (role, agent) => agent === defaultAgent(role) ? { model: DEFAULT_TEAM[role].model, effort: DEFAULT_TEAM[role].effort } : {};
  const picks = Object.fromEntries(ROLES.map(role => [role, Object.fromEntries(AGENTS.map(agent => [agent, { ...(agent === agents[role] && models[role] ? models[role] : usual(role, agent)) }]))]));
  // The values ←/→ walks through: the CLI's own setting first, then the offered ones, then a saved value outside the list.
  const choices = (role, column) => {
    if (column === 'agent') return AGENTS;
    const agent = agents[role], value = picks[role][agent][column], offered = (column === 'model' ? MODEL_CHOICES : EFFORT_CHOICES)[agent];
    return [undefined, ...offered, ...(value === undefined || offered.includes(value) ? [] : [value])];
  };
  const wasRaw = Boolean(input.isRaw); let listener, ended, failed, rendered = 0, current = 0, column = 0, warning = '';
  // The cursor row frames the focused column in < > to show that ←/→ changes it.
  const row = (role, i) => {
    const here = i === current, agent = agents[role], pick = picks[role][agent];
    const tags = [['planner', 'executor'].includes(role) ? '필수' : '', available[agent] || !selected.has(role) ? '' : `${agent} 미설치`].filter(Boolean).join(' · ');
    const cell = (name, text, width) => (here && COLUMNS[column] === name ? `< ${text} >` : `  ${text}`).padEnd(width);
    return `${here ? '>' : ' '} [${selected.has(role) ? 'x' : ' '}] ${role.padEnd(9)} ${cell('agent', agent, 11)}${cell('model', pick.model ?? AUTO, 32)}${cell('effort', pick.effort ?? AUTO, 13)}${tags}`;
  };
  const draw = () => {
    if (rendered) moveCursor(output, 0, -rendered);
    cursorTo(output, 0); clearScreenDown(output);
    const lines = ['역할·에이전트·모델 선택 — ↑↓ 이동 · Space 켜기/끄기', 'Tab 칸 이동(에이전트/모델/effort) · ←→ 값 변경 · Enter 진행 · Esc 취소', ...ROLES.map(row),
      'designer·QA 미선택: executor가 시각 구현·브라우저 검증 담당',
      'reviewer 미선택: 독립 코드 리뷰 생략 (리팩터링 포함)'];
    if (notice) lines.push(...notice.split('\n'));
    if (warning) lines.push(warning);
    const width = Math.max(1, (output.columns || 80) - 1);
    output.write(lines.map(line => fit(line, width)).join('\n') + '\n'); rendered = lines.length;
  };
  emitKeypressEvents(input);
  try {
    input.setRawMode(true); output.write('\x1b[?25l');
    const result = await new Promise((resolve, reject) => {
      ended = () => reject(cancelled()); failed = reject;
      listener = (_text, key = {}) => {
        if (key.ctrl && ['c', 'd'].includes(key.name) || key.name === 'escape') return ended();
        if (key.name === 'up') current = (current + ROLES.length - 1) % ROLES.length;
        else if (key.name === 'down') current = (current + 1) % ROLES.length;
        else if (key.name === 'tab') column = (column + (key.shift ? COLUMNS.length - 1 : 1)) % COLUMNS.length;
        else if (key.name === 'left' || key.name === 'right') {
          const role = ROLES[current], name = COLUMNS[column], list = choices(role, name), holder = name === 'agent' ? agents : picks[role][agents[role]];
          const value = list[(list.indexOf(holder[name === 'agent' ? role : name]) + (key.name === 'right' ? 1 : list.length - 1)) % list.length];
          if (name === 'agent') agents[role] = value; else if (value === undefined) delete holder[name]; else holder[name] = value;
        }
        else if (key.name === 'space') {
          const role = ROLES[current];
          if (['planner', 'executor'].includes(role)) { warning = 'planner·executor는 필수 역할입니다.'; draw(); return; }
          selected.has(role) ? selected.delete(role) : selected.add(role);
        }
        else if (key.name === 'return' || key.name === 'enter') {
          if (!selected.size) { warning = '역할을 하나 이상 선택하세요.'; draw(); return; }
          const roles = ROLES.filter(role => selected.has(role));
          return resolve({ ...validateLayout({ roles, agents: Object.fromEntries(roles.map(role => [role, agents[role]])) }), models: Object.fromEntries(roles.map(role => [role, { ...picks[role][agents[role]] }])) });
        } else return;
        warning = ''; draw();
      };
      input.on('keypress', listener); input.once('end', ended); input.once('close', ended); input.once('error', failed);
      draw(); input.resume();
    });
    return result;
  } finally {
    if (listener) input.removeListener('keypress', listener);
    if (ended) { input.removeListener('end', ended); input.removeListener('close', ended); }
    if (failed) input.removeListener('error', failed);
    input.setRawMode(wasRaw); input.pause(); output.write('\x1b[?25h\n');
  }
}
