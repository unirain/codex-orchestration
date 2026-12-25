import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CodexSession, ConnectionLost } from '../src/codex/session.ts'
import type { SessionActivity, SessionEvent } from '../src/codex/session.ts'
import { HOST_ONLY_ROLES, ROLES, roleTools, TICKET_BOUND_ROLES } from '../src/codex/tools.ts'
import { retryWorker } from '../src/codex/retry.ts'

const fixture = `
const rl=require('node:readline').createInterface({input:process.stdin})
const out=m=>process.stdout.write(JSON.stringify(m)+'\\n')
let specs,turnPolicy,replies=[],serial=0
const req=(id,tool,overrides={})=>out({id,method:'item/tool/call',params:{threadId:'thread1',turnId:'turn'+serial,callId:'call',namespace:null,tool,arguments:{summary:'test',state:'ready'},...overrides}})
rl.on('line',l=>{
 const {method,id,params,result,error}=JSON.parse(l)
 if(!method){replies.push({id,result,error}); if(replies.length===6 || process.env.SCENARIO==='old'&&replies.length===2)out({method:'turn/completed',params:{threadId:'thread1',turn:{id:'turn'+serial,status:'completed'}}});return}
 if(method==='initialize')out({id,result:{userAgent:'codex-orchestration/'+(process.env.FIXTURE_VERSION||'0.171.0')+' (fixture)'}})
 if(method==='thread/start'){specs=params;out({id,result:{thread:{id:'thread1',status:{type:'idle'}},model:params.model||'default-model'}})}
 if(method==='thread/read')out({id,result:{thread:{id:'thread1',specs,replies,turnPolicy}}})
 if(method==='turn/start'){
  serial++;turnPolicy=params.sandboxPolicy;if(process.env.SCENARIO==='disconnect')return process.exit(0)
  if(process.env.SCENARIO==='early-activity'){
   for(let i=0;i<1100;i++){
    out({method:'item/commandExecution/outputDelta',params:{threadId:'thread1',turnId:'turn'+serial,itemId:'early-cmd',delta:'line-'+i+'\\n'}})
   }
   out({method:'unknown/futureEvent',params:{threadId:'thread1',foo:'bar'}})
   out({method:'item/started',params:{threadId:'thread1',item:{}}})
  }
  if(process.env.SCENARIO==='old'){
   req(301,'orchestrator_report',{turnId:'old-turn',callId:'saved'})
   req(302,'orchestrator_report',{turnId:'old-turn',callId:'absent'})
  }
  if(process.env.SCENARIO==='calls'){
   req(201,'orchestrator_report');req(202,'orchestrator_report')
   req(203,'orchestrator_route')
   req(204,'orchestrator_report',{threadId:'other'})
   req(205,'orchestrator_report',{turnId:'other',callId:'late'})
   req(206,'orchestrator_report',{arguments:{summary:'changed'}})
  }
  out({id,result:{turn:{id:'turn'+serial,status:'inProgress'}}})
  out({method:'thread/tokenUsage/updated',params:{threadId:'thread1',turnId:'turn'+serial,tokenUsage:{total:{totalTokens:80}}}})
  if(process.env.SCENARIO==='early-activity'){
   setTimeout(()=>{
    out({method:'item/started',params:{threadId:'thread1',turnId:'turn'+serial,item:{id:'cmd-1',type:'commandExecution',command:['npm','test']}}})
    out({method:'item/commandExecution/outputDelta',params:{threadId:'thread1',turnId:'turn'+serial,itemId:'cmd-1',delta:'ok\\n'}})
    out({method:'item/completed',params:{threadId:'thread1',turnId:'turn'+serial,item:{id:'cmd-1',type:'commandExecution',command:'npm test',exitCode:0,aggregatedOutput:'all passed'}}})
    out({method:'item/fileChange/patchUpdated',params:{threadId:'thread1',turnId:'turn'+serial,itemId:'fc-1',path:'src/a.ts',patch:'@@ -1 +1 @@'}})
    out({method:'turn/diff/updated',params:{threadId:'thread1',turnId:'turn'+serial,diff:'diff --git a/src/a.ts b/src/a.ts'}})
    out({method:'turn/plan/updated',params:{threadId:'thread1',turnId:'turn'+serial,explanation:'Step 1',plan:[{step:'Edit a.ts',status:'completed'}]}})
    out({method:'item/reasoning/summaryTextDelta',params:{threadId:'thread1',turnId:'turn'+serial,itemId:'r-1',delta:'checking invariants'}})
    out({method:'item/commandExecution/outputDelta',params:{threadId:'thread1',turnId:'turn'+serial}})
    out({method:'turn/completed',params:{threadId:'thread1',turn:{id:'turn'+serial,status:'completed'}}})
   },10)
  }
 }
 if(method==='turn/interrupt'){
  out({id,result:{}})
  out({method:'error',params:{threadId:'thread1',turnId:'turn'+serial,error:{codexErrorInfo:'unauthorized',message:'do not retain'},willRetry:false}})
  setTimeout(()=>out({method:'turn/completed',params:{threadId:'thread1',turn:{id:'turn'+serial,status:'interrupted'}}}),30)
 }
})
`
test('role, thread, turn and call identity hold for out-of-order requests', async t=>{
  let calls=0
  const events:SessionEvent[]=[]
  const session=await CodexSession.connect({command:process.execPath,args:['-e',fixture],env:{SCENARIO:'calls'},
    role:'worker',ticketId:'mail',onEvent:e=>events.push(e),onTool:async ctx=>{
      calls++; assert.deepEqual(ctx,{role:'worker',ticketId:'mail',assignmentId:'assignment-mail',threadId:'thread1',turnId:'turn1',callId:'call',tool:'orchestrator_report'})
      return {stored:true}
    }})
  t.after(()=>session.close())
  assert.deepEqual(await session.startThread({cwd:'/workspace'}),{threadId:'thread1',model:'default-model'})
  const {turnId}=await session.startTurn({assignmentId:'assignment-mail',text:'task'})
  assert.equal((await session.waitForCompletion(turnId)).status,'completed')
  const {specs,replies}=await session.readThread() as {specs:{dynamicTools:{name:string}[]},replies:{id:number,result:{success:boolean}}[]}
  assert.ok(!specs.dynamicTools.some(t=>t.name==='orchestrator_route'))
  assert.deepEqual(replies.sort((a,b)=>a.id-b.id).map(r=>r.result.success),[true,true,false,false,false,false])
  assert.equal(calls,1)
  assert.deepEqual(events.map(e=>e.type),['started','usage','completed'])
})
test('interrupt acknowledgement keeps turn busy until terminal status',async t=>{
  const events:SessionEvent[]=[]
  const session=await CodexSession.connect({command:process.execPath,args:['-e',fixture],env:{},role:'main',onTool:async()=>null,onEvent:e=>events.push(e)})
  t.after(()=>session.close())
  const binding=await session.startThread({cwd:'/empty',model:'override'})
  assert.equal(binding.model,'override')
  const turn=await session.startTurn({assignmentId:'eval-1',text:'evaluate'})
  await session.interrupt()
  await assert.rejects(session.startTurn({assignmentId:'eval-2',text:'evaluate'}))
  assert.equal((await session.waitForCompletion(turn.turnId)).status,'interrupted')
  assert.deepEqual(events.find(e=>e.type==='error'),{type:'error',threadId:'thread1',turnId:'turn1',errorCode:'unauthorized',willRetry:false})
})
test('lost start acknowledgement fails with uncertain status; cannot redeliver on the connection',async t=>{
  const session=await CodexSession.connect({command:process.execPath,args:['-e',fixture],env:{SCENARIO:'disconnect'},role:'worker', ticketId:'A',onTool:async()=>null})
  t.after(()=>session.close())
  await session.startThread({cwd:'/workspace'})
  await assert.rejects(session.startTurn({assignmentId:'one',text:'go'}), ConnectionLost)
  await assert.rejects(session.startTurn({assignmentId:'one',text:'go'}))
})
test('worker retry uses 15/30/60s, stops on expired eligibility, auth and uncertain outcomes',async ()=>{
  const delays:number[]=[]
  assert.deepEqual(await retryWorker({attempt:async n=>({value:n,errorCode:'serverOverloaded'}),canRetry:async()=>true,
    sleep:async ms=>{delays.push(ms)}}),{value:4,attempts:4})
  assert.deepEqual(delays,[15000,30000,60000])
  for(const code of ['unauthorized','usageLimitExceeded','modelNotFound','unknown']){
    assert.equal((await retryWorker({attempt:async n=>({value:n,errorCode:code}),canRetry:async()=>true})).attempts,1)
  }
  let paused=false
  assert.equal((await retryWorker({attempt:async()=>({value:'failed',errorCode:'serverOverloaded'}),
    canRetry:async()=>!paused,sleep:async()=>{paused=true}})).attempts,1)
  await assert.rejects(retryWorker({attempt:async()=>{throw new ConnectionLost('uncertain')},canRetry:async()=>true}),ConnectionLost)
})

