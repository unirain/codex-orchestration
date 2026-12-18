export type Role = 'main' | 'design' | 'worker'
export interface ToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

const string = { type: 'string' }
const integer = { type: 'integer' }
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
    tool('initiative_list_files', 'List non-sensitive files in the bound repository.',
      { subPath: string, limit: integer }, []),
    tool('initiative_read_file', 'Read a bounded UTF-8 text file in the bound repository.',
      { path: string, offset: integer, limit: integer }, ['path']),
    tool('initiative_search', 'Search non-sensitive repository files for matching text.',
      { query: string, subPath: string, limit: integer }, ['query']),
    tool('initiative_write_doc', 'Write a Markdown document inside the bound initiative docs/initiatives/{slug}/ directory.',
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
