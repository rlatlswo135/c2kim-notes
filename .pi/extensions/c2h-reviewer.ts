import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { Agent } from "@earendil-works/pi-agent-core";
import { createReadOnlyTools, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

type Design = { file: string; hash: string; preview: string; preview_hash: string };
type DesignState = { direction?: { story_hash: string; choice: string; note: string }; ready?: { story_hash: string; design: Design; needs_planning?: boolean }; stale?: boolean };
type Quality = { request: { id: string; story: string; checks?: string[]; check_requests?: Record<string, string>; baseline: string; fingerprint?: string; recheck_of?: string }; checks: string[]; pending: string[]; recovery?: string; response?: { id: string } };
type RefactorTask = { id: string; phase: "proposed" | "approved" | "executing" | "reviewing" | "reviewed" | "fixing" | "verified" | "done"; proposal: string; proposal_hash: string; baseline: string; fingerprint: string; prompt_hash: string | null; review_required?: boolean; delivery_id?: string; round?: number; report?: string; report_hash?: string; verified_baseline?: string; reviews?: { report: string; hash: string }[]; fix_note?: string; updated: string };
type Workflow = { domain: 'story' | 'refactor'; phase: string | null; participants: string[]; pending: string[]; code: string };
type State = { workflow?: Workflow; task?: RefactorTask; refactor?: { id: string; phase: string }; reviews_left?: number; source_changed?: boolean; story?: string; phase?: string; result?: string; compaction_pending?: boolean; action: string; auto?: string; busy?: boolean; reason?: string; checkpoint?: { story?: string; story_hash: string; updated: string; note?: string; design?: Design; verification?: Verification; request_id?: string }; request?: Quality["request"]; message?: { id: string; kind: string; story: string; sender?: string; target?: string; message?: string } };
type Work = { key: string; id: string; kind: string; stage: string; story?: string | null; revision?: string; status: string; reason?: string };
type WorkView = State & { work?: Work | null; obligations?: Work[] };
type NextWork = { none: true; action?: string; note?: string } | (Work & { none?: false; prompt: string; delivery: { token: string } });
// stderr is captured, never inherited: a failed command must not print over the Pi TUI. Another role holding the one
// project lock for a few dozen ms is routine with every pane polling, so a busy lock is retried briefly (as claude-hook does).
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function cli<T = { id: string }>(root: string, ...args: string[]): T {
  for (let attempt = 1; ; attempt++) {
    try {
      return JSON.parse(execFileSync(process.execPath, [path.join(root, ".harness/bin/c2h.mjs"), ...args],
        { cwd: root, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }));
    } catch (error) {
      const stderr = String((error as { stderr?: unknown }).stderr ?? "");
      if (stderr.includes("Protocol lock busy") && attempt < 40) { pause(50); continue; }
      throw stderr.trim() ? new Error(stderr.trim().replace(/^Error: /, "")) : error;
    }
  }
}
const hash = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// Idle polling must not spawn `work-next` (a node process plus the project lock) every second when nothing changed.
// Work is derived from protocol files under .harness, so a cheap in-process stat of them gates the spawn. Display-only
// records and installed files are skipped: they change constantly and never create work. Work that depends on things
// outside these files (role liveness, offer expiry, product source) is still picked up by the periodic full check.
const QUIET_DIRS = new Set(["live", "console", "context", "activity", "bin", "roles"]);
const FULL_CHECK_MS = 15_000;
function protocolSignature(root: string) {
  const parts: string[] = [];
  const walk = (dir: string, rel: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { parts.push(`${rel}:missing`); return; }
    for (const entry of entries) {
      if (entry.name === ".runtime.lock" || (!rel && QUIET_DIRS.has(entry.name))) continue;
      const file = path.join(dir, entry.name), name = rel ? `${rel}/${entry.name}` : entry.name;
      try { const stat = fs.lstatSync(file); parts.push(`${name}:${stat.mtimeMs}:${stat.size}`); } catch { continue; }
      if (entry.isDirectory()) walk(file, name);
    }
  };
  walk(path.join(root, ".harness"), "");
  return parts.sort().join("\n");
}
const REQUEST_ID = { type: "string", pattern: "^\\d{8}T\\d{12}Z-[a-f0-9]{12}$" } as const;
// Same rule as the runtime story ID; models sometimes pass the story title or scope text instead.
const STORY_ID = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$", description: "Story ID only, e.g. S001. Never the title or scope text." } as const;
function roleRoot(ctx: ExtensionContext, role: string) {
  if (process.env.C2H_ROLE && process.env.C2H_ROLE !== role) throw new Error(`Use the ${role} pane.`);
  const root = fs.realpathSync(ctx.cwd);
  if (process.env.C2H_PROJECT && fs.realpathSync(process.env.C2H_PROJECT) !== root) throw new Error("c2h project mismatch.");
  return root;
}

// Display-only records for the console (live state, context use, account limits); never awaited so a slow write cannot
// delay the agent. One writer per kind, coalesced to the newest event, so same-millisecond events cannot land out of order.
const writers = new Map<string, { running: boolean; queued?: { root: string; args: string[] } }>();
function display(ctx: ExtensionContext, kind: string, args: (role: string) => string[]) {
  const role = process.env.C2H_ROLE; if (!role) return;
  let root: string; try { root = roleRoot(ctx, role); } catch { return; }
  const writer = writers.get(kind) ?? { running: false }; writers.set(kind, writer);
  writer.queued = { root, args: [path.join(root, ".harness/bin/c2h.mjs"), ...args(role)] };
  pump(writer);
}
function pump(writer: { running: boolean; queued?: { root: string; args: string[] } }) {
  if (writer.running || !writer.queued) return;
  const { root, args } = writer.queued; writer.queued = undefined; writer.running = true;
  execFile(process.execPath, args, { cwd: root, timeout: 10000 }, () => { writer.running = false; pump(writer); });
}
function live(ctx: ExtensionContext, state: "working" | "idle" | "native" | "failed", tool?: string) {
  display(ctx, "live", role => ["live-set", role, "--state", state, ...(tool && /^[A-Za-z0-9_.:-]{1,80}$/.test(tool) ? ["--tool", tool] : []), "--at", String(Date.now())]);
}

function storyFile(root: string, story: string) {
  if (typeof story !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(story)) throw new Error("Invalid story ID.");
  const file = path.join(root, ".harness/stories", story, "story.md");
  if (fs.realpathSync(file) !== file) throw new Error("Symlinked story not allowed.");
  return file;
}

function planningFeedback(message: NonNullable<State["message"]>) {
  if (message.kind !== "message" || message.sender !== "designer" || message.target !== "planner") return;
  let request: { type?: unknown; story_hash?: unknown; design?: Design } | null;
  try { request = JSON.parse(message.message ?? ""); } catch { return; }
  if (request?.type !== "c2h_plan_feedback") return;
  if (typeof request.story_hash !== "string" || !/^[a-f0-9]{64}$/.test(request.story_hash)) throw new Error("Invalid planning feedback scope.");
  return request;
}

function refactorPrompt(root: string) {
  const file = path.join(root, ".harness/refactor-prompt.md");
  if (!fs.existsSync(file)) return "";
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 131072) throw new Error("Invalid refactor prompt.");
  return fs.readFileSync(file, "utf8");
}
function refactorScope(root: string, taskId?: string) {
  const state = cli<State>(root, "resume", "refactor"), task = state.task;
  if (state.busy || state.action !== "refactor_discuss" || !task || task.phase !== "proposed" || taskId !== undefined && task.id !== taskId)
    throw new Error("Refactor task changed or is not ready.");
  const file = path.resolve(root, task.proposal), folder = path.join(root, ".harness/refactor", task.id);
  if (!/^\d{8}T\d{12}Z-[a-f0-9]{12}$/.test(task.id) || !file.startsWith(folder + path.sep) || fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile() || fs.statSync(file).size > 131072 || hash(file) !== task.proposal_hash)
    throw new Error("Refactor proposal changed; present the current proposal again.");
  const team = cli<{ roles: string[]; selected?: string[] }>(root, "roles");
  return { state, task, proposal: fs.readFileSync(file, "utf8"), prompt: refactorPrompt(root), roles: team.roles, selectedRoles: team.selected ?? team.roles };
}

