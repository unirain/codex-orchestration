export const ROLES = [
  'main',
  'design',
  'worker',
  'evaluator',
  'researcher',
  'verifier-test',
  'verifier-check',
] as const

export type Role = (typeof ROLES)[number]

/** Host-resident zero-shell read-only roles (sandbox: 'read-only', all built-in tools off). */
export const HOST_ONLY_ROLES: readonly Role[] = [
  'main',
  'design',
  'evaluator',
  'researcher',
  'verifier-check',
] as const

/** Isolated container roles bound to a Ticket and permitted `externallySandboxed: true`. */
export const TICKET_BOUND_ROLES: readonly Role[] = ['worker', 'verifier-test'] as const

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value)
}

export function isHostOnlyRole(role: Role): boolean {
  return (HOST_ONLY_ROLES as readonly string[]).includes(role)
}

export function isTicketBoundRole(role: Role): boolean {
  return (TICKET_BOUND_ROLES as readonly string[]).includes(role)
}

export interface ToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const string = { type: 'string' }
const integer = { type: 'integer' }
const number = { type: 'number' }
const boolean = { type: 'boolean' }
const designStage = { enum: ['discovery', 'intent', 'spec', 'plan', 'awaiting_approval'] }
const sdlcSkill = {
  enum: [
    'intent-readiness',
    'spec-readiness',
    'plan-readiness',
    'readiness-eval',
    'independent-test',
    'implementation-check',
  ],
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } }
}

const initiativeListFilesTool = tool(
  'initiative_list_files',
  'List non-sensitive files in the bound repository (respects .gitignore; excludes node_modules and secrets). Optional glob filter; truncated=true means more files exist.',
  { subPath: string, limit: integer, glob: string },
  [],
)

const initiativeReadFileTool = tool(
  'initiative_read_file',
  'Read a UTF-8 text file by true line paging: offset is the 1-based start line, limit the max line count; output is capped at 64 KiB and reports startLine, endLine, totalLines, truncated and eof.',
  { path: string, offset: integer, limit: integer },
  ['path'],
)

const initiativeSearchTool = tool(
  'initiative_search',
  'Search non-sensitive, non-ignored repository files. Fixed-string by default (regex=true for a regular expression); optional glob filter and contextLines (0-5). truncated=true means results were cut by a host limit.',
  { query: string, subPath: string, limit: integer, glob: string, regex: boolean, contextLines: integer },
  ['query'],
)

const initiativeGitInfoTool = tool(
  'initiative_git_info',
  'Read-only git baseline of the bound repository: op=head (HEAD commit and branch), status (dirty summary), log (recent commits, maxCount <= 50, optional ref/path), show (one commit with file stats; optional path adds a 64 KiB capped patch).',
  { op: { enum: ['head', 'status', 'log', 'show'] }, ref: string, maxCount: integer, path: string },
  ['op'],
)

const initiativeReadSkillTool = tool(
  'initiative_read_skill',
  'Read a whitelisted upstream sdlc-tickets skill document (SKILL.md, references/*.md, or assets/templates/*.md) from the trusted locked skills source.',
  { skill: sdlcSkill, path: string },
  ['skill'],
)

const initiativeEvalStructureTool = tool(
  'initiative_eval_structure',
  'Run the host-managed deterministic upstream structural evaluator (evaluate_intent.py, evaluate_spec.py, or evaluate_plan.py) against the bound initiative directory.',
  { target: { enum: ['intent', 'spec', 'plan'] }, type: { enum: ['project', 'feature', 'improvement', 'bug'] } },
  ['target'],
)

const initiativeResearchTool = tool(
  'initiative_research',
  'Dispatch a short-lived read-only Repo Researcher to inspect cross-module repository code and return a bounded fact evidence pack (<=32 KiB) with file:line citations.',
  {
    question: string,
    paths: { type: 'array', items: string },
    forceHostReadonly: boolean,
  },
  ['question'],
)