test('only a Worker launched inside its verified boundary selects externalSandbox',async t=>{
  const opts={command:process.execPath,args:['-e',fixture],env:{},onTool:async()=>null}
  await assert.rejects(CodexSession.connect({...opts,role:'main',externallySandboxed:true}),/isolated Worker/)
  const session=await CodexSession.connect({...opts,role:'worker',ticketId:'isolated',externallySandboxed:true})
  t.after(()=>session.close())
  await session.startThread({cwd:'/workspace'})
  await session.startTurn({assignmentId:'active',text:'test'})
  assert.deepEqual((await session.readThread()).turnPolicy,{type:'externalSandbox',networkAccess:'enabled'})
})

test('Main rejects a build with an unverified host-side tool catalog at initialize',async ()=>{
  await assert.rejects(CodexSession.connect({command:process.execPath,args:['-e',fixture],
    env:{FIXTURE_VERSION:'0.137.0'},role:'main',onTool:async()=>null}),/tested Codex.*0.137.0/)
})

test('callbacks for an earlier turn may only read an exact persistent receipt',async t=>{
  let started=0
  const s=await CodexSession.connect({command:process.execPath,args:['-e',fixture],env:{SCENARIO:'old'},role:'worker',ticketId:'mail',
    onTool:async()=>{started++;throw Error('Unexpected write')},
    onReplay:(ctx,args)=>ctx.callId==='saved' && ctx.threadId==='thread1' && ctx.turnId==='old-turn' &&
      ctx.ticketId==='mail' && args.summary==='test' ? {value:'original response'} : undefined})
  t.after(()=>s.close())
  await s.startThread({cwd:'/workspace'})
  const {turnId}=await s.startTurn({assignmentId:'current',text:'continue'})
  await s.waitForCompletion(turnId)
  const responses=(await s.readThread()).replies as {id:number,result:{success:boolean,contentItems:{text:string}[]}}[]
  assert.deepEqual(responses.sort((a,b)=>a.id-b.id).map(x=>[x.result.success,x.result.contentItems[0].text]),
    [[true,'original response'],[false,'Stale or paused assignment']])
  assert.equal(started,0)
})

