export type Role = 'main' | 'design' | 'worker'
export interface ToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const string = { type: 'string' }
const integer = { type: 'integer' }
const boolean = { type: 'boolean' }
const designStage = { enum: ['discovery', 'intent', 'spec', 'plan', 'awaiting_approval'] }
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolSpec {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } }
}

export const roleTools: Record<Role, ToolSpec[]> = {
  main: [
    tool('orchestrator_read', 'Read current routing context from the host.', {}, []),
    tool('orchestrator_route', 'Route an explicit user request, reply directly, route to an exploration initiative, or ask for clarification. Explain the evidence.',
      { kind: { enum: ['accept', 'attach', 'stop', 'ignore', 'clarify', 'reply', 'initiative'] }, reason: string, scope: string, title: string,
        ticketId: string, triggerId: string, question: string, replyText: string,
        mode: { enum: ['create', 'continue'] }, initiativeId: string, slug: string }, ['kind', 'reason']),
  ],
  design: [
    tool('initiative_list_files', 'List non-sensitive files in the bound repository (respects .gitignore; excludes node_modules and secrets). Optional glob filter; truncated=true means more files exist.',
      { subPath: string, limit: integer, glob: string }, []),
    tool('initiative_read_file', 'Read a UTF-8 text file by true line paging: offset is the 1-based start line, limit the max line count; output is capped at 64 KiB and reports startLine, endLine, totalLines, truncated and eof.',
      { path: string, offset: integer, limit: integer }, ['path']),
    tool('initiative_search', 'Search non-sensitive, non-ignored repository files. Fixed-string by default (regex=true for a regular expression); optional glob filter and contextLines (0-5). truncated=true means results were cut by a host limit.',
      { query: string, subPath: string, limit: integer, glob: string, regex: boolean, contextLines: integer }, ['query']),
    tool('initiative_git_info', 'Read-only git baseline of the bound repository: op=head (HEAD commit and branch), status (dirty summary), log (recent commits, maxCount <= 50, optional ref/path), show (one commit with file stats; optional path adds a 64 KiB capped patch).',
      { op: { enum: ['head', 'status', 'log', 'show'] }, ref: string, maxCount: integer, path: string }, ['op']),
    tool('initiative_write_doc', 'Write a Markdown document inside the bound initiative docs/initiatives/{slug}/ directory; filename may be a safe relative sub-path such as plans/tasks/TASK-001.md. The optional stage transition is validated before anything is written.',
      { filename: string, content: string, stage: designStage }, ['filename', 'content']),
    tool('initiative_reply', 'Send a reply to the conversation stream and optionally update the non-execution stage.',
      { text: string, stage: designStage }, ['text']),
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
  ],
}