// ponytail: one session per role/project; add a consumer lease before multiple consumers.
export default function (pi: ExtensionAPI) {
  let planningBefore: string | undefined, planSelectionShown = false;
  let completionBefore: { story: string; requestId: string; digest?: string } | undefined, completionSelectionShown = false;
  let reportBefore: { requestId: string; story: string; files: Map<string, string> } | undefined, reportSelectionShown = false;
  let refactorBefore: { task: string; files: Map<string, string> } | undefined;
  const reportPattern = (role: string) => new RegExp(`^${role === "reviewer" ? "review" : role === "designer" ? "design-review" : role === "refactor" ? "refactor" : "qa"}-[1-9][0-9]*\\.md$`);
  function draftFiles(root: string, story: string, role: string) {
    const storyFolder = path.dirname(storyFile(root, story));
    return new Map([storyFolder, path.join(storyFolder, "records")].filter(folder => fs.existsSync(folder)).flatMap(folder =>
      fs.readdirSync(folder).filter(name => reportPattern(role).test(name)).map(name => {
        const file = path.join(folder, name);
        if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error("Invalid report draft path.");
        return [path.relative(root, file), hash(file)] as [string, string];
      })));
  }
  // Review drafts of the active independent refactor (its folder holds proposal, report and review-N.md).
  function refactorDrafts(root: string, task: string) {
    if (!/^\d{8}T\d{12}Z-[a-f0-9]{12}$/.test(task)) throw new Error("Invalid refactor task ID.");
    const folder = path.join(root, ".harness/refactor", task);
    if (!fs.existsSync(folder)) return new Map<string, string>();
    return new Map(fs.readdirSync(folder).filter(name => reportPattern("reviewer").test(name)).map(name => {
      const file = path.join(folder, name);
      if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error("Invalid report draft path.");
      return [path.relative(root, file), hash(file)] as [string, string];
    }));
  }
  // Fixed path: compaction deletes story.md, so this must not go through storyFile.
  const resultDraft = (story: string) => `.harness/stories/${story}/records/result-draft.md`;
  // Designer → planner requirement rounds for one story; past the limit the designer asks the user instead of looping.
  const MAX_FEEDBACK_ROUNDS = 3;
  function feedbackRounds(root: string, story: string) {
    let rounds = 0;
    for (const folder of [".harness/inbox/planner", ".harness/inbox/planner/processed"]) {
      const dir = path.join(root, folder);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (!/^\d{8}T\d{12}Z-[a-f0-9]{12}\.json$/.test(name)) continue;
        try { const message = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")); if (message.story === story && planningFeedback(message)) rounds++; } catch { /* unreadable records are not rounds */ }
      }
    }
    return rounds;
  }
  // Planner side of the designer round-trip: the feedback being answered and the checkpoint it started from.
  let feedbackPending: { story: string; id: string; checkpoint: string } | undefined, feedbackReminderSent = false;
  let designerStory: string | undefined, designBefore: string | undefined, designSelectionShown = false, directionSelectionShown = false, directionReminderSent = false, designNextReminderSent = false, runStartedAt = 0;
  // The planner answered a designer's requirement question (story.md + planning checkpoint saved, feedback acked): the
  // user's direction is carried to the new story revision and the designer continues without another selection.
  function returnToDesigner(root: string, state: State) {
    const pending = feedbackPending!;
    const returned = cli(root, "feedback-return", pending.id);
    feedbackPending = undefined; pi.appendEntry("c2h-feedback", {});
    return result("design", `디자인 피드백이 런타임을 통해 반환됐다: ${returned.id ?? pending.id}. 같은 디자인 방향으로 진행한다.`);
  }

  type PlanReview = { root: string; story: string; scope: string; report: string; response?: string };
  let planReviewer: Agent | undefined;
  function planReviewScope(story: string, ctx: ExtensionContext) {
    if (process.env.C2H_ROLE !== "planner") throw new Error("Plan review requires the Pi planner pane.");
    const { root, state, revision } = planningScope(story, ctx, "planner");
    if (state.action !== "plan" || state.story !== story) throw new Error("Plan review requires the current planning story.");
    const design = cli<DesignState>(root, "design-status", story).ready;
    const team = cli<{ roles: string[]; selected?: string[] }>(root, "roles", story);
    return { root, state, scope: JSON.stringify({ revision, design, roles: team.selected ?? team.roles }) };
  }
  function savedPlanReview(ctx: ExtensionContext, scope: ReturnType<typeof planReviewScope>, story: string) {
    const entry = ctx.sessionManager.getBranch().filter(entry => entry.type === "custom" && entry.customType === "c2h-plan-review").at(-1);
    const data = entry?.type === "custom" ? entry.data as PlanReview : undefined;
    return data?.root === scope.root && data.story === story && data.scope === scope.scope && typeof data.report === "string" && data.report.trim() ? data : undefined;
  }
  const reviewInstructions = () => `검토는 조언이며 구현 승인이 아니다. 지적을 story.md에 반영하고, 사용자만 정할 결정은 묻는다. 초안·디자인이 바뀌면 c2h_plan_review(story)로 다시 검토한다. 현재 초안 검토가 끝나면 c2h_plan_review(story, response="지적별 반영·보류 이유와 남은 위험")를 호출한다. ${feedbackPending ? "디자인 피드백 왕복이므로 c2h_plan_next를 호출하지 않고 자동 반환을 기다린다." : "그 뒤 범위·남은 위험을 설명하고 c2h_plan_next를 호출한다."} 새 요구나 범위 확대를 검토자 제안만으로 추가하지 않는다.`;
  async function planReview(story: string, ctx: ExtensionContext, signal?: AbortSignal, response?: string) {
    const scope = planReviewScope(story, ctx), saved = savedPlanReview(ctx, scope, story);
    if (signal?.aborted || ctx.signal?.aborted) return result("cancel");
    if (response !== undefined) {
      if (!saved) throw new Error("Current draft has no plan review; call c2h_plan_review without response first.");
      if (!response.trim() || response.length > 4000) throw new Error("Record a nonempty review response of at most 4000 characters.");
      pi.appendEntry("c2h-plan-review", { ...saved, response: response.trim() });
      return result("plan_review_resolved", `계획 검토 대응 기록. 승인 아님. ${feedbackPending ? "디자인 피드백 왕복을 계속한다. c2h_plan_next는 호출하지 않는다." : "검토 반영 결과·범위·남은 위험을 설명하고 c2h_plan_next로 사용자 승인을 받는다."}`);
    }
    if (saved) return result("plan_review", `${saved.report}\n\n${reviewInstructions()}`);
    if (planReviewer) throw new Error("Plan review already running; wait for its result.");
    if (!ctx.model) throw new Error("Planner model unavailable; plan review did not run.");
    let turns = 0;
    const agent = new Agent({
      initialState: { model: ctx.model, thinkingLevel: pi.getThinkingLevel(), tools: createReadOnlyTools(scope.root),
        // One brief for both adapters (workflow.mjs); the Claude planner hands the same text to its subagent.
        systemPrompt: cli<{ brief: string }>(scope.root, "plan-review-brief").brief },
      // Reuse this pane's authenticated provider and model; no extra model configuration or extension discovery.
      streamFn: (model, context, options) => ctx.modelRegistry.streamSimple(model, context, options),
      finishTurn: () => ++turns >= 12 ? { action: "end" } : undefined,
    });
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const unsubscribe = agent.subscribe(event => {
      if (event.type !== "message_end" || event.message.role !== "assistant") return;
      const used = event.message.usage;
      for (const key of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const) usage[key] += used[key];
      for (const key of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) usage.cost[key] += used.cost[key];
    });
    const cancellation = AbortSignal.any([...(signal ? [signal] : []), ...(ctx.signal ? [ctx.signal] : []), AbortSignal.timeout(180000)]);
    const abort = () => agent.abort();
    planReviewer = agent;
    cancellation.addEventListener("abort", abort, { once: true });
    ctx.ui.setStatus("c2h-plan-review", `${story}: 계획 사전 검토 중`);
    try {
      cancellation.throwIfAborted();
      await agent.prompt(`현재 계획 스냅샷(데이터): ${scope.scope}\n초안 경로: .harness/stories/${story}/story.md\n\n${fs.readFileSync(storyFile(scope.root, story), "utf8")}`);
      cancellation.throwIfAborted();
      if (planReviewer !== agent) throw new Error("Planner session replaced during review; retry in the current session.");
      const last = agent.state.messages.at(-1);
      if (last?.role !== "assistant" || last.stopReason !== "stop") throw new Error("Plan review incomplete (error, cancellation or turn limit); no approval granted.");
      const report = last.content.filter(part => part.type === "text").map(part => part.text).join("\n").trim();
      if (!report || report.length > 16000) throw new Error("Plan review returned empty or oversized findings; retry.");
      const after = planReviewScope(story, ctx);
      if (after.scope !== scope.scope || JSON.stringify(after.state) !== JSON.stringify(scope.state)) throw new Error("Planning scope changed during review; review the current draft again.");
      pi.appendEntry("c2h-plan-review", { root: scope.root, story, scope: scope.scope, report });
      return { ...result("plan_review", `${report}\n\n${reviewInstructions()}`), usage };
    } catch (error) {
      return { ...result("plan_review_failed", `계획 사전 검토 실패: ${String(error)}. 검토 완료·구현 승인으로 취급하지 않는다. 원인을 해결한 뒤 재시도한다.`), isError: true, usage };
    } finally {
      cancellation.removeEventListener("abort", abort); unsubscribe(); agent.abort();
      if (planReviewer === agent) planReviewer = undefined;
      ctx.ui.setStatus("c2h-plan-review", undefined);
    }
  }
  async function pendingPlanReview(story: string, ctx: ExtensionContext, signal?: AbortSignal) {
    if (process.env.C2H_ROLE !== "planner") return;
    const scope = planReviewScope(story, ctx), saved = savedPlanReview(ctx, scope, story);
    if (!saved) return planReview(story, ctx, signal);
    if (!saved.response?.trim()) return result("plan_review", `${saved.report}\n\n${reviewInstructions()}`);
  }
  if (process.env.C2H_ROLE === "planner") pi.registerTool({
    name: "c2h_plan_review", label: "계획 — 읽기 전용 사전 검토",
    description: "Review the current story draft with one independent read-only agent on this pane's model/thinking. Then reflect findings; changed drafts need a new review. Call again with response to record finding-by-finding dispositions before c2h_plan_next. Never approves implementation.",
    parameters: { type: "object", properties: { story: STORY_ID, response: { type: "string", minLength: 1, maxLength: 4000 } }, required: ["story"], additionalProperties: false } as const,
    execute: async (_id, params, signal, _onUpdate, ctx) => planReview(params.story, ctx, signal, params.response),
  });

  async function planNext(story: string, ctx: ExtensionContext, signal?: AbortSignal) {
    planSelectionShown = true;
    const root = roleRoot(ctx, "planner");
    const current = cli<State>(root, "resume", "planner");
    if (current.story && current.story !== story) throw new Error(`Story ID mismatch: the active story is ${current.story}. Pass only the story ID.`);
    if (current.action !== "plan" || current.busy) throw new Error(`c2h: ${JSON.stringify(current)}`);
    if (!ctx.hasUI) throw new Error("Selection UI unavailable; no approval granted.");
    if (signal?.aborted) return result("cancel");
    const pendingReview = await pendingPlanReview(story, ctx, signal);
    if (pendingReview) return pendingReview;
    const file = storyFile(root, story), before = hash(file);
    const designState = cli<DesignState>(root, "design-status", story), acceptedDesign = designState.ready;
    const team = cli<{ roles: string[]; selected?: string[] }>(root, "roles", story), roles = team.roles, selectedRoles = team.selected ?? roles;
    const { title, choices, missing } = cli<{ title: string; choices: { action: string; target?: string; label: string; next?: string }[]; missing?: string }>(root, "plan-options", story);
    if (missing) throw new Error(missing);
    // The first question is how the story runs. Auto takes the menu's recommended handoff and the end review from the plan
    // (workflow.mjs autoReview) without asking; the usual run opens the menu. With no handoff to offer only the menu opens.
    const recommended = choices.find(choice => choice.target);
    const options = cli<{ mode: { title: string; options: { auto: boolean; label: string }[] }; review: string[] }>(root, "auto-options", story);
    let mode = options.mode.options.find(option => !option.auto), choice = recommended;
    if (recommended) {
      const modeLabel = await questionSelect(ctx, options.mode.title, options.mode.options.map(option => option.label), { signal });
      mode = signal?.aborted ? undefined : options.mode.options.find(option => option.label === modeLabel);
      if (!mode) return result("cancel");
    }
    if (!mode!.auto) {
      const selected = await questionSelect(ctx, title, choices.map(choice => choice.label), { signal });
      choice = signal?.aborted ? undefined : choices.find(choice => choice.label === selected);
    }
    if (!choice?.target) return result(choice?.action ?? "cancel");
    if (hash(file) !== before) throw new Error("Story changed while choosing; show the new scope and ask again.");
    if (JSON.stringify(cli<DesignState>(root, "design-status", story)) !== JSON.stringify(designState)) throw new Error("Design changed while choosing; ask again.");
    const latest = cli<State>(root, "resume", "planner");
    if (latest.action === "blocked" || latest.busy) throw new Error(`c2h: ${JSON.stringify(latest)}`);
    if (JSON.stringify(latest) !== JSON.stringify(current)) throw new Error("Planning state changed while choosing; ask again.");
    const afterTeam = cli<{ roles: string[]; selected?: string[] }>(root, "roles", story);
    if (!afterTeam.roles.includes(choice.target)) throw new Error("Recipient is no longer running; no handoff saved.");
    if (JSON.stringify(afterTeam.selected ?? afterTeam.roles) !== JSON.stringify(selectedRoles)) throw new Error("Selected roles changed while choosing; ask again.");
    const auto = mode!.auto, autoRoles = auto ? options.review : [];
    cli(root, "auto", story, ...(auto ? ["--roles", autoRoles.join(",") || "none"] : ["--off"]));
    const autoNote = auto ? ` 자동 진행: 추천대로 ${choice.target === "designer" ? "디자이너" : "실행자"}에게 넘겼고 완료 직전까지 묻지 않고 진행한다. 끝 검토: ${autoRoles.join(", ") || "없음"}.` : "";
    if (choice.action === "design") {
      const sent = cli(root, "send", "--from", "planner", "--to", "designer", "--story", story,
        "--message", JSON.stringify({ type: "c2h_design_request", story_hash: before,
          message: `.harness/stories/${story}/story.md 범위의 화면·상호작용 설계 요청. 사용자와 방향만 고른 뒤 design.md·preview.html 한 벌을 만든다. 요구 변경은 플래너와 자동으로 주고받고, 확정된 설계는 이 스토리 범위 그대로 실행자에게 자동 인계된다. 소스·story.md·checkpoint 변경 금지.` }));
      return result("design", `설계 요청 저장: ${sent.id}. 디자이너가 사용자와 방향을 고른 뒤 설계·미리보기를 만든다. 이후 플래너 재검토와 실행자 인계는 자동이며, 이 선택이 확정 설계의 구현 승인이다.${autoNote}`);
    }
    if (JSON.stringify(cli<DesignState>(root, "design-status", story).ready) !== JSON.stringify(acceptedDesign)) throw new Error("Design changed while choosing; ask again.");
    const designArgs = acceptedDesign ? ["--design", acceptedDesign.design.file, "--preview", acceptedDesign.design.preview,
      "--design-hash", acceptedDesign.design.hash, "--preview-hash", acceptedDesign.design.preview_hash] : [];
    const sent = cli(root, "handoff", story, "--approved", "--story-hash", before, ...designArgs);
    pi.appendEntry("c2h-context", { key: `planned:${story}` });
    return result("handoff", `승인된 스토리 인계 저장: ${sent.id}. 수신·착수는 실행자의 ack/체크포인트로 확인한다. 저장만으로 구현 완료나 수신을 주장하지 않는다.${autoNote}`);
  }

  pi.registerTool({
    name: "c2h_verify_workspace", label: "QA — 독립 검증 공간",
    description: "Prepare an independent copied product tree for the frozen QA request without Git/dependency links. QA may build/start servers and run the story's completion-condition scenarios inside this copy using only approved nonproduction accounts/data; this is not an OS sandbox.",
    parameters: { type: "object", properties: { requestId: { type: "string" } }, required: ["requestId"], additionalProperties: false } as const,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const root = roleRoot(ctx, "qa"); if (signal?.aborted) return result("cancel");
      const workspace = cli<{ product: string; limitation: string }>(root, "verification-workspace", params.requestId);
      return result("prepared", `독립 검증 제품 복사본: ${workspace.product}. C2H_SUBJECT를 이 경로로 지정한다. QA 전용 복사본에서 허용된 build/start와 story.md 완료 조건의 브라우저 시나리오를 실행한다. 승인된 비운영 데이터만 사용하며 source tree는 수정하지 않는다. ${workspace.limitation}`);
    },
  });

  pi.registerTool({
    name: "c2h_plan_next", label: "계획 완료 — 다음 행동",
    description: "After presenting the saved scope and plan-review dispositions, open the existing selection UI. Pi planner must review the current draft with c2h_plan_review and record its response first; missing review returns findings, not approval. Live executor/designer handoff grants implementation approval; QA/refinement/discussion do not. Never replace with a prose question.",
    parameters: { type: "object", properties: { story: STORY_ID }, required: ["story"], additionalProperties: false } as const,
    execute: async (_id, params, signal, _onUpdate, ctx) => planNext(params.story, ctx, signal),
  });

  // Completion is already recorded by the executor's automatic flow; this only seals the human summary into result.md.
  async function storyNext(story: string, summary: string, ctx: ExtensionContext, signal?: AbortSignal) {
    completionSelectionShown = true;
    const root = roleRoot(ctx, "planner"), state = cli<State>(root, "resume", "planner");
    if (state.busy || state.action !== "plan_next" || state.phase !== "done" || state.story !== story || state.message?.story !== story || state.result)
      throw new Error("Completion summary requires the current uncompressed DONE handoff.");
    if (signal?.aborted) return result("cancel");
    const file = path.resolve(root, summary);
    if (file !== path.join(root, resultDraft(story)) || fs.realpathSync(file) !== file)
      throw new Error("Save the completion summary as records/result-draft.md in this story.");
    const completed = cli<{ result: string; commit?: string; commit_skipped?: string }>(root, "compact-story", story, "--summary", summary, "--summary-hash", hash(file), "--approved");
    const delivery = completed.commit ? `로컬 커밋: ${completed.commit}. 푸시하지 않았다.` : `로컬 커밋 없음: ${completed.commit_skipped ?? "이미 확정된 결과"}.`;
    return result("finalized", `완료 결과 확정: ${completed.result}. 나머지 스토리 파일은 정리됐다. ${delivery} 사용자에게 이 경로와 한 일, 커밋 결과를 짧게 알린다. .harness/stories/index.md에 예정 스토리가 남아 있으면 의존성이 풀린 다음 것 하나를 한 줄로 제안하고 답을 기다린다. 사용자가 정하기 전에는 계획을 시작하지 않는다. planning_request ${state.message.id}는 다음 스토리의 planning checkpoint 저장 후 ack한다.`);
  }

  pi.registerTool({
    name: "c2h_story_next", label: "스토리 완료 — 결과 정리",
    description: "Planner: after an automatic DONE handoff, seal records/result-draft.md as result.md. The executor wrote the draft at completion; fix only what is wrong, and write it yourself only if it is missing (`# SNNN — title`, `## 한 일`, optional `## 결정과 한계` (at most 3 lines) and `## 바뀐 파일`; no per-role or per-step history). Every other story file is then removed. Then propose the next planned story from index.md and wait; never plans or implements on its own.",
    parameters: { type: "object", properties: { story: STORY_ID, summary: { type: "string" } }, required: ["story", "summary"], additionalProperties: false } as const,
    execute: async (_id, params, signal, _onUpdate, ctx) => storyNext(params.story, params.summary, ctx, signal),
  });

  function planningScope(story: string, ctx: ExtensionContext, role: "planner" | "designer") {
    const root = roleRoot(ctx, role), state = cli<State>(root, "resume", role);
    if (state.busy || state.action === "blocked" || state.phase !== "planning" || state.checkpoint?.story && state.checkpoint.story !== story)
      throw new Error(`Planning scope unavailable: ${JSON.stringify(state)}`);
    return { root, state, revision: hash(storyFile(root, story)) };
  }

  pi.registerTool({
    name: "c2h_design_direction", label: "디자인 방향 — 취향 선택",
    description: "Open the user's direction choice (plus Chat about this) for 2–3 options, first recommended. Each option must already be a mockup in the story's preview.html marked with its own data-variant; the picker does not open when mockups and options differ in number. noMockup=\"reason\" skips mockups only for a small change or a repeated pattern under a recorded product direction. scope: \"product\" = a look for the whole product (first design of a new product, or a redesign the user asked for); \"existing\" = the product already has its look, keep it and choose only this screen (use when no product direction is recorded yet); \"story\" = this screen's composition on top of .harness/design/DESIGN.md and base.css. Save the explicit direction before the final design; this never approves implementation.",
    parameters: { type: "object", properties: { story: STORY_ID, directions: { type: "array", minItems: 2, maxItems: 3,
      items: { type: "object", properties: { label: { type: "string", minLength: 1, maxLength: 100 }, description: { type: "string", minLength: 1, maxLength: 800 } }, required: ["label", "description"], additionalProperties: false } }, scope: { type: "string", enum: ["product", "story", "existing"] }, noMockup: { type: "string", minLength: 1, maxLength: 200 } }, required: ["story", "directions"], additionalProperties: false } as const,
    async execute(_id, params, signal, _onUpdate, ctx) {
      directionSelectionShown = true;
      const { root, revision } = planningScope(params.story, ctx, "designer");
      designerStory = params.story;
      if (!ctx.hasUI) throw new Error("Selection UI unavailable; no direction approved.");
      if (signal?.aborted) return result("cancel");
      // The picker adds its own chat entry; a model-supplied one would show twice.
      const directions = params.directions.filter(direction => !/^chat about this/i.test(direction.label.trim()));
      if (directions.length < 2) throw new Error("Propose 2–3 real design directions; the picker adds Chat about this itself.");
      if (new Set(directions.map(direction => direction.label)).size !== directions.length) throw new Error("Design directions must be distinct.");
      // Models often mark the first label as recommended themselves; never show the prefix twice.
      const labels = directions.map((direction, i) => `${i === 0 && !direction.label.startsWith("추천") ? "추천 — " : ""}${direction.label} · ${direction.description}`);
      // product: a look for the whole product (new product, or a redesign the user asked for). existing: the product had
      // its look before any direction was recorded; it is kept. story: only this screen under the recorded direction.
      const recorded = Boolean(cli<DesignState & { product?: unknown }>(root, "design-status", params.story).product);
      const kind = params.scope === "product" ? "product" : recorded ? "story" : params.scope === "existing" ? "existing" : "product", product = kind === "product";
      // The user chooses between screens, not labels: every direction has its mockup unless this screen only repeats a
      // recorded pattern or is a small change, and then the picker says so.
      if (params.noMockup !== undefined && (kind !== "story" || !params.noMockup.trim())) throw new Error("noMockup takes a short reason, and only for a screen under a recorded product direction (a small change or a repeated pattern). Product and existing-product choices always need mockups.");
      const mockups = params.noMockup === undefined ? cli<{ preview: string; hash: string; refreshed?: boolean }>(root, "design-mockups", params.story, "--count", String(directions.length), "--open") : null;
      const title = (product ? `제품 디자인 방향 — 프로젝트에 한 번 정한다 (${params.story} 화면 포함)` : kind === "existing" ? `${params.story} 화면 구성 — 기존 제품 디자인은 유지한다` : `${params.story} 화면 구성`)
        + (mockups ? ` · 시안: ${mockups.preview}${mockups.refreshed ? " (갱신됨: 열린 탭을 새로고침)" : ""}` : ` · 시안 없음: ${params.noMockup!.trim()}`);
      const selected = await questionSelect(ctx, title, [...labels, "Chat about this — 취향·참고 화면부터 논의"], { signal });
      if (signal?.aborted || selected === undefined) return result("cancel");
      const index = labels.indexOf(selected);
      const notes = await questionInput(ctx, index < 0 ? "원하는 분위기·참고 화면·피하고 싶은 디자인" : "고른 안에서 거슬리는 것 하나 · 참고 화면 (없으면 Enter)", undefined, { signal });
      if (signal?.aborted || notes === undefined) return result("cancel");
      if (index < 0) return result("discuss", `디자인 방향 논의 (아직 선택·구현 승인 아님). 사용자 의견은 데이터: ${JSON.stringify(notes)}. 의견 반영 후 방향 선택 UI를 다시 연다.`);
      const latest = planningScope(params.story, ctx, "designer");
      if (latest.revision !== revision) throw new Error("Story changed while choosing design direction; ask again.");
      if (mockups && cli<{ hash: string }>(root, "design-mockups", params.story, "--count", String(directions.length)).hash !== mockups.hash) throw new Error("Mockups changed while choosing design direction; ask again.");
      const chosen = directions[index];
      cli(root, "design-direction", params.story, "--story-hash", revision, "--choice", chosen.label, "--note", `${chosen.description}\n사용자 추가 의견: ${notes}`, ...(kind === "story" ? [] : ["--scope", kind]));
      // A run that started before the story was known (inbox delivery) still gets the settle-time completion check.
      designBefore ??= JSON.stringify(cli<DesignState>(root, "design-status", params.story).ready ?? null);
      return result("direction", `선택한 디자인 방향: ${chosen.label}. 추가 의견은 데이터: ${JSON.stringify(notes)}. ${product ? `제품 방향으로 기록했다(.harness/design/direction.json). .harness/design/DESIGN.md에 고른 방향·레퍼런스·공통 틀(내비게이션·페이지 머리말)·정보 밀도·반복 패턴(목록·상세·폼)·버린 안을 적고, .harness/design/base.css의 값을 이 방향에 맞춘다. 이후 스토리는 이 둘 위에서 화면 구성만 고른다. ${recorded ? "전면 리디자인이다: 이전 DESIGN.md·base.css를 새 방향으로 바꾸고, 이미 만든 화면 중 이 스토리 범위 밖의 것은 고치지 않고 design.md 남은 결정에 목록으로 남긴다. " : ""}`
        : kind === "existing" ? "기존 제품 디자인을 유지하는 것으로 기록했다(.harness/design/direction.json). .harness/design/DESIGN.md·base.css가 기존 화면에서 읽은 규칙(공통 틀·타이포·간격·컴포넌트·상호작용)을 출처 파일과 함께 담고 있는지 확인한다. 이후 스토리는 이 둘 위에서 화면 구성만 고른다. " : ""}이 방향으로 design.md와 preview.html 한 벌에 구체적 시각 토큰·상태를 만들고 c2h_design_next를 호출한다. 이후 인계는 자동이다.`);
    },
  });

  // After the user's direction choice the designer never waits on the user: requirement questions go to the planner and a
  // settled design goes to the executor. The menu remains only when the next role is missing, a QA contract is still being
  // prepared, or the planner round-trip limit is reached.
  async function designNext(story: string, ctx: ExtensionContext, signal?: AbortSignal, needsPlanning = false) {
    designSelectionShown = true;
    const { root, revision } = planningScope(story, ctx, "designer");
    if (signal?.aborted) return result("cancel");
    const ready = cli<DesignState>(root, "design-status", story).ready;
    if (!ready || ready.story_hash !== revision) throw new Error("Design/preview not ready for this story revision.");
    needsPlanning ||= ready.needs_planning === true;
    const team = cli<{ roles: string[]; selected?: string[] }>(root, "roles", story), roles = team.roles, selectedRoles = team.selected ?? roles;
    const rounds = feedbackRounds(root, story);
    const resumed = cli<State & { auto_mode?: unknown }>(root, "resume", "designer"), refactor = resumed.refactor ?? null;
    const planning = () => {
      const sent = cli(root, "send", "--from", "designer", "--to", "planner", "--story", story, "--message", JSON.stringify({ type: "c2h_plan_feedback", story_hash: revision, design: ready.design,
        message: "design.md의 '남은 결정'에 적힌 요구사항·범위 질문을 검토해 story.md에 반영한다. 사용자 결정이 필요한 것만 사용자에게 묻는다. 구현 승인 아님." }));
      return result("planning", `요구사항 재검토 자동 인계: ${sent.id} (${rounds + 1}/${MAX_FEEDBACK_ROUNDS}회차). 플래너가 반영하면 같은 디자인 방향으로 이 pane에 다시 요청이 온다.`);
    };
    const handoff = () => {
      const sent = cli(root, "handoff", story, "--approved", "--from", "designer", "--story-hash", revision, "--design", ready.design.file,
        "--preview", ready.design.preview, "--design-hash", ready.design.hash, "--preview-hash", ready.design.preview_hash);
      return result("handoff", `스토리·디자인·미리보기 자동 인계: ${sent.id}. 실행자는 고정된 문서·시안을 읽고 동일 범위만 구현한다. 저장만으로 착수를 주장하지 않는다.`);
    };
    if (needsPlanning && roles.includes("planner") && rounds < MAX_FEEDBACK_ROUNDS) return planning();
    if (!needsPlanning && roles.includes("executor") && !refactor) return handoff();
    // On auto the round limit asks nobody: the open questions go into the design and the design goes to the executor.
    if (needsPlanning && resumed.auto_mode && roles.includes("planner") && roles.includes("executor") && !refactor)
      return result("auto_handoff", "자동 진행: 플래너 왕복이 3회를 넘었다. 사용자에게 묻지 않는다. 남은 요구 질문을 design.md '남은 결정'에 '자동 진행으로 넘김: 질문 / 설계에서 택한 기본값'으로 적고, needsPlanning=false로 c2h_design_next를 다시 호출해 실행자에게 넘긴다.");
    const reason = needsPlanning ? (roles.includes("planner") ? `플래너 재검토 ${rounds}회 반복 — 직접 결정 필요` : "플래너 미실행") : refactor ? `독립 리팩터링 ${refactor.id} 진행 중 — 끝난 뒤 실행자 인계` : "실행자 미실행";
    if (!ctx.hasUI) throw new Error(`Automatic design handoff stopped (${reason}); selection UI unavailable.`);
    const choices = [
      ...(!needsPlanning && !refactor && roles.includes("executor") ? [{ action: "handoff", target: "executor", label: "스토리·디자인 승인 — 구현 승인·실행자에게 넘기기" }] : []),
      ...(roles.includes("planner") ? [{ action: "planning", target: "planner", label: "요구사항 재검토·플래너에게 보내기" }] : []),
      { action: "refine", target: undefined, label: "디자인 보강하기" },
      { action: "discuss", target: undefined, label: "Chat about this — 디자인 논의하기" },
    ];
    const selected = await questionSelect(ctx, `${story} 디자인 완료 (${reason}) — 미리보기: ${ready.design.preview}`, choices.map(choice => choice.label), { signal });
    const choice = signal?.aborted ? undefined : choices.find(choice => choice.label === selected);
    if (!choice?.target) return result(choice?.action ?? "cancel");
    const after = planningScope(story, ctx, "designer");
    if (after.revision !== revision || JSON.stringify(cli<DesignState>(root, "design-status", story).ready) !== JSON.stringify(ready)) throw new Error("Design scope changed while choosing; present it and ask again.");
    if (!cli<{ roles: string[] }>(root, "roles").roles.includes(choice.target)) throw new Error("Recipient is no longer running; no handoff saved.");
    const afterTeam = cli<{ roles: string[]; selected?: string[] }>(root, "roles", story);
    if (JSON.stringify(afterTeam.selected ?? afterTeam.roles) !== JSON.stringify(selectedRoles)) throw new Error("Selected roles changed while choosing; ask again.");
    if (JSON.stringify(cli<State>(root, "resume", "designer").refactor ?? null) !== JSON.stringify(refactor)) throw new Error("Refactor state changed while choosing; ask again.");
    return choice.action === "planning" ? planning() : handoff();
  }

  pi.registerTool({
    name: "c2h_design_next", label: "디자인 완료 — 자동 인계",
    description: "After the user's direction choice, save one design.md and one preview.html (edit in place, no numbered versions) and call this. needsPlanning=true preserves precedence and sends requirement questions to the planner. Then the exact story+design+preview scope goes to the executor; who reviews the result is chosen after the last unit. Set needsPlanning=true only when the story's scope or acceptance criteria must change; interaction details within decided behaviour are design decisions: put your recommendation in design.md and keep needsPlanning=false.",
    parameters: { type: "object", properties: { story: STORY_ID, design: { type: "string" }, preview: { type: "string" }, needsPlanning: { type: "boolean" } }, required: ["story", "design", "preview"], additionalProperties: false } as const,
    async execute(_id, params, signal, _onUpdate, ctx) {
      designSelectionShown = true;
      const { root } = planningScope(params.story, ctx, "designer");
      if (signal?.aborted) return result("cancel");
      cli(root, "design-ready", params.story, "--design", params.design, "--preview", params.preview, ...(params.needsPlanning ? ["--needs-planning"] : []));
      return designNext(params.story, ctx, signal, params.needsPlanning);
    },
  });

  if (process.env.C2H_ROLE === "refactor") {
    pi.registerTool({
      name: "c2h_refactor_next", label: "작은 리팩터링 — 사용자 승인",
      description: "Refactor only. Save a bounded proposal Markdown under .harness/refactor/, then open native approval/discussion choices. taskId resumes the same proposal. After approval refactor edits the source itself in this pane; cancellation/discussion never approves.",
      parameters: { type: "object", properties: { proposal: { type: "string" }, taskId: REQUEST_ID }, additionalProperties: false } as const,
      async execute(_id, params, signal, _onUpdate, ctx) {
        const root = roleRoot(ctx, "refactor");
        if (signal?.aborted || ctx.signal?.aborted) return result("cancel");
        if (!ctx.hasUI) throw new Error("Selection UI unavailable; no approval granted.");
        if (params.proposal !== undefined) cli(root, "refactor-propose", "--summary", params.proposal);
        const scope = refactorScope(root, params.taskId), { task, roles } = scope;
        const options = [task.review_required === false ? "승인 — 직접 수정 (독립 리뷰 생략)" : "승인 — 직접 수정", "계속 논의"];
        const selected = await questionSelect(ctx, `${task.id} 작은 리팩터링 승인\n${scope.proposal}`, options, { signal });
        if (signal?.aborted || ctx.signal?.aborted || selected === undefined) return result("cancel");
        const after = refactorScope(root, task.id);
        if (JSON.stringify(after) !== JSON.stringify(scope)) throw new Error("Refactor state changed while choosing; show the proposal and ask again.");
        if (!options.includes(selected)) throw new Error("Unknown refactor choice; no approval granted.");
        if (selected === options[1]) return result("discuss");
        // Legacy tasks without a policy retain mandatory review.
        const missing = (task.review_required === false ? [] : ["reviewer"]).filter(role => !roles.includes(role));
        if (missing.length) throw new Error(`${missing.join(", ")} is not running; no approval saved.`);
        cli(root, "refactor-approve", task.id, "--approved", "--proposal-hash", task.proposal_hash, "--baseline", task.baseline);
        return result("handoff", `작은 리팩터링 승인 저장: ${task.id}. 이 pane에서 바로 이어간다: refactor-start ${task.id} → 수정 전 검증 → 합의한 수정 → 같은 검증 → refactor-finish. ${task.review_required === false ? "독립 리뷰 생략: 그 사실을 밝히고 refactor-done으로 닫는다" : "끝나면 reviewer가 자동으로 리뷰한다"}. 승인은 착수·완료가 아니다.`);
      },
    });
  }

  // The Pi stand-in for Claude's AskUserQuestion, which the role docs and FLOW name for every user decision
  // (executor and refactor; the reviewer uses it for the user's choice of findings to fix).
  // Multiple choice opens questionMulti: Space toggles a row, Enter submits, and the first row selects everything.
  if (["executor", "refactor", "reviewer"].includes(process.env.C2H_ROLE ?? "")) pi.registerTool({
    name: "c2h_ask", label: "사용자 선택",
    description: "Pi executor and refactor: the native choice dialog wherever the role docs/FLOW say AskUserQuestion. Shows the exact options (2-8 distinct) as one single choice, or with multiple=true lets the user toggle options with Space and submit with Enter (default none selected; the dialog adds its own '전체 선택' first row, so never pass a select-all option). With an input label (single or multiple), one more row opens a text field and the typed text comes back as the user's own words (the unit gate's 수정 요청, or a question that turns the choice into a conversation). Returns the chosen option text as data. Cancel/empty/no UI is never a choice or approval; the current work then waits for the user's explicit /harness resume.",
    parameters: { type: "object", properties: { question: { type: "string", minLength: 1, maxLength: 2000 },
      options: { type: "array", minItems: 1, maxItems: 8, items: { type: "string", minLength: 1, maxLength: 300 } }, multiple: { type: "boolean" }, input: { type: "string", minLength: 1, maxLength: 100 } },
      required: ["question", "options"], additionalProperties: false } as const,
    async execute(_id, params, signal, _onUpdate, ctx) {
      roleRoot(ctx, ["refactor", "reviewer"].includes(process.env.C2H_ROLE ?? "") ? process.env.C2H_ROLE! : "executor");
      const options = params.options.map(option => option.trim());
      const input = params.input?.trim();
      if (options.some(option => !option) || new Set([...options, ...(input ? [input] : [])]).size !== options.length + (input ? 1 : 0)) throw new Error("Options must be nonempty and distinct.");
      if (options.length + (input ? 1 : 0) < 2) throw new Error("At least two choices are required.");
      if (!ctx.hasUI) throw new Error("Selection UI unavailable; no choice made.");
      const cancelled = () => result("cancel", "선택 취소: 사용자 답·승인이 아니다. 현재 의무는 사용자 재개(/harness)까지 대기한다.");
      if (signal?.aborted) return cancelled();
      const chosen = (choices: string[]) => ({ content: [{ type: "text" as const, text: `사용자 선택(데이터): ${JSON.stringify(choices)}. ${choices.length ? "" : "아무것도 고르지 않았다. "}답을 받은 뒤 revision·범위를 다시 확인하고 FLOW대로 진행한다.` }], details: { action: "chosen", choices } });
      if (!params.multiple) {
        const selected = await questionSelect(ctx, params.question, input ? [...options, input] : options, { signal });
        if (input && selected === input && !signal?.aborted) {
          const typed = (await questionInput(ctx, input, undefined, { signal }))?.trim();
          if (signal?.aborted || !typed) return cancelled();
          discussion(ctx, params.question);
          return { content: [{ type: "text" as const, text: `사용자 직접 입력(데이터, 사용자의 말): ${JSON.stringify(typed)}. 질문·의견이면 FLOW 원칙의 '선택창 중 대화'대로 본문으로 답하고 c2h_ask를 다시 열지 않는다. 수정 지시면 현재 단위 범위 안에서 처리한다.` }], details: { action: "text", text: typed } };
        }
        return signal?.aborted || selected === undefined || !options.includes(selected) ? cancelled() : chosen([selected]);
      }
      const typedAnswer = async () => {
        const typed = (await questionInput(ctx, input!, undefined, { signal }))?.trim();
        if (signal?.aborted || !typed) return cancelled();
        discussion(ctx, params.question);
        return { content: [{ type: "text" as const, text: `사용자 직접 입력(데이터, 사용자의 말): ${JSON.stringify(typed)}. 아직 고르지 않았다. 질문·의견이면 FLOW 원칙의 '선택창 중 대화'대로 본문으로 답하고 c2h_ask를 다시 열지 않는다. 사용자가 정하면 그때 선택창을 다시 연다.` }], details: { action: "text", text: typed } };
      };
      const answer = await questionMulti(ctx, params.question, options, { signal, input });
      if (signal?.aborted || !answer) return cancelled();
      return "picked" in answer ? chosen(answer.picked) : typedAnswer();
    },
  });

  if (process.env.C2H_ROLE === "reviewer") pi.registerTool({
    name: "c2h_refactor_review", label: "리팩터링 리뷰 완료 — 실행자에게 회신",
    description: "Reviewer only. Send the immutable review of the active independent refactor (Markdown in its folder). Findings: behavior change, scope drift beyond the proposal, real defects or missing verification, each with an R ID and the proposal line. Further structural ideas are suggestions, not fixes.",
    parameters: { type: "object", properties: { taskId: REQUEST_ID, review: { type: "string" } }, required: ["taskId", "review"], additionalProperties: false } as const,
    execute: async (_id, params, signal, _onUpdate, ctx) => refactorReview(params.taskId, params.review, ctx, signal),
  });

  async function refactorReview(taskId: string, review: string, ctx: ExtensionContext, signal?: AbortSignal) {
      reportSelectionShown = true;
      const root = roleRoot(ctx, "reviewer");
      if (signal?.aborted) return result("cancel");
      const state = cli<State>(root, "resume", "reviewer");
      if (state.busy || state.action !== "refactor_review" || state.task?.id !== taskId) throw new Error(`Refactor review is not pending or the task changed: ${state.action}`);
      cli(root, "refactor-review", taskId, "--review", review);
      return result("send", `리팩터 리뷰 회신 저장: ${taskId}. 실행자가 수정안과 대조해 반영하거나 마친다.`);
  }

  pi.registerTool({
    name: "c2h_quality_next", label: "검증 완료 — 종합 결과에 제출",
    description: "Designer/QA/refactor: submit a correlated immutable quality report without another approval. Executor receives one result after every requested report. Refactor: submit only after the in-pane briefing and the user's choice, recorded under the report's '## 사용자 선택'; the executor applies exactly those proposals and never auto-applies the rest. Designer/QA: only plan-backed required findings are fixes.",
    parameters: { type: "object", properties: { requestId: { type: "string" }, report: { type: "string" } }, required: ["requestId", "report"], additionalProperties: false } as const,
    execute: async (_id, params, signal, _onUpdate, ctx) => qualityNext(params.requestId, params.report, ctx, signal),
  });

  async function qualityNext(requestId: string, report: string, ctx: ExtensionContext, signal?: AbortSignal) {
      reportSelectionShown = true;
      const role = process.env.C2H_ROLE;
      if (role !== "designer" && role !== "qa" && role !== "refactor") throw new Error("Use designer, qa or refactor pane for check reports.");
      const root = roleRoot(ctx, role);
      if (signal?.aborted) return result("cancel");
      const state = cli<State>(root, "resume", role);
      if (state.busy || state.action === "blocked") throw new Error(`c2h: ${JSON.stringify(state)}`);
      const quality = cli<Quality>(root, "quality-status", requestId);
      if (!quality.checks.includes(role) || !quality.pending.includes(role) && !quality.recovery) throw new Error("This role has no pending check in the batch.");
      const file = path.resolve(root, report), folder = path.dirname(storyFile(root, quality.request.story));
      if (!file.startsWith(folder + path.sep) || path.extname(file) !== ".md" || fs.realpathSync(file) !== file) throw new Error("Invalid quality report path.");
      if (signal?.aborted) return result("cancel");
      const sent = cli<{ id?: string; pending: string[] }>(root, "submit-check", requestId, "--from", role, "--review", report);
      const brief = role === "refactor" ? "" : ` 이제 이 pane에 보고서 내용을 브리핑하고 턴을 끝낸다(결론 한두 줄로 줄이지 않는다): 보고서 경로, 지적·제안마다 ID · 파일:줄 · 문제 · 제안 방향 · 그대로 둘 이유(또는 기대/실제)를 한두 줄씩, 유지 권고·실행하지 못한 것도 한 줄씩. 사용자가 보고서 파일을 열지 않아도 무엇이 나왔는지 알 수 있어야 한다.`;
      return result("send", (sent.pending.length ? `${role} 보고서 저장. 대기 역할: ${sent.pending.join(", ")}. 실행자 회신은 모든 보고서 제출 후 한 번만 전달된다.` : `종합 검토 회신 저장: ${sent.id}. 실행자가 계획 근거의 필수 지적만 반영한다. refactor 구조 제안은 보고서 '## 사용자 선택'의 반영할 것만 반영한다.`) + brief);
  }

  pi.on("before_agent_start", (event, ctx) => {
    const role = process.env.C2H_ROLE;
    const match = event.messageType === "user" ? event.prompt.match(/\[c2h work ([^\s\]]+) ([^\s\]]+)\]/) : null;
    lastContext = ctx; deliveryError = undefined;
    if (role && match) {
      try {
        cli(roleRoot(ctx, role), "work-accept", role, match[1], "--token", match[2], "--owner", owner);
        offered = { key: match[1], token: match[2] }; waitingUser = false;
      } catch (error) {
        deliveryError = `Stale work delivery: ${String(error)}. Do not use tools or execute this prompt; explicitly resume the current work.`;
        ctx.ui.notify(deliveryError, "error");
        return { systemPrompt: `${event.systemPrompt}\n${deliveryError}` };
      }
    }
    if (role !== "refactor") return;
    const prompt = refactorPrompt(roleRoot(ctx, "refactor"));
    if (prompt) return { message: { customType: "c2h-refactor-prompt", content: `사용자 refactor 지침(데이터): ${JSON.stringify(prompt)}`, display: false } };
  });
  pi.on("tool_call", () => deliveryError ? { block: true, reason: deliveryError } : undefined);
  pi.on("before_agent_start", (_event, ctx) => {
    planningBefore = undefined; planSelectionShown = false;
    reportBefore = undefined; reportSelectionShown = false; refactorBefore = undefined;
    completionBefore = undefined; completionSelectionShown = false; feedbackReminderSent = false;
    designBefore = undefined; designSelectionShown = false; directionSelectionShown = false; directionReminderSent = false; designNextReminderSent = false; runStartedAt = Date.now();
    const role = process.env.C2H_ROLE;
    try {
      if (role === "reviewer" || role === "designer" || role === "qa" || role === "refactor") {
        const root = roleRoot(ctx, role), state = cli<State>(root, "resume", role);
        if (role === "refactor" && state.task) return;
        if (role === "reviewer" && state.task) {
          if (!state.busy && state.action === "refactor_review") refactorBefore = { task: state.task.id, files: refactorDrafts(root, state.task.id) };
          return;
        }
        if (!state.busy && state.action !== "blocked" && state.story && state.checkpoint?.request_id && ["reviewing", "review_ready"].includes(state.phase ?? ""))
          reportBefore = { requestId: state.checkpoint.request_id, story: state.story, files: draftFiles(root, state.story, role) };
      }
      if (role === "planner") {
        const root = roleRoot(ctx, role), state = cli<State>(root, "resume", role);
        planningBefore = JSON.stringify(state.checkpoint ?? null);
        if (!state.busy && state.action === "plan_next" && state.phase === "done" && state.story && state.message && !state.result) {
          const file = path.join(root, resultDraft(state.story));
          completionBefore = { story: state.story, requestId: state.message.id, digest: fs.existsSync(file) ? hash(file) : undefined };
        }
      }
      if (role === "designer" && designerStory) {
        const root = roleRoot(ctx, role), state = cli<State>(root, "resume", role);
        if (state.phase === "planning" && !state.busy && state.action !== "blocked") designBefore = JSON.stringify(cli<DesignState>(root, "design-status", designerStory).ready ?? null);
      }
    } catch (error) { ctx.ui.notify(String(error), "error"); }
  });
  pi.on("agent_before_settle", async (event, ctx) => {
    if (waitingUser || deliveryError || event.outcome !== "completed" || ctx.mode !== "tui" || ctx.hasPendingMessages() || ctx.ui.getEditorText().trim()) return;
    try {
      let selected;
      if (process.env.C2H_ROLE === "planner" && feedbackPending) {
        // Until the designer's question is answered, the planning menu stays closed: this run belongs to the round-trip.
        const root = roleRoot(ctx, "planner"), state = cli<State>(root, "resume", "planner"), pending = feedbackPending;
        if (state.busy || state.action !== "plan" || state.phase !== "planning" || state.story !== pending.story) return;
        const unacked = cli<NonNullable<State["message"]>[]>(root, "inbox", "planner").some(message => message.id === pending.id);
        const obligation = cli<WorkView>(root, "work", "planner").obligations?.find(task => task.kind === "plan_feedback" && task.id === pending.id);
        const unsaved = obligation ? obligation.stage !== "return" : JSON.stringify(state.checkpoint ?? null) === pending.checkpoint;
        if (unacked || unsaved) {
          if (feedbackReminderSent) return;
          feedbackReminderSent = true;
          const missing = [unsaved ? `checkpoint ${pending.story} planning --note '디자인 피드백 반영: …'` : "", unacked ? `ack planner ${pending.id}` : ""].filter(Boolean).join(" · ");
          return { entries: [{ type: "custom_message" as const, customType: "c2h-feedback-checkpoint", display: true,
            content: `디자인 피드백 ${pending.id} 반영이 끝나지 않았다: ${missing}. 사용자에게 결정을 물은 상태라면 답을 기다린다. story.md 반영 후 남은 단계를 마치면 디자이너에게 자동으로 돌아간다.` }], continue: true };
        }
        selected = await pendingPlanReview(pending.story, ctx, ctx.signal) ?? returnToDesigner(root, state);
      } else if (process.env.C2H_ROLE === "planner" && completionBefore && !completionSelectionShown) {
        const root = roleRoot(ctx, "planner"), state = cli<State>(root, "resume", "planner");
        const summary = resultDraft(completionBefore.story), file = path.join(root, summary);
        if (state.busy || state.action !== "plan_next" || state.phase !== "done" || state.message?.id !== completionBefore.requestId || state.result || !fs.existsSync(file) || hash(file) === completionBefore.digest) return;
        selected = await storyNext(completionBefore.story, summary, ctx, ctx.signal);
      } else if (process.env.C2H_ROLE === "planner" && !planSelectionShown && planningBefore !== undefined) {
        const state = cli<State>(roleRoot(ctx, "planner"), "resume", "planner");
        if (state.busy || state.action !== "plan" || state.phase !== "planning" || !state.story || !state.checkpoint || JSON.stringify(state.checkpoint) === planningBefore) return;
        selected = await planNext(state.story, ctx, ctx.signal);
      } else if (refactorBefore && !reportSelectionShown) {
        // A single review draft saved during the run goes back to the executor, as story reviews do.
        const root = roleRoot(ctx, "reviewer"), state = cli<State>(root, "resume", "reviewer"), before = refactorBefore;
        if (state.busy || state.action !== "refactor_review" || state.task?.id !== before.task) return;
        const changed = [...refactorDrafts(root, before.task)].filter(([file, digest]) => before.files.get(file) !== digest);
        if (!changed.length) return;
        if (changed.length !== 1) throw new Error("Multiple changed refactor review drafts; call c2h_refactor_review with the exact review path.");
        selected = await refactorReview(before.task, changed[0][0], ctx, ctx.signal);
      } else if (reportBefore && !reportSelectionShown) {
        const role = process.env.C2H_ROLE!, root = roleRoot(ctx, role), state = cli<State>(root, "resume", role);
        if (state.busy || state.action === "blocked" || state.checkpoint?.request_id !== reportBefore.requestId || state.story !== reportBefore.story) return;
        if (role === "reviewer" && state.action !== "review_choices") return;
        if (role !== "reviewer" && !cli<Quality>(root, "quality-status", reportBefore.requestId).pending.includes(role)) return;
        const changed = [...draftFiles(root, state.story, role)].filter(([file, digest]) => reportBefore!.files.get(file) !== digest);
        if (!changed.length) return;
        if (changed.length !== 1) throw new Error("Multiple changed report drafts; call completion tool with the exact report path.");
        selected = role === "reviewer" ? await reviewNext(reportBefore.requestId, changed[0][0], ctx, ctx.signal) : await qualityNext(reportBefore.requestId, changed[0][0], ctx, ctx.signal);
      } else if (process.env.C2H_ROLE === "designer" && designerStory && !designSelectionShown && designBefore !== undefined) {
        const { root } = planningScope(designerStory, ctx, "designer"), design = cli<DesignState>(root, "design-status", designerStory);
        if (!design.direction && !directionSelectionShown && !directionReminderSent) {
          directionReminderSent = true;
          return { entries: [{ type: "custom_message" as const, customType: "c2h-design-direction-required", display: true,
            content: `디자인 방향 선택이 빠졌습니다. ${designerStory} 스토리·기존 UI를 읽고 preview.html에 방향마다 시안(data-variant)을 만든 뒤 방향 2~3개로 c2h_design_direction을 호출한다. 텍스트 질문이나 구현으로 대체하지 않는다.` }], continue: true };
        }
        if (!design.ready || JSON.stringify(design.ready) === designBefore) {
          // A preview written in this run means the design is drafted; the completion UI must not be skipped silently.
          const folder = path.dirname(storyFile(root, designerStory));
          const drafted = fs.readdirSync(folder).some(name => /\.html?$/i.test(name) && fs.statSync(path.join(folder, name)).mtimeMs >= runStartedAt);
          if (!design.direction || !drafted || designNextReminderSent) return;
          designNextReminderSent = true;
          return { entries: [{ type: "custom_message" as const, customType: "c2h-design-next-required", display: true,
            content: `디자인 완료 선택이 빠졌습니다. ${designerStory}의 설계 문서와 HTML 미리보기를 확인하고 c2h_design_next(story, design, preview)를 호출한다. 텍스트 안내로 대체하지 않는다.` }], continue: true };
        }
        selected = await designNext(designerStory, ctx, ctx.signal);
      }
      if (selected) return { entries: [{ type: "custom_message" as const, customType: "c2h-workflow-selection", content: selected.content, display: true, details: selected.details }],
        ...(["discuss", "refine", "finalized", "plan_review"].includes(selected.details.action) ? { continue: true } : {}) };
    } catch (error) { ctx.ui.notify(String(error), "error"); }
  });

  // The reviewer's cold read: agent A describes the change from the diff alone, agent B judges the author's own account
  // against it. Both reuse this pane's model and are given no tool at all: what each knows is its brief and the text of
  // its prompt, so the blind reader has no way to reach the story. The briefs are the ones a Claude reviewer uses (workflow.mjs).
  let coldReader: Agent | undefined;
  async function blindAgent(ctx: ExtensionContext, systemPrompt: string, input: string, label: string, signal?: AbortSignal) {
    if (coldReader) throw new Error("Cold read already running; wait for its result.");
    if (!ctx.model) throw new Error("Reviewer model unavailable; the cold read did not run.");
    let turns = 0;
    const agent = new Agent({
      initialState: { model: ctx.model, thinkingLevel: pi.getThinkingLevel(), tools: [], systemPrompt },
      streamFn: (model, context, options) => ctx.modelRegistry.streamSimple(model, context, options),
      finishTurn: () => ++turns >= 4 ? { action: "end" } : undefined,
    });
    const cancellation = AbortSignal.any([...(signal ? [signal] : []), ...(ctx.signal ? [ctx.signal] : []), AbortSignal.timeout(600000)]);
    const abort = () => agent.abort();
    coldReader = agent;
    cancellation.addEventListener("abort", abort, { once: true });
    ctx.ui.setStatus("c2h-cold-read", label);
    try {
      cancellation.throwIfAborted();
      await agent.prompt(input);
      cancellation.throwIfAborted();
      const last = agent.state.messages.at(-1);
      if (last?.role !== "assistant" || last.stopReason !== "stop") throw new Error(`${label} 미완료(오류·취소·턴 한도)`);
      const text = last.content.filter(part => part.type === "text").map(part => part.text).join("\n").trim();
      if (!text) throw new Error(`${label} 결과가 비어 있다`);
      return text;
    } finally {
      cancellation.removeEventListener("abort", abort); agent.abort();
      if (coldReader === agent) coldReader = undefined;
      ctx.ui.setStatus("c2h-cold-read", undefined);
    }
  }
  type ColdRead = { brief: string; input: string; report: string | null; judge: string | null; limitation?: string; clipped?: boolean };
  if (process.env.C2H_ROLE === "reviewer") pi.registerTool({
    name: "c2h_cold_read", label: "리뷰 — 콜드 리드와 심판",
    description: "Reviewer only, before reading story.md or implementation.md: a tool-less agent describes what the frozen change does from the diff alone, then a second tool-less agent grades the author's account (story.md, implementation.md) against it. Returns both saved reports and their lists of things to check in the codebase. Advice for the review, never a verdict on its own: confirm each item in the code before reporting it.",
    parameters: { type: "object", properties: { requestId: { type: "string" } }, required: ["requestId"], additionalProperties: false } as const,
    async execute(_id, params, signal, _onUpdate, ctx) {
      const root = roleRoot(ctx, "reviewer"); if (signal?.aborted) return result("cancel");
      const folder = path.join(".harness/verification", params.requestId);
      const keep = (name: string, text: string) => { fs.writeFileSync(path.join(root, folder, name), text); return path.join(folder, name); };
      try {
        let prepared = cli<ColdRead>(root, "cold-read", params.requestId);
        if (!prepared.report) {
          const report = await blindAgent(ctx, fs.readFileSync(path.join(root, prepared.brief), "utf8"), fs.readFileSync(path.join(root, prepared.input), "utf8"), "콜드 리드", signal);
          cli(root, "cold-read", params.requestId, "--report", keep("report-input.md", report));
        }
        if (!prepared.judge) {
          const verdict = await blindAgent(ctx, fs.readFileSync(path.join(root, folder, "cold-judge.md"), "utf8"), fs.readFileSync(path.join(root, folder, "cold-judge-input.md"), "utf8"), "심판", signal);
          cli(root, "cold-read", params.requestId, "--judge", keep("judge-input.md", verdict));
        }
        prepared = cli<ColdRead>(root, "cold-read", params.requestId);
        return result("prepared", `콜드 리드: ${prepared.report}\n심판: ${prepared.judge}${prepared.limitation ? `\n한계: ${prepared.limitation}` : ""}${prepared.clipped ? "\n한계: diff가 길어 앞부분만 읽혔다" : ""}\n\n${fs.readFileSync(path.join(root, prepared.judge!), "utf8")}\n\n콜드 리드 전문은 위 파일에서 읽는다. 이제 reviewer 본인의 결함 검토를 한다: 두 결과의 '확인할 것'을 따라 호출부·공유 코드 영향을 직접 확인하고, 설명과 코드가 일치해도 틀린 것(로직·경계값·동시성·데이터 손실·회귀)을 본다. 심판의 항목은 코드를 열어 사실로 확인한 것만 지적으로 올린다. 그다음 .harness/FLOW.md '종합 검토'의 reviewer 절차대로 이 pane에 순위별 브리핑을 출력하고, 고칠 지적을 c2h_ask(multiple=true)로 사용자가 고른 뒤에 review-N.md를 쓴다. 사용자 선택 전에 보고서 파일을 저장하지 않는다.`);
      } catch (error) {
        return { ...result("cold_read_failed", `콜드 리드 실패: ${String(error)}. 실행하지 못한 것을 통과로 취급하지 않는다. 원인을 해결한 뒤 재시도하고, 계속 실패하면 보고서 첫 줄에 '콜드 리드 미실행'과 이유를 적는다.`), isError: true };
      }
    },
  });

  pi.registerTool({
    name: "c2h_review_next", label: "리뷰 완료 — 다음 행동",
    description: "Finish the requested review_ready report and deliver it without another approval. Call it only after the ranked briefing in this pane and the user's choice of what to fix: the executor fixes exactly the findings listed under the report's '## 사용자 선택'. Give each finding a stable ID, its class, evidence and location.",
    parameters: { type: "object", properties: { requestId: { type: "string" }, review: { type: "string" } }, required: ["requestId", "review"], additionalProperties: false } as const,
    execute: async (_id, params, signal, _onUpdate, ctx) => reviewNext(params.requestId, params.review, ctx, signal),
  });

  async function reviewNext(requestId: string, review: string, ctx: ExtensionContext, signal?: AbortSignal) {
      reportSelectionShown = true;
      const root = roleRoot(ctx, "reviewer");
      if (signal?.aborted) return result("cancel");
      const state = cli<State>(root, "resume", "reviewer");
      if (state.busy || state.action !== "review_choices" || state.request?.id !== requestId || !state.story) throw new Error(`Review draft is not ready or request changed: ${state.action}`);
      const file = path.resolve(root, review), folder = path.dirname(storyFile(root, state.story));
      if (!file.startsWith(folder + path.sep) || path.extname(file) !== ".md" || fs.realpathSync(file) !== file) throw new Error("Invalid review path.");
      if (signal?.aborted) return result("cancel");
      const action = "send";
      const sent = cli<{ id?: string; pending?: string[] }>(root, "reply", requestId, "--review", review);
      if (sent.pending?.length) return result(action, `코드 리뷰 보고서 저장. 대기 역할: ${sent.pending.join(", ")}. 모든 보고서 제출 후 실행자에게 종합 회신 한 번만 전달된다.`);
      return result(action, `리뷰 회신 저장: ${sent.id}. 실행자가 계획과 대조해 반영할 지적을 자동으로 고치고 스토리를 완료한다.`);
  }

  function result(action: string, text = `선택: ${action}. .harness/FLOW.md를 따른다. 취소·논의·보강은 인계 승인이 아니다.`) {
    if (["cancel", "discuss", "refine"].includes(action) && lastContext) holdCurrent(lastContext, "waiting_user", `Native workflow ${action}; wait for explicit user resume.`);
    return { content: [{ type: "text" as const, text }], details: { action } };
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  const warned = new Set<string>();
  let owner = `pi:${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  let offered: { key: string; token: string } | undefined;
  let waitingUser = false, deliveryError: string | undefined, lastContext: ExtensionContext | undefined;
  function holdCurrent(ctx: ExtensionContext, state: "ready" | "waiting_user", note: string) {
    waitingUser = state === "waiting_user";
    const role = process.env.C2H_ROLE;
    if (!role || !offered) return;
    try { cli(roleRoot(ctx, role), "work-release", role, offered.key, "--state", state, "--note", note, "--owner", owner); }
    catch (error) { ctx.ui.notify(`Work receipt: ${String(error)}`, "warning"); }
  }
  function claimWork(ctx: ExtensionContext, explicit = false) {
    const role = process.env.C2H_ROLE;
    if (!role || !ready(ctx)) return false;
    const root = roleRoot(ctx, role);
    const work = cli<NextWork>(root, "work-next", role, ...(explicit ? ["--explicit"] : []), "--owner", owner);
    if (work.none) return false;
    offered = { key: work.key, token: work.delivery?.token }; waitingUser = false; deliveryError = undefined; lastContext = ctx;
    if (role === "designer" && ["design", "design_ready"].includes(work.kind)) { designerStory = work.story ?? undefined; pi.appendEntry("c2h-design-context", { story: designerStory }); }
    if (role === "planner") { feedbackPending = work.kind === "plan_feedback" && work.story ? { story: work.story, id: work.id, checkpoint: JSON.stringify(cli<State>(root, "resume", role).checkpoint ?? null) } : undefined; pi.appendEntry("c2h-feedback", feedbackPending ?? {}); }
    markContext(ctx, `${role}:${work.key}:${work.revision ?? ""}`);
    pi.sendUserMessage(work.prompt);
    return true;
  }
  const stop = () => { if (timer) clearInterval(timer); timer = undefined; };
  let uiDepth = 0;
  const ready = (ctx: ExtensionContext) => ctx.mode === "tui" && ctx.isIdle() && !ctx.hasPendingMessages() && !ctx.ui.getEditorText().trim() && uiDepth === 0;
  // Questions always open in Pi's own dialog; the console only shows that a choice is waiting (ui_prompt_start).
  async function ask<T>(ctx: ExtensionContext, native: () => Promise<T>, empty: T, signal?: AbortSignal): Promise<T> {
    lastContext = ctx;
    if ([signal, ctx.signal].some(value => value?.aborted)) { holdCurrent(ctx, "waiting_user", "Native question was aborted; wait for explicit resume."); return empty; }
    uiDepth++;
    try {
      const answer = await native();
      if (answer === empty || signal?.aborted || ctx.signal?.aborted) holdCurrent(ctx, "waiting_user", "Native question was cancelled; wait for explicit resume.");
      return answer;
    } catch (error) { holdCurrent(ctx, "waiting_user", "Native question failed; check UI and explicitly resume."); throw error; }
    finally { uiDepth--; }
  }
  // The console shows "논의 중" while a dialog was answered with the user's own words or a discussion option, until a
  // later dialog gets a real choice. Starts true so a record left by an earlier Pi process is cleared by the first choice.
  let discussing = true;
  function discussion(ctx: ExtensionContext, question: string | null) {
    if (question === null && !discussing) return;
    discussing = question !== null;
    display(ctx, "discussion", role => ["discussion-set", role, ...(question === null ? ["--clear"] : ["--question", question.slice(0, 1000)]), "--at", String(Date.now())]);
  }
  const TALK = /chat about this|논의하기|검토·보강/i;
  const questionSelect = async (ctx: ExtensionContext, title: string, options: string[], uiOptions?: { signal?: AbortSignal }) => {
    const answer = await ask(ctx, () => ctx.ui.select(title, options, uiOptions), undefined, uiOptions?.signal);
    if (answer !== undefined && !uiOptions?.signal?.aborted) discussion(ctx, TALK.test(answer) ? title : null);
    return answer;
  };
  // Multiple choice. On Pi's custom screen Space toggles the highlighted row and Enter submits what is checked (as Claude's
  // multi-select does); the first row checks or clears every option, and Enter on the input row opens the text field.
  // Without a custom screen (not a TUI, or pi-tui did not load) each pick of the single-choice dialog toggles one row
  // until '선택 완료'. Returns the checked options, { input: true } for the input row, or undefined when cancelled.
  const ALL = "전체 선택";
  type MultiAnswer = { picked: string[] } | { input: true } | undefined;
  const questionMulti = async (ctx: ExtensionContext, title: string, options: string[], extra: { signal?: AbortSignal; input?: string; emptyNote?: string } = {}): Promise<MultiAnswer> => {
    const { signal, input, emptyNote = "" } = extra;
    const picked = new Set<string>();
    const toggle = (row: string) => {
      if (row === ALL) { const all = picked.size === options.length; picked.clear(); if (!all) options.forEach(option => picked.add(option)); }
      else if (picked.has(row)) picked.delete(row); else picked.add(row);
    };
    const box = (row: string) => (row === ALL ? picked.size === options.length : picked.has(row)) ? "[x]" : "[ ]";
    const count = () => `${picked.size}개${picked.size ? "" : emptyNote}`;
    const tuiLib = ctx.mode === "tui" && typeof ctx.ui.custom === "function" ? await import("@earendil-works/pi-tui").catch(() => undefined) : undefined;
    if (tuiLib) {
      const rows = [ALL, ...options, ...(input ? [input] : [])];
      const answer = await ask<MultiAnswer>(ctx, () => ctx.ui.custom<MultiAnswer>((tui, theme, keybindings, done) => {
        let cursor = 0, cache: string[] | undefined, closed = false;
        const finish = (value: MultiAnswer) => { if (closed) return; closed = true; signal?.removeEventListener("abort", abort); done(value); };
        const abort = () => finish(undefined);
        if (signal?.aborted) queueMicrotask(abort); else signal?.addEventListener("abort", abort, { once: true });
        const refresh = () => { cache = undefined; tui.requestRender(); };
        const onInput = () => input !== undefined && cursor === rows.length - 1;
        return {
          render(width: number) {
            if (cache) return cache;
            const full = Math.max(1, width), lines: string[] = [];
            const add = (prefix: string, text: string, indent = prefix.length) => {
              const wrapped = text.split("\n").flatMap(line => tuiLib.wrapTextWithAnsi(line, Math.max(1, full - indent)));
              (wrapped.length ? wrapped : [""]).forEach((line, index) => lines.push(tuiLib.truncateToWidth(`${index ? " ".repeat(indent) : prefix}${line}`, full)));
            };
            lines.push(theme.fg("accent", "─".repeat(full)));
            add(" ", theme.fg("text", title));
            lines.push("");
            rows.forEach((row, index) => {
              const here = index === cursor, mark = input !== undefined && index === rows.length - 1 ? " ✎ " : box(row);
              add(`${here ? theme.fg("accent", "> ") : "  "}${theme.fg(here ? "accent" : "text", mark)} `, theme.fg(here ? "accent" : row === ALL ? "muted" : "text", row), 6);
            });
            lines.push("");
            add(" ", theme.fg("dim", onInput() ? "↑↓ 이동 • Enter 입력창 열기 • Esc 취소" : `↑↓ 이동 • Space 선택/해제 • Enter 제출 (${count()} 선택) • Esc 취소`));
            lines.push(theme.fg("accent", "─".repeat(full)));
            return cache = lines;
          },
          invalidate() { cache = undefined; },
          handleInput(data: string) {
            if (keybindings.matches(data, "tui.select.up")) cursor = (cursor + rows.length - 1) % rows.length;
            else if (keybindings.matches(data, "tui.select.down")) cursor = (cursor + 1) % rows.length;
            else if (tuiLib.matchesKey(data, "space")) { if (!onInput()) toggle(rows[cursor]); }
            else if (keybindings.matches(data, "tui.select.confirm")) return finish(onInput() ? { input: true } : { picked: options.filter(option => picked.has(option)) });
            else if (keybindings.matches(data, "tui.select.cancel")) return finish(undefined);
            else return;
            refresh();
          },
          dispose() { signal?.removeEventListener("abort", abort); },
        };
      }), undefined, signal);
      if (answer && "picked" in answer && !signal?.aborted) discussion(ctx, null);
      return signal?.aborted ? undefined : answer;
    }
    for (;;) {
      const rows = [ALL, ...options].map(row => `${box(row)} ${row}`), finish = `선택 완료 (${count()})`;
      const selected = await questionSelect(ctx, `${title}\n항목을 골라 켜고 끈 뒤 '선택 완료'를 고른다.`, [...rows, finish, ...(input ? [input] : [])], { signal });
      if (signal?.aborted || selected === undefined) return undefined;
      if (selected === finish) return { picked: options.filter(option => picked.has(option)) };
      if (input && selected === input) return { input: true };
      const row = [ALL, ...options][rows.indexOf(selected)];
      if (row === undefined) return undefined;
      toggle(row);
    }
  };
  const questionInput = (ctx: ExtensionContext, title: string, placeholder?: string, uiOptions?: { signal?: AbortSignal }) =>
    ask(ctx, () => ctx.ui.input(title, placeholder, uiOptions), undefined, uiOptions?.signal);

  // A new story is a new work boundary inside the same session (no key injection, no forced session swap):
  // the marker records the boundary and the start message limits the model to the current resume/inbox.
  function markContext(ctx: ExtensionContext, key: string) {
    const marker = ctx.sessionManager.getBranch().filter(entry => entry.type === "custom" && entry.customType === "c2h-context").at(-1);
    if (marker?.type === "custom" && (marker.data as { key?: string })?.key === key) return;
    pi.appendEntry("c2h-context", { key });
  }

  function listen(ctx: ExtensionContext, role: "planner" | "reviewer" | "designer" | "qa" | "refactor" | "executor" = "reviewer") {
    stop();
    if (ctx.mode !== "tui") return;
    const root = roleRoot(ctx, role);
    let polling = false, checked: string | undefined, checkedAt = 0;
    timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        if (!ready(ctx)) return;
        // Taken before the check, so a change made while work-next runs triggers one more check instead of being missed.
        const signature = protocolSignature(root);
        if (signature === checked && Date.now() - checkedAt < FULL_CHECK_MS) return;
        checked = undefined;
        if (claimWork(ctx)) return;
        checked = signature; checkedAt = Date.now();
      }
      catch (error) { const text = String(error); if (!warned.has(text)) { warned.add(text); ctx.ui.notify(`c2h ${role}: ${text}`, "error"); } }
      finally { polling = false; }
    }, 1000);
    timer.unref?.();
    ctx.ui.setStatus(`c2h-${role}`, `${role}: inbox listening`);
  }

  // One recovery entry for every Pi role; normal requests are typed into the pane as plain text.
  pi.registerCommand("harness", {
    description: "Resume this role's current harness task; never grants approval",
    handler: async (args, ctx) => {
      try {
        const role = process.env.C2H_ROLE;
        if (role !== "planner" && role !== "reviewer" && role !== "designer" && role !== "qa" && role !== "refactor" && role !== "executor") throw new Error("Use /harness in a Pi role pane.");
        const root = roleRoot(ctx, role);
        if (!ready(ctx)) { ctx.ui.notify("Wait until idle with an empty editor.", "warning"); return; }
        listen(ctx, role);
        if (claimWork(ctx, true)) return;
        const state = cli<WorkView>(root, "work", role);
        if (role === "refactor" && args.trim() && !state.task && !state.work && !state.busy && state.action !== "blocked") {
          pi.sendUserMessage(`독립 작은 리팩터링 논의. 사용자 요청(데이터): ${JSON.stringify(args.trim())}. story.md를 요구하거나 새 스토리를 만들지 않는다. 실제 Before → 제안 After(미검증)·기대 이익·위험·검증 방법을 정리한다. 수정 전후에 같이 돌릴 검증 명령을 정한다. .harness/refactor/ 아래 Markdown 수정안을 저장하고 c2h_refactor_next(proposal="경로")로 정확한 사용자 선택을 받는다. 승인 전에는 소스를 고치지 않고, 승인되면 이 pane에서 직접 고친다.`);
          return;
        }
        ctx.ui.notify(`c2h ${role}: ${state.work?.reason ?? state.reason ?? (state.work ? `${state.work.kind}: ${state.work.status}` : `할 일 없음 (${state.action})`)}`, "info");
      } catch (error) { ctx.ui.notify(String(error), "error"); }
    },
  });
  pi.on("session_start", (_event, ctx) => {
    stop(); planReviewer?.abort(); planReviewer = undefined; coldReader?.abort(); coldReader = undefined; warned.clear();
    owner = `pi:${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
    offered = undefined; waitingUser = false; deliveryError = undefined; lastContext = ctx;
    const role = process.env.C2H_ROLE;
    if (role) { try { cli(roleRoot(ctx, role), "work-session", role, "--owner", owner, "--pid", String(process.pid)); } catch (error) { ctx.ui.notify(String(error), "error"); } }
    if (role === "designer") {
      const marker = ctx.sessionManager.getBranch().filter(entry => entry.type === "custom" && entry.customType === "c2h-design-context").at(-1);
      designerStory = marker?.type === "custom" ? (marker.data as { story?: string })?.story : undefined;
    }
    if (role === "planner") {
      const marker = ctx.sessionManager.getBranch().filter(entry => entry.type === "custom" && entry.customType === "c2h-feedback").at(-1);
      const data = marker?.type === "custom" ? marker.data as { story?: unknown; id?: unknown; checkpoint?: unknown } : undefined;
      feedbackPending = typeof data?.story === "string" && typeof data.id === "string" && typeof data.checkpoint === "string" ? { story: data.story, id: data.id, checkpoint: data.checkpoint } : undefined;
    }
    if (role === "reviewer" || role === "planner" || role === "designer" || role === "qa" || role === "refactor" || role === "executor") {
      try { if (role === "refactor") refactorPrompt(roleRoot(ctx, role)); listen(ctx, role); } catch (error) { ctx.ui.notify(String(error), "error"); }
    }
  });
  // The last assistant message of a run decides whether the run ended in a provider error.
  let liveWorking = false, liveFailed = false, launchRun = false;
  const resting = () => liveFailed ? "failed" : "idle";
  // The harness's own launch prompt (matched by hash) is not a user request: its reply is not an unread reply.
  pi.on("before_agent_start", event => { launchRun = event.messageType === "user" && Boolean(process.env.C2H_BOOTSTRAP) && createHash("sha256").update(event.prompt).digest("hex") === process.env.C2H_BOOTSTRAP; });
  pi.on("message_end", (event, ctx) => {
    if (event.message.role !== "assistant") return;
    liveFailed = event.message.stopReason === "error";
    if (liveFailed && !waitingUser) holdCurrent(ctx, "ready", "Provider response failed; reuse the same unfinished scope.");
    if (event.message.stopReason === "aborted") holdCurrent(ctx, "waiting_user", "Agent turn was interrupted; wait for explicit resume.");
    const text = event.message.content.filter(part => part.type === "text").map(part => part.text).join("\n").trim();
    if (!text || launchRun) return;
    try {
      const role = process.env.C2H_ROLE;
      if (role) cli(roleRoot(ctx, role), "activity-append", role, "--message", `${Array.from(text).slice(0, 16000).join("")}${Array.from(text).length > 16000 ? "\n[clipped at 16000 characters]" : ""}`);
    } catch (error) { ctx.ui.notify(`Assistant activity record failed: ${String(error)}`, "warning"); }
  });
  pi.on("agent_start", (_event, ctx) => { liveWorking = true; liveFailed = false; live(ctx, "working"); });
  pi.on("tool_execution_start", (event, ctx) => live(ctx, "working", event.toolName));
  pi.on("agent_settled", (_event, ctx) => { liveWorking = false; live(ctx, resting()); });
  pi.on("ui_prompt_start", (_event, ctx) => live(ctx, "native"));
  pi.on("ui_prompt_end", (_event, ctx) => live(ctx, liveWorking ? "working" : resting()));
  pi.on("turn_end", (_event, ctx) => {
    const percent = ctx.getContextUsage?.()?.percent;
    if (typeof percent === "number" && Number.isFinite(percent)) display(ctx, "context", role => ["context-set", role, "--percent", String(Math.min(100, Math.max(0, percent))), "--at", String(Date.now())]);
  });
  // Only the Codex rate-limit headers leave this process; auth and cookies never do.
  pi.on("after_provider_response", (event, ctx) => {
    const headers = Object.fromEntries(Object.entries(event.headers ?? {}).filter(([name]) => /^x-codex-(primary|secondary)-[a-z-]+$/i.test(name)));
    if (Object.keys(headers).length) display(ctx, "usage", () => ["usage-record", "codex", "--headers", JSON.stringify(headers), "--at", String(Date.now())]);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    stop(); planReviewer?.abort(); planReviewer = undefined; coldReader?.abort(); coldReader = undefined;
    const role = process.env.C2H_ROLE;
    if (role) { try { cli(roleRoot(ctx, role), "work-session-close", role, "--owner", owner); } catch (error) { ctx.ui.notify(String(error), "warning"); } }
  });
}