test('over 1024 pre-ack activity notifications and unknown/partial events never trigger earlyEvents failure or alter onEvent', async t=>{
  const events:SessionEvent[]=[]
  const activities:SessionActivity[]=[]
  const session=await CodexSession.connect({command:process.execPath,args:['-e',fixture],env:{SCENARIO:'early-activity'},
    role:'worker',ticketId:'act',onEvent:e=>events.push(e),onActivity:a=>activities.push(a),onTool:async()=>null})
  t.after(()=>session.close())
  await session.startThread({cwd:'/workspace'})
  const {turnId}=await session.startTurn({assignmentId:'a1',text:'run'})
  assert.equal((await session.waitForCompletion(turnId)).status,'completed')
  assert.deepEqual(events.map(e=>e.type),['started','usage','completed'])
  const early=activities.filter(a=>a.itemId==='early-cmd')
  assert.equal(early.length,1024)
  assert.equal(early[0].detail,'line-76\n')
  assert.equal(early.at(-1)?.detail,'line-1099\n')
  assert.ok(activities.some(a=>a.kind==='command'&&a.status==='started'&&a.summary==='Run command: npm test'))
  assert.ok(activities.some(a=>a.kind==='command'&&a.status==='completed'&&a.detail==='all passed'))
  assert.ok(activities.some(a=>a.kind==='file'&&a.summary.includes('src/a.ts')))
  assert.ok(activities.some(a=>a.kind==='diff'&&a.detail?.includes('diff --git')))
  assert.ok(activities.some(a=>a.kind==='plan'&&a.summary==='Plan: Step 1'))
  assert.ok(activities.some(a=>a.kind==='reasoning'&&a.detail==='checking invariants'))
  const serialized=JSON.stringify(activities)
  assert.doesNotMatch(serialized,/codexErrorInfo|outputDelta|patchUpdated|summaryTextDelta/)
})

