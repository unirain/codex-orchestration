import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { key } from '../src/core/ids.ts'
import { prepareTicket } from '../src/executor/index.ts'
import { computeDocSha256, computePlanBundleSha256, writeDoc } from '../src/host/initiative-fs.ts'
import { InitiativeStore, PLAN_BUNDLE_DOC_PATH } from '../src/host/initiatives.ts'
import { recoverOwner } from '../src/host/recovery.ts'
import { Host } from '../src/host/runtime.ts'
import { domainFixture } from './support/domain.ts'

function fixture(started = true) {
  const h = domainFixture()
  const {d,receive,accept}=h
  const db=d.db
  db.exec(`
    CREATE TABLE host_recovery(owner TEXT PRIMARY KEY);
    CREATE TABLE host_sessions(owner TEXT PRIMARY KEY,thread TEXT UNIQUE,model TEXT,source TEXT);
    CREATE TABLE host_turns(id TEXT PRIMARY KEY,owner TEXT,assignment TEXT,ids TEXT,text TEXT,turn TEXT,state TEXT,attempt INTEGER DEFAULT 0,due INTEGER DEFAULT 0);
  `)
  receive('one','first task');d.engine.evaluateDue()
  const owner=accept('one','task').ticketId!
  const assignment=d.store.tickets.get(owner)!.assignments[0].id
  if (started) d.engine.assignmentStarted(owner,assignment)
  db.prepare("INSERT INTO host_sessions VALUES(?,'thread-w',NULL,'runtime')").run(owner)
  const mark=(who=owner)=>db.prepare('INSERT OR IGNORE INTO host_recovery VALUES(?)').run(who)
  mark()
  function prepared(id:string,ids:string[],state='prepared',turn:string|null=null) {
    db.prepare('INSERT INTO host_turns(id,owner,assignment,ids,text,turn,state) VALUES(?,?,?,?,?,?,?)')
      .run(id,owner,assignment,JSON.stringify(ids),'payload',turn,state)
  }
  return {...h,owner,assignment,mark,prepared}
}
const remote = (id:string, dispatch:string, status='completed', attempt=0) =>
  ({id,status,itemsView:'full',items:[{type:'userMessage',clientId:key('turn-input',dispatch,String(attempt))}]})
const forbidInterrupt=async()=>{throw Error('unexpected interruption')}

test('AC-035 lost turn/start receipt: identify by persisted client ID, interrupt exact turn, restore only accepted inputs and restart once', async t=>{
  const h=fixture();t.after(h.close)
  const {d,owner,assignment,receive}=h
  receive('seen','specific followup')
  const acceptedId=d.store.tickets.get(owner)!.undelivered[0]
  h.prepared('dispatch-1',[acceptedId])
  receive('not-seen','another followup')
  const unread=d.store.tickets.get(owner)!.undelivered[1]
  let status='inProgress', reads=0, interrupts=0
  const read=async(thread:string)=>{
    assert.equal(thread,'thread-w');reads++
    return {turns:[remote('target','dispatch-1',status)]}
  }
  const interrupt=async(id:string,aid:string)=>{
    assert.equal(id,'target');assert.equal(aid,assignment);interrupts++;status='interrupted'
  }
  await Promise.all([recoverOwner(d,owner,read,interrupt,false),recoverOwner(d,owner,read,interrupt,false)])
  await recoverOwner(d,owner,read,interrupt,false)
  assert.equal(reads,2);assert.equal(interrupts,1)
  const ticket=d.store.tickets.get(owner)!
  assert.deepEqual(ticket.assignments.map(a=>a.state),['ended','pending'])
  assert.equal(ticket.assignments[0].endedReason,'hostRestarted')
  assert.ok(ticket.undelivered.includes(unread))
  assert.ok(!ticket.undelivered.includes(acceptedId))
  const accepted=ticket.inputs.find(i=>i.id===acceptedId)!
  assert.ok(accepted.kind==='trigger' && accepted.readAt && accepted.deliveredTo===assignment)
  assert.deepEqual({...d.db.prepare('SELECT turn,observation FROM host_recovery_receipt').get()},{turn:'target',observation:'interrupted'})
  assert.equal(d.db.prepare('SELECT count(*) AS n FROM host_recovery').get()!.n,0)
})

