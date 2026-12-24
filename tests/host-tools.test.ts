import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RoleHandlers } from '../src/host/tools.ts'
import { roleTools } from '../src/codex/tools.ts'
import { assertInitiativeStageTransition, type InitiativeStage } from '../src/host/initiatives.ts'
import { domainFixture } from './support/domain.ts'
import { key } from '../src/core/ids.ts'
import type { ToolContext } from '../src/codex/session.ts'

const hooks = {
  valid: () => true, runTest: async()=>{throw new Error('unexpected test')},
  deliver: async()=>{throw new Error('unexpected remote write')},
  mayReportReady: async()=>false, pause:()=>{},
}
function caller(role:'main'|'worker',at:string,tool:string,callId=tool,ticketId?:string): ToolContext {
  return {role,threadId:'thread-'+role,turnId:'turn-'+at,assignmentId:at,tool,callId,ticketId}
}
function active() {
  const f = domainFixture()
  f.receive('origin','fix follow up')
  f.d.engine.evaluateDue()
  const id = f.accept('origin','follow up').ticketId!
  const assignmentId = f.d.store.tickets.get(id)!.assignments[0].id
  f.d.engine.assignmentStarted(id,assignmentId)
  return {...f,id,assignmentId}
}

test('Main binds commands to the actual batch and replays a successful receipt even after Eval finishes',async t=>{
  const f=domainFixture();t.after(f.close)
  f.receive('origin','fix follow up');f.d.engine.evaluateDue()
  const evalId=f.d.engine.candidate('origin')!.evalId
  const handlers=new RoleHandlers(f.d,hooks)
  const ctx=caller('main',evalId,'orchestrator_route')
  const args={kind:'accept',scope:'follow up',reason:'explicit user request'}
  await assert.rejects(handlers.call(ctx,{...args,triggerId:'foreign'}),/outside this Eval/)
  const result=await handlers.call(ctx,args) as {ticketId:string}
  const replay=await new RoleHandlers(f.d,{...hooks,valid:()=>false}).call(ctx,args)
  assert.deepEqual(replay,result)
  const reconnected = new RoleHandlers(f.d,{...hooks,valid:()=>false})
  assert.deepEqual(reconnected.replay(ctx,args),{value:result})
  assert.equal(reconnected.replay({...ctx,ticketId:'foreign'},args),undefined)
  assert.equal(reconnected.replay(ctx,{...args,scope:'changed'}),undefined)
  // A successful call made under the older receipt layout can still be proved
  // from its unique original host dispatch without reissuing the decision.
  f.d.db.exec('DELETE FROM tool_receipt_assignments; CREATE TABLE host_turns(owner,assignment,turn); CREATE TABLE host_sessions(owner,thread)')
  assert.equal(reconnected.replay(ctx,args),undefined)
  f.d.db.prepare("INSERT INTO host_turns VALUES('main',?,?)").run(ctx.assignmentId,ctx.turnId)
  f.d.db.prepare("INSERT INTO host_sessions VALUES('main',?)").run(ctx.threadId)
  assert.deepEqual(reconnected.replay(ctx,args),{value:result})
  assert.ok(result.ticketId)
  assert.equal(f.d.store.tickets.list().length,1)
  await assert.rejects(handlers.call(ctx,{...args,scope:'other'}),/Conflicting callback/)
  await assert.rejects(handlers.call({...ctx,callId:'new'},args),/stale/)
})
test('clarification sends one question and does not open another ticket',async t=>{
  const f=domainFixture();t.after(f.close)
  f.receive('vague','那个也改一下');f.d.engine.evaluateDue()
  const handlers=new RoleHandlers(f.d,hooks)
  const evalId=f.d.engine.candidate('vague')!.evalId
  const session=caller('main',evalId,'orchestrator_read')
  const context=await handlers.call(session,{}) as {triggers:{id:string}[]}
  assert.equal(context.triggers[0].id,'vague')
  const args={kind:'clarify',reason:'ambiguous',question:'你指哪一项？'}
  await handlers.call({...session,tool:'orchestrator_route',callId:'route'},args)
  await f.d.drain(f.ports.dispatch)
  assert.equal(f.ports.calls.filter(e=>e.kind==='send'&&e.message.text===args.question).length,1)
  assert.equal(f.d.store.tickets.list().length,0)
})
test('Worker binding rejects injected and stale targets and commits one report plus attention',async t=>{
  const f=active();t.after(f.close)
  let paused=''
  const h=new RoleHandlers(f.d,{...hooks,valid:()=>!paused,pause:id=>{paused=id}})
  const w=caller('worker',f.assignmentId,'orchestrator_report','report-1',f.id)
  const report={state:'blocked',summary:'Missing a dependency',question:'Which package source is authorized?'}
  await assert.rejects(h.call(w,{...report,ticketId:'sibling'}),/Unexpected tool arguments/)
  await assert.rejects(h.call({...w,assignmentId:'old'},report),/Inactive Ticket/)
  await assert.rejects(h.call({...w,tool:'orchestrator_route'},{}),/Unknown Worker tool/)
  const first=await h.call(w,report)
  assert.equal(paused,f.id)
  assert.deepEqual(await h.call(w,report),first)
  await assert.rejects(h.call({...w,callId:'late'},report),/paused/)
  assert.equal(f.d.store.tickets.get(f.id)?.attention?.question,report.question)
  assert.equal(f.d.db.prepare("SELECT count(*) AS n FROM domain_history WHERE entity='report'").get()!.n,1)
})
test('ready requires current evidence and rechecks eligibility after asynchronous verification',async t=>{
  const f=active();t.after(f.close)
  const promise=Promise.withResolvers<boolean>()
  let valid=true
  const h=new RoleHandlers(f.d,{...hooks,valid:()=>valid,mayReportReady:()=>promise.promise})
  const w=caller('worker',f.assignmentId,'orchestrator_report','ready',f.id)
  const args={state:'ready',summary:'Reviewed; all checks passed',pr:12}
  await assert.rejects(h.call(w,{state:'ready',summary:'done'}),/valid PR/)
  const inFlight=h.call(w,args)
  valid=false;promise.resolve(true)
  await assert.rejects(inFlight,/paused/)
  assert.equal(f.d.store.tickets.get(f.id)?.ended,undefined)
})
test('duplicate test/delivery callbacks share a single invocation; restart retries with original operation key',async t=>{
  const f=active();t.after(f.close)
  const handles:string[]=[]
  const captured=Promise.withResolvers<object>()
  const h=new RoleHandlers(f.d,{...hooks,runTest:async id=>{handles.push(id);return captured.promise}})
  const w=caller('worker',f.assignmentId,'orchestrator_test','bg1',f.id)
  const first=h.call(w,{command:'npm test'}),second=h.call(w,{command:'npm test'})
  captured.resolve({runId:'run1'})
  assert.deepEqual(await Promise.all([first,second]),[{runId:'run1'},{runId:'run1'}])
  assert.equal(handles.length,1)
  const d=caller('worker',f.assignmentId,'orchestrator_deliver','push1',f.id)
  const op={operation:'push'}
  const failed=new RoleHandlers(f.d,{...hooks,deliver:async id=>{handles.push(id);throw new Error('lost receipt')}})
  await assert.rejects(failed.call(d,op),/lost receipt/)
  const resumed=new RoleHandlers(f.d,{...hooks,deliver:async id=>{assert.equal(id,handles.at(-1));return {commit:'reconciled'}}})
  assert.deepEqual(await resumed.call(d,op),{commit:'reconciled'})
  assert.deepEqual(await new RoleHandlers(f.d,hooks).call(d,op),{commit:'reconciled'})
})
test('Worker can accept or hand back reached human input, but cannot claim it after hand-back',async t=>{
  const f=active();t.after(f.close)
  const h=new RoleHandlers(f.d,hooks)
  const w=caller('worker',f.assignmentId,'orchestrator_ack','ack-1',f.id)
  await assert.rejects(h.call(w,{triggerId:'foreign'}),/outside Ticket/)
  f.receive('follow','follow up detail')
  await h.call(w,{triggerId:'follow',answer:'Understood.'})
  assert.deepEqual(f.d.store.triggers.disposition('follow')?.acked,[f.id])
  f.receive('mail','fix mail')
  const result=await h.call({...w,tool:'orchestrator_trigger_handback',callId:'back'},{triggerId:'mail',reason:'mail is outside scope'})
  assert.deepEqual(result,{requeued:true})
  await assert.rejects(h.call({...w,callId:'late'},{triggerId:'mail'}),/outside Ticket/)
})