const researcherExecReadonlyTool = tool(
  'researcher_exec_readonly',
  'Execute a bounded read-only inspection command inside the zero-network sanitized repository container (--read-only --network=none, max 30s, output capped at 64 KiB redacted). Available only in container mode.',
  {
    command: string,
    timeoutMs: integer,
  },
  ['command'],
)

const orchestratorRequestVerifyTool = tool(
  'orchestrator_request_verify',
  'Request asynchronous two-stage independent verification (Stage 1 isolated test container + Stage 2 cold read-only check) on the current clean HEAD commit. Fails closed with DIRTY_WORKTREE if uncommitted/untracked changes exist. Returns { runId, status } immediately; end this turn and wait for the host verification verdict.',
  {
    summary: string,
  },
  [],
)

const verifierBlockerSchema = {
  type: 'object',
  properties: {
    severity: { enum: ['BLOCKER', 'IMPORTANT', 'NIT'] },
    summary: string,
    file: string,
    evidence: string,
    recommendation: string,
  },
  required: ['severity', 'summary'],
  additionalProperties: false,
}

const verifierDriftSchema = {
  type: 'object',
  properties: {
    kind: { enum: ['protected_file', 'spec_drift', 'plan_drift', 'decision_drift', 'scope_creep'] },
    summary: string,
    file: string,
    pattern: string,
    evidence: string,
  },
  required: ['kind', 'summary'],
  additionalProperties: false,
}

const verifierSubmitTestTool = tool(
  'verifier_submit_test',
  'Submit the structured Stage 1 independent outer-loop test result, commands run, summary, blockers, missing test gaps, and added/modified test files.',
  {
    status: { enum: ['pass', 'fail'] },
    commandsRun: { type: 'array', items: string },
    summary: string,
    blockers: { type: 'array', items: verifierBlockerSchema },
    missingTestGaps: { type: 'array', items: string },
    addedTestFiles: { type: 'array', items: string },
  },
  ['status', 'commandsRun', 'summary', 'blockers', 'missingTestGaps', 'addedTestFiles'],
)

const verifierReadHandoffTool = tool(
  'verifier_read_handoff',
  'Read a file from the ticket frozen read-only /handoff/ snapshot (default manifest.json; capped at 64 KiB redacted).',
  {
    path: string,
  },
  [],
)

const verifierReadDiffTool = tool(
  'verifier_read_diff',
  'Read the read-only 3-dot merge-base diff (targetBaseRef...HEAD) of the ticket worktree, optionally scoped to a relative file path or stat summary (capped at 64 KiB redacted).',
  {
    path: string,
    statOnly: boolean,
  },
  [],
)

const verifierSubmitCheckTool = tool(
  'verifier_submit_check',
  'Submit the structured Stage 2 cold read-only implementation-check verdict, blockers, drift items, whatWasNotChecked, and optional full markdown audit report.',
  {
    verdict: { enum: ['pass', 'pass-with-followups', 'fail-rework', 'fail-drift'] },
    blockers: { type: 'array', items: verifierBlockerSchema },
    driftItems: { type: 'array', items: verifierDriftSchema },
    whatWasNotChecked: string,
    reportMarkdown: string,
  },
  ['verdict', 'blockers', 'driftItems', 'whatWasNotChecked'],
)

const initiativeSubmitEvalTool = tool(
  'initiative_submit_eval',
  'Submit the structured cold-context readiness evaluation verdict, score, dimension scores, findings, and human-decision classification for the target document.',
  {
    verdict: { enum: ['READY', 'NOT READY'] },
    score: integer,
    dimensionScores: { type: 'object', additionalProperties: number },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          severity: { enum: ['BLOCKER', 'IMPORTANT', 'NIT'] },
          dimension: string,
          summary: string,
          evidence: string,
          recommendation: string,
        },
        required: ['severity', 'summary'],
        additionalProperties: false,
      },
    },
    needsHumanDecision: boolean,
    blockerClass: { enum: ['none', 'doc_omission', 'human_decision', 'contradiction'] },
    whatWasNotChecked: string,
    reportMarkdown: string,
  },
  ['verdict', 'score', 'dimensionScores', 'findings', 'needsHumanDecision', 'blockerClass', 'whatWasNotChecked'],
)