test('missing, partial, ambiguous or unknown history blocks new work with marker retained',async t=>{
  for (const history of [
    {turns:[{id:'old',status:'completed',items:[{type:'userMessage'}]}]},
    {turns:[{...remote('old','other'),itemsView:'summary'}]},
    {turns:[remote('unexpected','dispatch','future-terminal')]},
    {turns:[remote('x','dispatch'),remote('y','dispatch')]},
    {turns:[remote('elsewhere','another','inProgress')]},
    {turns:[remote('x','dispatch')],id:'other-thread'},
    {},
  ]) {
    const h=fixture();t.after(h.close)
    h.prepared('dispatch',[])
    await assert.rejects(recoverOwner(h.d,h.owner,async()=>history,forbidInterrupt,false),/Recovery blocked/)
    assert.equal(h.d.store.tickets.get(h.owner)!.assignments.length,1)
    assert.equal(h.d.db.prepare('SELECT state FROM host_turns').get()!.state,'prepared')
    assert.equal(h.d.db.prepare('SELECT owner FROM host_recovery').get()!.owner,h.owner)
  }
})

test('acknowledging an interruption alone or losing the target on reread cannot prove it stopped',async t=>{
  for (const after of [[remote('x','dispatch','inProgress')],[]]) {
    const h=fixture();t.after(h.close)
    h.prepared('dispatch',[],'active','x')
    let called=false
    await assert.rejects(recoverOwner(h.d,h.owner,async()=>({turns:called?after:[remote('x','dispatch','inProgress')]}),async()=>{called=true},false))
    assert.ok(called)
    assert.equal(h.d.store.tickets.get(h.owner)!.assignments.length,1)
  }
})

test('verified-unsent launch keeps the pending Assignment and its stable attempt; positive receipt promotes an interrupted start',async t=>{
  for (const received of [false,true]) {
    const h=fixture(false);t.after(h.close)
    h.prepared('launch',[])
    await recoverOwner(h.d,h.owner,async()=>({turns:received?[remote('turn','launch')]:[remote('older','another')]}),forbidInterrupt,false)
    const ticket=h.d.store.tickets.get(h.owner)!
    assert.equal(ticket.assignments.length,received?2:1)
    assert.equal(ticket.assignments.at(-1)!.state,'pending')
    assert.equal(h.d.db.prepare('SELECT state FROM host_turns').get()!.state,received?'completed':'retry')
  }
})

test('AC-035 preserves operator pause, waiting for human, review, blocked and failed without newer inputs',async t=>{
  for (const state of ['paused','waiting','ready','blocked','failed'] as const) {
    const h=fixture();t.after(h.close)
    const {d,owner,assignment}=h
    if (state==='ready') d.engine.bindThread(owner,{source:'github',id:'example/pull/1'},true)
    if (state!=='paused') d.engine.report(owner,{state,summary:'waiting'})
    await recoverOwner(d,owner,async()=>({turns:[]}),forbidInterrupt,state==='paused')
    assert.deepEqual(d.store.tickets.get(owner)!.assignments.map(a=>a.id),[assignment])
    assert.equal(d.store.tickets.get(owner)!.assignments[0].report?.state,state==='paused'?undefined:state)
  }
})

test('waiting work with new undelivered human input stays eligible on its original assignment',async t=>{
  const h=fixture();t.after(h.close)
  const {d,owner,assignment}=h
  d.engine.report(owner,{state:'blocked',summary:'need project details',question:'Which project?'})
  h.receive('answer','Use test project')
  const fresh=d.store.tickets.get(owner)!.undelivered
  await recoverOwner(d,owner,async()=>({turns:[]}),forbidInterrupt,false)
  assert.equal(d.store.tickets.get(owner)!.assignments.at(-1)!.id,assignment)
  assert.deepEqual(d.store.tickets.get(owner)!.undelivered,fresh)
  assert.equal(d.db.prepare("SELECT count(*) AS n FROM domain_effect WHERE state='pending' AND json_extract(payload,'$.kind')='deliver'").get()!.n,1)
})

