import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CodexSession, ConnectionLost } from '../src/codex/session.ts'
import type { SessionActivity, SessionEvent } from '../src/codex/session.ts'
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