test('errors inside onActivity callback do not break RPC connection or turn completion', async t=>{
  const events:SessionEvent[]=[]
  const session=await CodexSession.connect({command:process.execPath,args:['-e',fixture],env:{SCENARIO:'early-activity'},
    role:'worker',ticketId:'act-err',onEvent:e=>events.push(e),onActivity:()=>{throw new Error('ui listener failed')},onTool:async()=>null})
  t.after(()=>session.close())
  await session.startThread({cwd:'/workspace'})
  const {turnId}=await session.startTurn({assignmentId:'a2',text:'run'})
  assert.equal((await session.waitForCompletion(turnId)).status,'completed')
  assert.deepEqual(events.map(e=>e.type),['started','usage','completed'])
})

test('MVP-2 7-role catalog exposes all authorized role tools and enforces strict per-role boundaries', () => {
  assert.deepEqual(ROLES, [
    'main',
    'design',
    'worker',
    'evaluator',
    'researcher',
    'verifier-test',
    'verifier-check',
  ])
  assert.deepEqual(HOST_ONLY_ROLES, ['main', 'design', 'evaluator', 'researcher', 'verifier-check'])
  assert.deepEqual(TICKET_BOUND_ROLES, ['worker', 'verifier-test'])

  const designNames = roleTools.design.map((t) => t.name)
  assert.deepEqual(designNames, [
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

  const workerNames = roleTools.worker.map((t) => t.name)
  assert.deepEqual(workerNames, [
    'orchestrator_report',
    'orchestrator_ack',
    'orchestrator_trigger_handback',
    'orchestrator_deliver',
    'orchestrator_test',
    'orchestrator_execution_report',
    'orchestrator_request_verify',
  ])

  const evalNames = roleTools.evaluator.map((t) => t.name)
  assert.deepEqual(evalNames, [
    'initiative_list_files',
    'initiative_read_file',
    'initiative_search',
    'initiative_git_info',
    'initiative_read_skill',
    'initiative_submit_eval',
  ])
  assert.equal(evalNames.includes('initiative_write_doc'), false)
  assert.equal(evalNames.includes('initiative_reply'), false)

  const researcherNames = roleTools.researcher.map((t) => t.name)
  assert.deepEqual(researcherNames, [
    'initiative_list_files',
    'initiative_read_file',
    'initiative_search',
    'initiative_git_info',
    'researcher_exec_readonly',
  ])
  assert.equal(researcherNames.includes('initiative_write_doc'), false)
  assert.equal(researcherNames.includes('initiative_reply'), false)

  assert.deepEqual(
    roleTools['verifier-test'].map((t) => t.name),
    ['verifier_submit_test'],
  )

  const verifierCheckNames = roleTools['verifier-check'].map((t) => t.name)
  assert.deepEqual(verifierCheckNames, [
    'initiative_list_files',
    'initiative_read_file',
    'initiative_search',
    'initiative_git_info',
    'initiative_read_skill',
    'verifier_read_handoff',
    'verifier_read_diff',
    'verifier_submit_check',
  ])
  assert.equal(verifierCheckNames.includes('initiative_write_doc'), false)
  assert.equal(verifierCheckNames.includes('orchestrator_deliver'), false)
})

test('all 5 hostOnly roles enforce tested App Server versions, read-only zero built-in tools, and reject externallySandboxed & ticketId', async (t) => {
  const opts = { command: process.execPath, args: ['-e', fixture], env: {}, onTool: async () => null }

  // All 5 hostOnly roles reject externallySandboxed and reject ticketId binding
  for (const role of HOST_ONLY_ROLES) {
    const base = role === 'design' ? { ...opts, role, initiativeId: 'init-1' } : { ...opts, role }
    await assert.rejects(CodexSession.connect({ ...base, externallySandboxed: true }), /isolated Worker/)
    await assert.rejects(
      CodexSession.connect({ ...base, ticketId: 'ticket-illegal' }),
      role === 'design' ? /Initiative binding/ : /must not bind a Ticket/,
    )
    // Reject untested Codex App Server build
    await assert.rejects(
      CodexSession.connect({ ...base, env: { FIXTURE_VERSION: '0.137.0' } }),
      /requires tested Codex App Server 0\.171\.0\/0\.172\.0\/0\.179\.0; found 0\.137\.0/,
    )
  }

  // Tested versions 0.171.0, 0.172.0, 0.179.0 succeed for evaluator, researcher, verifier-check
  const versionMap: Array<{ role: 'evaluator' | 'researcher' | 'verifier-check'; version: string }> = [
    { role: 'evaluator', version: '0.171.0' },
    { role: 'researcher', version: '0.172.0' },
    { role: 'verifier-check', version: '0.179.0' },
  ]
  for (const { role, version } of versionMap) {
    const session = await CodexSession.connect({
      ...opts,
      env: { FIXTURE_VERSION: version },
      role,
    })
    t.after(() => session.close())
    await session.startThread({ cwd: '/empty' })
    const { specs } = (await session.readThread()) as { specs: any }
    assert.equal(specs.sandbox, 'read-only')
    assert.deepEqual(specs.environments, [])
    assert.equal(specs.config.web_search, 'disabled')
    assert.deepEqual(specs.config.features, {
      shell_tool: false,
      unified_exec: false,
      view_image: false,
      goals: false,
      multi_agent: false,
      multi_agent_v2: false,
      image_generation: false,
      code_mode: false,
    })
    assert.deepEqual(
      specs.dynamicTools.map((d: any) => d.name),
      roleTools[role].map((d) => d.name),
    )
  }
})

test('evaluator supports strict options.tools subsetting, optional initiativeId, and rejects unauthorized tools at construction and runtime', async (t) => {
  const evalFixture = `
    const rl=require('node:readline').createInterface({input:process.stdin})
    const out=m=>process.stdout.write(JSON.stringify(m)+'\\n')
    let specs,replies=[]
    rl.on('line',l=>{
      const {method,id,params,result,error}=JSON.parse(l)
      if(!method){replies.push({id,result,error}); if(replies.length===2) out({method:'turn/completed',params:{threadId:'ev-th',turn:{id:'ev-turn-1',status:'completed'}}}); return}
      if(method==='initialize') out({id,result:{userAgent:'codex-orchestration/0.179.0 (eval)'}})
      if(method==='thread/start'){specs=params; out({id,result:{thread:{id:'ev-th',status:{type:'idle'}},model:'ev-model'}})}
      if(method==='thread/read') out({id,result:{thread:{id:'ev-th',specs,replies}}})
      if(method==='turn/start'){
        out({id,result:{turn:{id:'ev-turn-1',status:'inProgress'}}})
        out({id:101,method:'item/tool/call',params:{threadId:'ev-th',turnId:'ev-turn-1',callId:'c1',namespace:null,tool:'initiative_submit_eval',arguments:{verdict:'READY',score:90,dimensionScores:{},findings:[],needsHumanDecision:false,blockerClass:'none',whatWasNotChecked:'none'}}})
        out({id:102,method:'item/tool/call',params:{threadId:'ev-th',turnId:'ev-turn-1',callId:'c2',namespace:null,tool:'initiative_write_doc',arguments:{filename:'spec.md',content:'pwn'}}})
      }
    })
  `
  const opts = { command: process.execPath, args: ['-e', evalFixture], env: {}, onTool: async () => null }
  const writeTool = roleTools.design.find((d) => d.name === 'initiative_write_doc')!
  const subset = roleTools.evaluator.filter((d) => d.name === 'initiative_read_file' || d.name === 'initiative_submit_eval')

  // Reject unauthorized cross-role tools at construction for all roles
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'evaluator', tools: [...subset, writeTool] }),
    /Tool unavailable to this role/,
  )
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'researcher', tools: [writeTool] }),
    /Tool unavailable to this role/,
  )
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'verifier-check', tools: [writeTool] }),
    /Tool unavailable to this role/,
  )
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'verifier-test', ticketId: 't-1', tools: [roleTools.worker[0]] }),
    /Tool unavailable to this role/,
  )
  await assert.rejects(
    CodexSession.connect({
      ...opts,
      role: 'design',
      initiativeId: 'init-1',
      tools: [{ name: 'orchestrator_deliver', description: 'foreign', inputSchema: { type: 'object' } }],
    }),
    /Tool unavailable to this role/,
  )
  await assert.rejects(
    CodexSession.connect({
      ...opts,
      role: 'worker',
      ticketId: 't-1',
      tools: [{ name: 'verifier_submit_check', description: 'foreign', inputSchema: { type: 'object' } }],
    }),
    /Tool unavailable to this role/,
  )

  const seenContexts: any[] = []
  const session = await CodexSession.connect({
    ...opts,
    role: 'evaluator',
    initiativeId: 'init-eval-1',
    tools: subset,
    onTool: async (ctx) => {
      seenContexts.push(ctx)
      return { recorded: true }
    },
  })
  t.after(() => session.close())
  await session.startThread({ cwd: '/empty' })
  const { turnId } = await session.startTurn({ assignmentId: 'eval-run-1', text: 'evaluate spec' })
  assert.equal((await session.waitForCompletion(turnId)).status, 'completed')

  const { specs, replies } = (await session.readThread()) as {
    specs: { dynamicTools: Array<{ name: string }> }
    replies: Array<{ id: number; result: { success: boolean; contentItems: Array<{ text: string }> } }>
  }
  assert.deepEqual(
    specs.dynamicTools.map((d) => d.name),
    ['initiative_read_file', 'initiative_submit_eval'],
  )
  const byId = new Map(replies.map((r) => [r.id, r.result]))
  assert.equal(byId.get(101)?.success, true)
  assert.equal(byId.get(102)?.success, false)
  assert.equal(byId.get(102)?.contentItems[0].text, 'Unavailable role tool')
  assert.equal(seenContexts.length, 1)
  assert.equal(seenContexts[0].role, 'evaluator')
  assert.equal(seenContexts[0].initiativeId, 'init-eval-1')
  assert.equal(seenContexts[0].ticketId, undefined)
})