test('pending Main Eval gets exactly one new assess attempt after verified stop; settled Eval gets none',async t=>{
  for(const settled of [false,true]) {
    const h=fixture();t.after(h.close)
    const {d}=h
    h.receive('unowned','second request');d.engine.handback(h.owner,'unowned','out of scope');d.engine.evaluateDue()
    const evalId=d.engine.candidate('unowned')!.evalId
    const dispatch=key('assess',evalId)
    h.mark('main')
    d.db.prepare("INSERT INTO host_sessions VALUES ('main','thread-main',NULL,'runtime')").run()
    d.db.prepare("INSERT INTO host_turns(id,owner,assignment,ids,text,state) VALUES(?,'main',?,'[]','assess','prepared')").run(dispatch,evalId)
    if(settled)d.engine.decide('unowned',{kind:'ignore',reason:'handled',evalId})
    const read=async()=>({turns:[remote('m',dispatch)]})
    await recoverOwner(d,'main',read,forbidInterrupt,false)
    await recoverOwner(d,'main',read,forbidInterrupt,false)
    const r=d.db.prepare('SELECT state,attempt,assignment FROM host_turns WHERE id=?').get(dispatch)!
    assert.equal(r.state,settled?'completed':'retry');assert.equal(r.attempt,settled?0:1)
    assert.equal(r.assignment,evalId)
  }
})

test('recovery ignores retired terminal turns from previous Main threads while still blocking orphaned in-flight turns', async t => {
  const h = fixture(); t.after(h.close)
  const { d } = h
  d.db.exec('ALTER TABLE host_turns ADD COLUMN thread TEXT')
  d.db.prepare("INSERT INTO host_sessions VALUES ('main','thread-main-v2',NULL,'runtime')").run()
  // Retired terminal turn from previous thread-main-v1 (not present in thread-main-v2 history)
  d.db.prepare("INSERT INTO host_turns(id,owner,assignment,ids,text,turn,state,thread) VALUES('old-assess','main','eval-old','[]','assess','turn-old','completed','thread-main-v1')").run()
  // Current completed turn on thread-main-v2
  d.db.prepare("INSERT INTO host_turns(id,owner,assignment,ids,text,turn,state,thread) VALUES('cur-assess','main','eval-cur','[]','assess','turn-cur','completed','thread-main-v2')").run()
  h.mark('main')

  await recoverOwner(d, 'main', async (threadId) => {
    assert.equal(threadId, 'thread-main-v2')
    return { turns: [remote('turn-cur', 'cur-assess')] }
  }, forbidInterrupt, false)
  assert.equal(d.db.prepare("SELECT count(*) AS n FROM host_recovery WHERE owner='main'").get()!.n, 0)

  // An orphaned in-flight turn belonging to a retired thread must still block recovery
  d.db.prepare("INSERT INTO host_turns(id,owner,assignment,ids,text,turn,state,thread) VALUES('orphan-assess','main','eval-orphan','[]','assess','turn-orphan','active','thread-main-v1')").run()
  h.mark('main')
  await assert.rejects(
    recoverOwner(d, 'main', async () => ({ turns: [remote('turn-cur', 'cur-assess')] }), forbidInterrupt, false),
    /Recovery blocked: in-flight turn belongs to a different thread/,
  )
  assert.equal(d.db.prepare("SELECT count(*) AS n FROM host_recovery WHERE owner='main'").get()!.n, 1)
})