test('Main can resolve a handed-back authorization from prior user text and replies visible at intake', async t=>{
  const f=active(); t.after(f.close)
  const {db,engine,store}=f.d
  db.exec('CREATE TABLE host_messages(id TEXT PRIMARY KEY,text TEXT NOT NULL,ticket TEXT,kind TEXT NOT NULL)')
  const save=db.prepare("INSERT INTO host_messages VALUES(?,?,?,'acknowledgement')")
  f.receive('rule','follow up 要区分理由，比如 3 天没回')
  engine.reply({purpose:'acknowledgement',ticketId:f.id,triggerId:'rule',text:'使用已有字段，还是新增时间戳？'})
  await f.d.drain(e=>{ if(e.kind==='send')save.run(e.id,e.message.text,e.message.ticketId??null) })
  f.receive('agreement','同意')
  engine.reply({purpose:'acknowledgement',ticketId:f.id,triggerId:'agreement',text:'仍未选字段；当前工单是只读。'})
  await f.d.drain(e=>{ if(e.kind==='send')save.run(e.id,e.message.text,e.message.ticketId??null) })
  const cursor=Number(db.prepare('select max(rowid) n from host_messages').get()!.n)
  f.receive('late-reply','还有另一个可选实现。')
  const earlier=store.triggers.get('rule')!
  engine.receive({...earlier,id:'other',text:'different channel',channel:{...earlier.channel!,thread:'other'}})
  engine.receive({...earlier,id:'approval',text:'授权',meta:{replyCursor:cursor}})
  save.run(key('ack','late-reply'),'This answer arrived too late',f.id)
  engine.handback(f.id,'approval','Implementing the rule is outside this read-only assignment.')
  engine.evaluateDue()
  f.receive('later','消息之后才有的选择')
  const evalId=engine.candidate('approval')!.evalId
  const h=new RoleHandlers(f.d,hooks)
  const context=await h.call(caller('main',evalId,'orchestrator_read'),{}) as {precedingConversation:{triggerId:string,userText:string,replies:{text:string}[]}[]}
  const conversation=context.precedingConversation
  assert.deepEqual(conversation.map(x=>x.triggerId),['origin','rule','agreement','late-reply'])
  assert.equal(conversation[2].userText,'同意')
  assert.equal(conversation[2].replies[0].text,'仍未选字段；当前工单是只读。')
  assert.deepEqual(conversation[3].replies,[])
  assert.equal(conversation[1].userText,'follow up 要区分理由，比如 3 天没回')
  assert.equal(conversation[1].replies[0].text,'使用已有字段，还是新增时间戳？')
  assert.equal(store.tickets.list().length,1)
})