const orchestratorExecutionReportTool = tool(
  'orchestrator_execution_report',
  'Submit a structured execution report for this deliverable ticket so downstream dependent deliverables receive accurate handoff context after merge.',
  {
    summary: string,
    filesChanged: { type: 'array', items: string },
    testsRun: { type: 'array', items: string },
    followups: { type: 'array', items: string },
    reportMarkdown: string,
  },
  ['summary', 'filesChanged', 'testsRun'],
)

export const roleTools: Record<Role, ToolSpec[]> = {
  main: [
    tool('orchestrator_read', 'Read current routing context from the host.', {}, []),
    tool('orchestrator_route', 'Route an explicit user request, reply directly, route to an exploration initiative, or ask for clarification. Explain the evidence.',
      { kind: { enum: ['accept', 'attach', 'stop', 'ignore', 'clarify', 'reply', 'initiative'] }, reason: string, scope: string, title: string,
        ticketId: string, triggerId: string, question: string, replyText: string,
        mode: { enum: ['create', 'continue'] }, initiativeId: string, slug: string }, ['kind', 'reason']),
  ],
  design: [
    initiativeListFilesTool,
    initiativeReadFileTool,
    initiativeSearchTool,
    initiativeGitInfoTool,
    tool('initiative_write_doc', 'Write a Markdown document inside the bound initiative docs/initiatives/{slug}/ directory; filename may be a safe relative sub-path such as plans/tasks/TASK-001.md. The optional stage transition is validated before anything is written.',
      { filename: string, content: string, stage: designStage }, ['filename', 'content']),
    tool('initiative_reply', 'Send a reply to the conversation stream and optionally update the non-execution stage.',
      { text: string, stage: designStage }, ['text']),
    initiativeReadSkillTool,
    initiativeEvalStructureTool,
    initiativeResearchTool,
  ],
  worker: [
    tool('orchestrator_report', 'Report progress, outcome or a concrete question within the assigned mandate.',
      { state: { enum: ['progress', 'waiting', 'ready', 'blocked', 'failed', 'dropped'] }, summary: string, pr: integer, question: string }, ['state', 'summary']),
    tool('orchestrator_ack', 'Acknowledge a request clearly about this ticket, optionally with an answer. Leave ordinary discussion unanswered.',
      { triggerId: string, answer: string }, ['triggerId']),
    tool('orchestrator_trigger_handback', 'Return the original request when it requires broader authority (including approval to edit after a read-only task), concerns another goal, or has unclear ownership.',
      { triggerId: string, reason: string }, ['triggerId', 'reason']),
    tool('orchestrator_deliver', 'Request a host-authorized remote delivery step for this ticket.',
      { operation: { enum: ['push', 'create', 'update'] }, commit: string, pr: integer, title: string, body: string, draft: {type:'boolean'} }, ['operation']),
    tool('orchestrator_test', 'Start a supervised background test in this ticket workspace.',
      { command: string }, ['command']),
    orchestratorExecutionReportTool,
    orchestratorRequestVerifyTool,
  ],
  evaluator: [
    initiativeListFilesTool,
    initiativeReadFileTool,
    initiativeSearchTool,
    initiativeGitInfoTool,
    initiativeReadSkillTool,
    initiativeSubmitEvalTool,
  ],
  researcher: [
    initiativeListFilesTool,
    initiativeReadFileTool,
    initiativeSearchTool,
    initiativeGitInfoTool,
    researcherExecReadonlyTool,
  ],
  'verifier-test': [
    verifierSubmitTestTool,
  ],
  'verifier-check': [
    initiativeListFilesTool,
    initiativeReadFileTool,
    initiativeSearchTool,
    initiativeGitInfoTool,
    initiativeReadSkillTool,
    verifierReadHandoffTool,
    verifierReadDiffTool,
    verifierSubmitCheckTool,
  ],
}