test('pending Main Eval retry reset clears thread column so rotated Main thread can dispatch it', async t => {
  const h = fixture(); t.after(h.close)
  const { d } = h
  d.db.exec('ALTER TABLE host_turns ADD COLUMN thread TEXT')
  h.receive('unowned-rot', 'handle after restart'); d.engine.handback(h.owner, 'unowned-rot', 'out of scope'); d.engine.evaluateDue()
  const evalId = d.engine.candidate('unowned-rot')!.evalId
  const dispatch = key('assess', evalId)
  h.mark('main')
  d.db.prepare("INSERT INTO host_sessions VALUES ('main','thread-main-v1',NULL,'runtime')").run()
  d.db.prepare("INSERT INTO host_turns(id,owner,assignment,ids,text,turn,state,thread) VALUES(?,'main',?,'[]','assess','t-old','active','thread-main-v1')").run(dispatch, evalId)

  let interrupted = false
  await recoverOwner(
    d,
    'main',
    async () => ({ turns: [remote('t-old', dispatch, interrupted ? 'interrupted' : 'inProgress')] }),
    async () => { interrupted = true },
    false,
  )
  assert.equal(interrupted, true)
  const row = d.db.prepare('SELECT state, turn, thread, attempt FROM host_turns WHERE id=?').get(dispatch)!
  assert.equal(row.state, 'retry')
  assert.equal(row.turn, null)
  assert.equal(row.thread, null)
  assert.equal(row.attempt, 1)
})