// ---------------------------------------------------------------------------
// TASK-001: Design tools (FR-002 / FR-003 / FR-004 / FR-005, IR-001)
// ---------------------------------------------------------------------------

function designRepo() {
  const root = mkdtempSync(join(tmpdir(), 'orch-design-tools-'))
  const repoDir = join(root, 'repo')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(join(repoDir, 'docs', 'initiatives', 'alpha'), { recursive: true })
  const run = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repoDir, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    })
    if (r.status !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  const big = Array.from({ length: 3109 }, (_, i) => `// runtime line ${i + 1} ${'-'.repeat(30)}`)
  writeFileSync(join(repoDir, 'src', 'runtime.ts'), big.join('\n') + '\n')
  writeFileSync(join(repoDir, 'docs', 'initiatives', 'alpha', 'spec.md'), '# Approved Spec\n')
  run('init', '-q', '-b', 'main')
  run('add', '.')
  run('commit', '-q', '-m', 'baseline')
  return { root, repoDir, big, head: run('rev-parse', 'HEAD'), cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

function designHarness(stage: InitiativeStage) {
  const f = domainFixture()
  const repo = designRepo()
  const state = { stage }
  const stageUpdates: InitiativeStage[] = []
  const h = new RoleHandlers(f.d, {
    ...hooks,
    designContext: (initiativeId: string) =>
      initiativeId === 'init-1'
        ? { initiativeId, slug: 'alpha', stage: state.stage, repoDir: repo.repoDir, secrets: [] }
        : undefined,
    updateDesignStage: (_id: string, next: InitiativeStage) => {
      assertInitiativeStageTransition(state.stage, next)
      stageUpdates.push(next)
      state.stage = next
      return next
    },
  })
  let seq = 0
  const call = (tool: string, args: Record<string, unknown>) => {
    const ctx: ToolContext = { role: 'design', initiativeId: 'init-1', threadId: 'd-thread', turnId: 'd-turn', assignmentId: 'turn-1', tool, callId: `call-${++seq}` }
    return { ctx, result: h.call(ctx, args) }
  }
  const receipts = () => Number(f.d.db.prepare('SELECT count(*) AS n FROM tool_receipts').get()!.n)
  return { f, repo, state, stageUpdates, h, call, receipts, close: () => { f.close(); repo.cleanup() } }
}

test('design role exposes 9 MVP-2 tools including read-only initiative_git_info, sdlc skill/structure tools, and initiative_research', () => {
  assert.deepEqual(roleTools.design.map((t) => t.name), [
    'initiative_list_files',
    'initiative_read_file',
    'initiative_search',
    'initiative_git_info',
    'initiative_write_doc',
    'initiative_reply',
    'initiative_read_skill',
    'initiative_eval_structure',
    'initiative_research',
  ])
  assert.equal(roleTools.design.some((t) => t.name === 'initiative_research'), true)
  const gitTool = roleTools.design.find((t) => t.name === 'initiative_git_info')!
  assert.deepEqual((gitTool.inputSchema.properties as Record<string, { enum?: string[] }>).op.enum, ['head', 'status', 'log', 'show'])
  assert.equal('slug' in (roleTools.design.find((t) => t.name === 'initiative_write_doc')!.inputSchema.properties as object), false)
})

test('initiative_write_doc rejects executing -> spec before any disk write and records no receipt', async t => {
  const x = designHarness('executing'); t.after(x.close)
  const specPath = join(x.repo.repoDir, 'docs', 'initiatives', 'alpha', 'spec.md')
  const before = createHash('sha256').update(readFileSync(specPath)).digest('hex')
  const dirBefore = readdirSync(join(x.repo.repoDir, 'docs', 'initiatives', 'alpha'))

  const { result } = x.call('initiative_write_doc', { filename: 'spec.md', content: '# Rewritten\n', stage: 'spec' })
  await assert.rejects(result, /Illegal initiative stage transition: executing -> spec/)
  // Stage-less write-back is also refused while executing (no draft revision in MVP-0).
  await assert.rejects(x.call('initiative_write_doc', { filename: 'spec.md', content: '# Rewritten\n' }).result, /frozen while stage is executing/)
  await assert.rejects(x.call('initiative_write_doc', { filename: 'plans/tasks/TASK-009.md', content: '# new\n', stage: 'plan' }).result, /executing -> plan/)

  assert.equal(createHash('sha256').update(readFileSync(specPath)).digest('hex'), before)
  assert.deepEqual(readdirSync(join(x.repo.repoDir, 'docs', 'initiatives', 'alpha')), dirBefore)
  assert.equal(x.receipts(), 0)
  assert.deepEqual(x.stageUpdates, [])
  assert.equal(x.state.stage, 'executing')
})

test('initiative_write_doc writes nested plan docs with a legal transition and replays from its receipt', async t => {
  const x = designHarness('spec'); t.after(x.close)
  const args = { filename: 'plans/tasks/TASK-001.md', content: '# TASK-001\n', stage: 'plan' }
  const first = x.call('initiative_write_doc', args)
  const res = await first.result as { ok: boolean; path: string; stage: string; sha256: string }
  assert.equal(res.ok, true)
  assert.equal(res.path, 'docs/initiatives/alpha/plans/tasks/TASK-001.md')
  assert.equal(res.stage, 'plan')
  assert.deepEqual(x.stageUpdates, ['plan'])
  assert.equal(x.receipts(), 1)
  assert.equal(readFileSync(join(x.repo.repoDir, res.path), 'utf8'), '# TASK-001\n')
  assert.deepEqual(await x.h.call(first.ctx, args), res)
  assert.deepEqual(x.stageUpdates, ['plan'])

  const blocked = await x.call('initiative_write_doc', { filename: 'plans/../../beta/x.md', content: 'x' }).result as { ok: boolean; code: string }
  assert.deepEqual([blocked.ok, blocked.code], [false, 'PATH_TRAVERSAL'])
})

test('initiative_read_file pages true lines; initiative_search/list honour new params; initiative_git_info is wired', async t => {
  const x = designHarness('discovery'); t.after(x.close)
  const page = await x.call('initiative_read_file', { path: 'src/runtime.ts', offset: 2600, limit: 3 }).result as Record<string, unknown>
  assert.deepEqual(
    [page.ok, page.startLine, page.endLine, page.totalLines, page.truncated, page.eof],
    [true, 2600, 2602, 3109, false, false],
  )
  assert.equal(page.content, x.repo.big.slice(2599, 2602).join('\n'))

  const listed = await x.call('initiative_list_files', { glob: '*.ts' }).result as { files: string[]; source: string }
  assert.deepEqual(listed.files, ['src/runtime.ts'])
  assert.equal(listed.source, 'git')

  const found = await x.call('initiative_search', { query: 'runtime line 310[0-9] ', regex: true, glob: 'src/*.ts', contextLines: 1, limit: 2 }).result as { matches: Array<{ line: number; before: string[] }>; truncated: boolean }
  assert.deepEqual(found.matches.map((m) => m.line), [3100, 3101])
  assert.equal(found.truncated, true)
  assert.equal(found.matches[0].before.length, 1)
  await assert.rejects(x.call('initiative_search', { query: 'x', contextLines: 9 }).result, /Invalid contextLines/)

  const head = await x.call('initiative_git_info', { op: 'head' }).result as { ok: boolean; head: string; branch: string }
  assert.deepEqual([head.ok, head.head, head.branch], [true, x.repo.head, 'main'])
  const log = await x.call('initiative_git_info', { op: 'log', maxCount: 5 }).result as { commits: unknown[] }
  assert.equal(log.commits.length, 1)
  const injected = await x.call('initiative_git_info', { op: 'show', ref: '--output=/tmp/pwned' }).result as { ok: boolean; code: string }
  assert.deepEqual([injected.ok, injected.code], [false, 'INVALID_ARGUMENT'])
  const tooMany = await x.call('initiative_git_info', { op: 'log', maxCount: 51 }).result as { ok: boolean; code: string }
  assert.deepEqual([tooMany.ok, tooMany.code], [false, 'INVALID_ARGUMENT'])
  const sensitive = await x.call('initiative_git_info', { op: 'show', path: '.env' }).result as { ok: boolean; code: string }
  assert.deepEqual([sensitive.ok, sensitive.code], [false, 'SENSITIVE_PATH'])
  await assert.rejects(x.call('initiative_git_info', { op: 'push' }).result, /Invalid git op/)
  await assert.rejects(x.call('initiative_git_info', { op: 'head', extra: 1 }).result, /Unexpected tool arguments/)
})