test('verifier-test requires ticketId, rejects initiativeId, and supports externallySandboxed: true with workspace-write', async (t) => {
  const opts = { command: process.execPath, args: ['-e', fixture], env: {}, onTool: async () => null }
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'verifier-test', externallySandboxed: true }),
    /Verifier-Test requires a Ticket binding/,
  )
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'verifier-test', ticketId: 'vt-1', initiativeId: 'init-1' }),
    /cannot bind an Initiative/,
  )
  await assert.rejects(
    CodexSession.connect({ ...opts, role: 'worker', ticketId: 'w-1', initiativeId: 'init-1' }),
    /cannot bind an Initiative/,
  )

  const session = await CodexSession.connect({
    ...opts,
    role: 'verifier-test',
    ticketId: 'vt-isolated',
    externallySandboxed: true,
  })
  t.after(() => session.close())
  await session.startThread({ cwd: '/workspace' })
  await session.startTurn({ assignmentId: 'verify-run-1', text: 'run outer tests' })
  const thread = (await session.readThread()) as { specs: any; turnPolicy: any }
  assert.equal(thread.specs.sandbox, 'workspace-write')
  assert.deepEqual(thread.specs.config, {})
  assert.deepEqual(
    thread.specs.dynamicTools.map((d: any) => d.name),
    ['verifier_submit_test'],
  )
  assert.deepEqual(thread.turnPolicy, { type: 'externalSandbox', networkAccess: 'enabled' })
})