test('MVP-2 restart recovery restores draft revision freeze, verification rework counts, interrupted jobs, and integration branch with zero duplicate spawns or runs', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orch-mvp2-rec-')))
  const repoDir = join(root, 'repo')
  const originDir = join(root, 'origin.git')
  const stateDir = join(root, 'state')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const git = (cwd: string, args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim()

  git(repoDir, ['init', '-b', 'main'])
  writeFileSync(join(repoDir, 'src', 'a.ts'), 'export const a = 1\n')
  git(repoDir, ['add', '.'])
  git(repoDir, ['commit', '-m', 'init'])
  const baseCommit = git(repoDir, ['rev-parse', 'HEAD'])
  execFileSync('git', ['clone', '--bare', repoDir, originDir], { encoding: 'utf8' })
  git(repoDir, ['remote', 'add', 'origin', originDir])
  git(originDir, ['update-ref', 'refs/heads/initiative/rec-mvp2', baseCommit])
  git(repoDir, ['fetch', 'origin'])

  const cfg = {
    actor: 'me',
    repository: 'org/mvp2-rec',
    repoDir,
    provider: 'openai' as const,
    codex: '/unused',
    modelKeyEnv: 'MVP2_REC_KEY',
    image: 'unused:fixture',
    prepare: { kind: 'git' as const, baseBranch: 'main' },
  }

  const host1 = new Host(cfg, stateDir, {
    verifierStage1Runner: async (req) => ({
      status: 'fail',
      observedHead: req.verifiedCommit,
      changedFiles: [],
      commandsRun: ['npm test'],
      summary: 'failing outer test',
      blockers: [{ severity: 'BLOCKER', summary: 'Assertion failed' }],
    }),
  })
  const store1 = new InitiativeStore(host1.domain.db)
  const init = store1.create({ title: 'MVP2 Rec', slug: 'rec-mvp2' })
  writeDoc(repoDir, 'rec-mvp2', 'intent.md', '# Intent\n\nRecover MVP-2.\n', { expectedSlug: 'rec-mvp2' })
  writeDoc(repoDir, 'rec-mvp2', 'spec.md', '# Spec\n\nSpec details.\n', { expectedSlug: 'rec-mvp2' })
  writeDoc(
    repoDir,
    'rec-mvp2',
    'plan.md',
    `# Feature Execution Plan: Rec

ID: FEAT-001
Type: Feature
Status: Draft
Version: 0.1
Verification tier: strict
Parent epic/enabler: None
Requirements: FR-012
Depends on: None
Owner: Initiator
Integration owner: Initiator
Specification: [Spec](spec.md)
Specification version: 0.1
Repository: org/mvp2-rec
Base revision: ${baseCommit}

## Task Map and Dependencies

### Deliverable Map

| Deliverable | Tasks | Depends on | Gate after | Summary |
|---|---|---|---|---|
| \`D-001\` | \`TASK-001\` | None | None | First unit |
| \`D-002\` | \`TASK-002\` | \`D-001\` | None | Second unit |

## Human Checkpoints
None.
`,
    { expectedSlug: 'rec-mvp2' },
  )
  const card = (id: string, status: string, dep: string, ws: string) => `# Task Plan: ${id}

ID: ${id}
Status: ${status}
Parent: FEAT-001
Requirements: FR-012
Depends on: ${dep}
Parallel group: None
Parallelization class: Sequential
Primary engineer: Initiator
Agent role/runtime: Builder
Agent collaboration pattern: Independent
Agent execution size: Small
Expected agent cycles: 1
Execution location: Local
Repository: org/mvp2-rec
Base revision: ${baseCommit}
Branch: work/${id.toLowerCase()}
Worktree: wt-${id.toLowerCase()}
Expected write set: \`${ws}\`
Protected files/surfaces: \`src/core/*\`
Shared contracts: None
Delegation level: D2
Monitoring level: M2
Supervision units: 1
Overnight-safe: No
Integration target/owner: main / Initiator
Human checkpoint: None

## Objective
${id}
## Execution Context
Fixture
## Implementation Boundary
Bounded
## Planned Steps
1. Do ${id}
## Tests and Evals
- Commands: \`npm test\`
- Test files to add/update: \`tests/${id.toLowerCase()}.test.ts\`
## Completion Evidence
Green
## Stop Conditions
None
## Risks and Escalation
None
## Required Handoff
Report
`
  writeDoc(repoDir, 'rec-mvp2', 'plans/tasks/TASK-001.md', card('TASK-001', 'READY FOR AGENT', 'None', 'src/a.ts'), {
    expectedSlug: 'rec-mvp2',
  })
  writeDoc(repoDir, 'rec-mvp2', 'plans/tasks/TASK-002.md', card('TASK-002', 'BLOCKED', 'TASK-001', 'src/b.ts'), {
    expectedSlug: 'rec-mvp2',
  })

  const intentSha = computeDocSha256(Buffer.from('# Intent\n\nRecover MVP-2.\n'))
  const specSha = computeDocSha256(Buffer.from('# Spec\n\nSpec details.\n'))
  const bundleSha = computePlanBundleSha256(repoDir, 'rec-mvp2', { expectedSlug: 'rec-mvp2' })
  for (const [docPath, sha] of [
    ['intent.md', intentSha],
    ['spec.md', specSha],
    [PLAN_BUNDLE_DOC_PATH, bundleSha],
  ]) {
    await host1.command('initiative-waive', {
      id: `ws-rec-${docPath}`,
      initiative: init.id,
      kind: 'structure',
      target: docPath,
      targetSha256: sha,
      reason: 'rec fixture',
    })
    await host1.command('initiative-waive', {
      id: `we-rec-${docPath}`,
      initiative: init.id,
      kind: 'eval',
      target: docPath,
      targetSha256: sha,
      reason: 'rec fixture',
    })
    await host1.command('initiative-approve', { initiative: init.id, docPath, sha256: sha })
  }
  const latestPlanApproval = store1.latestApproval(init.id, PLAN_BUNDLE_DOC_PATH)!

  // Attach integration branch before spawn
  await host1.command('initiative-integration-branch', {
    id: 'ib-rec-attach',
    initiative: init.id,
    action: 'attach',
    branch: 'initiative/rec-mvp2',
    confirm: { repository: 'org/mvp2-rec', branch: 'initiative/rec-mvp2' },
  })
  const sp: any = await host1.command('initiative-spawn', {
    id: 'sp-rec-1',
    initiative: init.id,
    approvalId: latestPlanApproval.id,
    deliverables: [
      { deliverableId: 'D-001', selected: true },
      { deliverableId: 'D-002', selected: true },
    ],
  })
  const d1TicketId: string = sp.tickets[0].ticketId

  // Record 1 fail-rework round on D-001 + leave an uncompleted 'running' verification job simulating crash!
  const ws1 = await prepareTicket({
    ticketId: d1TicketId,
    repoDir,
    stateDir,
    prepare: { kind: 'git', sourceBranch: 'initiative/rec-mvp2', baseBranch: 'initiative/rec-mvp2' },
  })
  writeFileSync(join(ws1.directory, 'src', 'a.ts'), 'export const a = 2\n')
  git(ws1.directory, ['add', 'src/a.ts'])
  git(ws1.directory, ['commit', '-m', 'attempt 1'])
  const ver1: any = await host1.command('ticket-verify', { ticket: d1TicketId, action: 'run', id: 'vr-rec-1', wait: true })
  assert.equal(ver1.result.reworkRound, 1)
  host1.domain.db
    .prepare(
      `INSERT INTO host_verifier_jobs(runId, ticketId, commit_sha, tree_sha, bundleSha256, targetBaseRef, state, idempotencyKey, createdAt, updatedAt)
       VALUES('vrun-orphan-1', ?, ?, ?, ?, 'initiative/rec-mvp2', 'running', NULL, 1, 1)`,
    )
    .run(d1TicketId, baseCommit, baseCommit, bundleSha)

  // Open draft rev-2 (freezing rev-1 downstream unlocks) and merge D-001 before crash/restart!
  await host1.command('initiative-revision-create', { id: 'rc-rec-2', initiative: init.id, draftStage: 'spec' })
  host1.domain.engine.bindThread(d1TicketId, { source: 'github', id: 'org/mvp2-rec/pull/1' }, true)
  host1.domain.engine.threadClosed({ source: 'github', id: 'org/mvp2-rec/pull/1' }, 'merged', new Date().toISOString())
  await host1.close()

  // Restart into Host #2 and initialize!
  let unexpectedStage1Calls = 0
  const host2 = new Host(cfg, stateDir, {
    verifierStage1Runner: async () => {
      unexpectedStage1Calls++
      throw new Error('Must not duplicate verification runs on restart')
    },
  })
  t.after(() => host2.close())
  await host2.initialize()

  // Verify zero duplicate runs & orphan running job marked interrupted
  assert.equal(unexpectedStage1Calls, 0)
  const orphanJob = host2.domain.db
    .prepare("SELECT state FROM host_verifier_jobs WHERE runId='vrun-orphan-1'")
    .get() as { state: string }
  assert.equal(orphanJob.state, 'interrupted')

  // Verify rework count, draft revision freeze, and integration branch metadata survived restart
  assert.equal(host2.verifier.countReworkRounds(d1TicketId), 1)
  const show2: any = await host2.command('initiative-show', { initiative: init.id })
  assert.equal(show2.activeRevision.revisionId, 'rev-1')
  assert.equal(show2.draftRevision.revisionId, 'rev-2')
  assert.equal(show2.downstreamFrozen, true)
  assert.equal(show2.integrationBranch.branch, 'initiative/rec-mvp2')
  assert.equal(show2.integrationBranch.mode, 'attached')
  // D-001 synced to merged, D-002 stayed frozen (ZERO premature spawn during restart!)
  assert.equal(show2.deliverables.find((d: any) => d.deliverableId === 'D-001').status, 'merged')
  assert.equal(show2.deliverables.find((d: any) => d.deliverableId === 'D-002').status, 'waiting_dependency')
  assert.equal(host2.domain.store.tickets.list().length, 1)

  // Cancel draft rev-2 after restart -> unfreezes & spawns D-002 exactly once (with integration branch preserved!)
  const cancelAfterRestart: any = await host2.command('initiative-revision-cancel', {
    id: 'rc-rec-cancel-2',
    initiative: init.id,
    reason: 'Abandon draft after restart',
  })
  assert.deepEqual(
    cancelAfterRestart.unlockedDeliverables.map((u: any) => u.deliverableId),
    ['D-002'],
  )
  assert.equal(host2.domain.store.tickets.list().length, 2)
  const d2TicketId = cancelAfterRestart.unlockedDeliverables[0].ticketId as string
  const d2Meta = host2.domain.store.triggers.get(host2.domain.store.tickets.get(d2TicketId)!.origin.triggerId)!.meta
  assert.equal(d2Meta.sourceBranch, 'initiative/rec-mvp2')
  assert.equal(d2Meta.baseBranch, 'initiative/rec-mvp2')

  // Reconcile again -> strictly ZERO duplicate spawns
  const secondPass = (host2 as any).deliverables.reconcileInitiative(init.id)
  assert.deepEqual(secondPass.unlockedDeliverables, [])
  assert.equal(host2.domain.store.tickets.list().length, 2)
})
