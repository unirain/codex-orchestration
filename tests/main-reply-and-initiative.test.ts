import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Host } from '../src/host/runtime.ts'
import type { Config } from '../src/host/config.ts'
import { terminalTrigger } from '../src/domain.ts'
import { MAIN_INSTRUCTIONS, RoleHandlers } from '../src/host/tools.ts'

/**
 * Controllable App Server binary implementing WS transport (main-guard compatible).
 * Uses `ROUTES_FILE` JSONL or dynamic script file to respond to Main and Design turns deterministically.
 */
function writeControlledCodexScript(dir: string, scriptBody: string): string {
  const file = join(dir, 'fake-codex.mjs')
  writeFileSync(
    file,
    `#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { createServer } from 'node:http'

function argument(name) {
  const i = process.argv.indexOf(name)
  return i < 0 ? undefined : process.argv[i + 1]
}

${scriptBody}

const address = argument('--listen')
if (address !== 'ws://127.0.0.1:0' || argument('--ws-auth') !== 'capability-token') {
  throw Error('Expected protected local transport')
}
const auth = 'Bearer ' + readFileSync(argument('--ws-token-file'), 'utf8').trim()
const server = createServer()

function websocket(socket, initial) {
  let pending = Buffer.alloc(0)
  function send(value) {
    const body = Buffer.from(JSON.stringify(value))
    const header = Buffer.alloc(body.length < 126 ? 2 : 4)
    header[0] = 0x81
    if (header.length === 2) header[1] = body.length
    else {
      header[1] = 126
      header.writeUInt16BE(body.length, 2)
    }
    socket.write(Buffer.concat([header, body]))
  }
  function consume(data) {
    pending = Buffer.concat([pending, data])
    while (pending.length >= 2) {
      const type = pending[0]
      if (type === 0x88) {
        socket.end(Buffer.from([0x88, 0]))
        return
      }
      if (type !== 0x81 || !(pending[1] & 0x80)) return socket.destroy()
      let size = pending[1] & 0x7f
      let prefix = 2
      if (size === 127) return socket.destroy()
      if (size === 126) {
        if (pending.length < 4) return
        size = pending.readUInt16BE(2)
        prefix = 4
      }
      if (pending.length < prefix + 4 + size) return
      const mask = pending.subarray(prefix, prefix + 4)
      const body = Buffer.from(pending.subarray(prefix + 4, prefix + 4 + size))
      pending = pending.subarray(prefix + 4 + size)
      for (let i = 0; i < size; i++) body[i] ^= mask[i % 4]
      try {
        handleMessage(JSON.parse(body.toString('utf8')), send)
      } catch {
        return socket.destroy()
      }
    }
  }
  socket.on('data', consume)
  socket.on('error', () => socket.destroy())
  consume(initial)
}

server.on('upgrade', (request, socket, head) => {
  const key = request.headers['sec-websocket-key']
  if (request.headers.authorization !== auth || typeof key !== 'string') {
    socket.end('HTTP/1.1 401 Unauthorized\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n')
    return
  }
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n')
  websocket(socket, head)
})
server.listen(0, '127.0.0.1', () => {
  process.stderr.write('listening on: ws://127.0.0.1:' + server.address().port + '\\n')
})
`,
    'utf8',
  )
  chmodSync(file, 0o755)
  return file
}

async function waitUntil(fn: () => boolean | Promise<boolean>, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error('Timed out waiting for condition')
}

test('Main reply route answers light Q&A directly with zero tickets, zero initiatives, and zero containers', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-main-reply-'))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.WB_PHASE_B_KEY
  process.env.WB_PHASE_B_KEY = 'sk-phase-b-test-key-123456'
  t.after(() => {
    if (prevKey === undefined) delete process.env.WB_PHASE_B_KEY
    else process.env.WB_PHASE_B_KEY = prevKey
  })

  const codexBin = writeControlledCodexScript(
    root,
    `
    let seq = 0
    const pendingCalls = new Map()
    function handleMessage(q, send) {
      const { id, method, params } = q
      if (method === 'initialize') {
        send({ id, result: { userAgent: 'codex-orchestration/0.171.0 (test)' } })
      } else if (method === 'thread/start') {
        send({ id, result: { thread: { id: 'main-thread-1', status: { type: 'idle' } }, model: params.model || 'main-fixture' } })
      } else if (method === 'thread/read') {
        send({ id, result: { thread: { id: params.threadId, turns: [] } } })
      } else if (method === 'turn/start') {
        seq++
        const turnId = 'main-turn-' + seq
        send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
        const readCallId = 1000 + seq * 10
        pendingCalls.set(readCallId, { step: 'read', threadId: params.threadId, turnId })
        send({
          id: readCallId,
          method: 'item/tool/call',
          params: { threadId: params.threadId, turnId, callId: 'read-' + seq, namespace: null, tool: 'orchestrator_read', arguments: {} },
        })
      } else if (method === 'turn/interrupt') {
        send({ id, result: {} })
        send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } } })
      } else if (!method && pendingCalls.has(id)) {
        const meta = pendingCalls.get(id)
        pendingCalls.delete(id)
        if (meta.step === 'read') {
          const routeId = id + 1
          pendingCalls.set(routeId, { step: 'route', threadId: meta.threadId, turnId: meta.turnId })
          send({
            id: routeId,
            method: 'item/tool/call',
            params: {
              threadId: meta.threadId,
              turnId: meta.turnId,
              callId: 'route-' + meta.turnId,
              namespace: null,
              tool: 'orchestrator_route',
              arguments: {
                kind: 'reply',
                reason: 'Ordinary technical question',
                replyText: 'MongoDB 是文档型数据库，Neo4j 是原生图数据库，适合深层关系遍历。',
              },
            },
          })
        } else {
          send({
            method: 'thread/tokenUsage/updated',
            params: { threadId: meta.threadId, turnId: meta.turnId, tokenUsage: { total: { totalTokens: 42 } } },
          })
          send({ method: 'turn/completed', params: { threadId: meta.threadId, turn: { id: meta.turnId, status: 'completed' } } })
        }
      }
    }
    `,
  )

  const config: Config = {
    actor: 'me',
    repository: 'org/phase-b-reply',
    repoDir,
    provider: 'openai',
    codex: codexBin,
    modelKeyEnv: 'WB_PHASE_B_KEY',
    image: 'unused:fixture',
  }
  const host = new Host(config, stateDir)
  const origSession = (host as any).session.bind(host)
  Object.assign(host, {
    session: async (owner: string) => {
      if (owner !== 'main' && !owner.startsWith('initiative:')) {
        throw new Error('Fixture worker container skipped')
      }
      return origSession(owner)
    },
  })
  t.after(() => host.close())
  await host.initialize()

  await host.command('say', { id: 'q-1', text: 'MongoDB 和 Neo4j 区别是什么？' })

  await waitUntil(async () => {
    await host.tick()
    const events = (await host.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
    return events.some((e) => e.kind === 'reply' && e.text.includes('Neo4j'))
  })

  const view: any = await host.command('workbench-view', { repo: config.repository })
  assert.equal(view.tickets.length, 0)
  assert.equal(view.activeInitiatives.length, 0)
  assert.equal(view.slots.worker.occupied, 0)
  assert.equal(view.slots.design.active, 0)
  assert.equal(view.tokens.main, 42)
  assert.equal(view.tokens.design, 0)
  assert.equal(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_environment').get()!.n, 0)
  assert.equal(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiatives').get()!.n, 0)
})

test('Main routes open initiative -> design, fast-path bugfix -> independent ticket, and ambiguous input -> clarify without cross-contamination', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-main-routing-'))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  mkdirSync(join(repoDir, 'src'), { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(repoDir, 'src', 'email.ts'), 'export function validateEmail(s: string) { return s.includes("@") }\n')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.WB_PHASE_B_KEY
  process.env.WB_PHASE_B_KEY = 'sk-phase-b-route-key-123456'
  t.after(() => {
    if (prevKey === undefined) delete process.env.WB_PHASE_B_KEY
    else process.env.WB_PHASE_B_KEY = prevKey
  })

  const readSnapshotsFile = join(root, 'main-reads.jsonl')

  const codexBin = writeControlledCodexScript(
    root,
    `
    let seq = 0
    const threads = new Map()
    const pendingCalls = new Map()
    function handleMessage(q, send) {
      const { id, method, params } = q
      if (method === 'initialize') {
        send({ id, result: { userAgent: 'codex-orchestration/0.171.0 (test)' } })
      } else if (method === 'thread/start') {
        seq++
        const threadId = 'thread-' + process.pid + '-' + seq
        const hasDesignTool = Array.isArray(params.dynamicTools) && params.dynamicTools.some(t => t.name === 'initiative_reply')
        threads.set(threadId, { role: hasDesignTool ? 'design' : 'main', turns: [] })
        send({ id, result: { thread: { id: threadId, status: { type: 'idle' } }, model: params.model || 'fixture-model' } })
      } else if (method === 'thread/resume') {
        const t = threads.get(params.threadId)
        send({ id, result: { thread: { id: params.threadId, status: { type: 'idle' }, turns: t ? t.turns : [] }, model: params.model || 'fixture-model' } })
      } else if (method === 'thread/read') {
        const t = threads.get(params.threadId)
        send({ id, result: { thread: { id: params.threadId, turns: t ? t.turns : [] } } })
      } else if (method === 'turn/start') {
        seq++
        const turnId = 'turn-' + process.pid + '-' + seq
        const info = threads.get(params.threadId)
        const text = params.input?.[0]?.text || ''
        info?.turns.push({ id: turnId, status: 'completed', itemsView: 'full', items: [{ type: 'userMessage', clientId: params.clientUserMessageId }] })
        send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
        if (info?.role === 'main') {
          const callIdNum = 2000 + seq * 10
          pendingCalls.set(callIdNum, { step: 'read', role: 'main', threadId: params.threadId, turnId, text })
          send({
            id: callIdNum,
            method: 'item/tool/call',
            params: { threadId: params.threadId, turnId, callId: 'read-' + seq, namespace: null, tool: 'orchestrator_read', arguments: {} },
          })
        } else {
          const callIdNum = 3000 + seq * 10
          pendingCalls.set(callIdNum, { step: 'design-reply', role: 'design', threadId: params.threadId, turnId, text })
          const parsed = JSON.parse(text)
          send({
            id: callIdNum,
            method: 'item/tool/call',
            params: {
              threadId: params.threadId,
              turnId,
              callId: 'dreply-' + seq,
              namespace: null,
              tool: 'initiative_reply',
              arguments: { text: 'Design [' + parsed.initiative.slug + '] received: ' + parsed.message, stage: 'intent' },
            },
          })
        }
      } else if (method === 'turn/interrupt') {
        send({ id, result: {} })
        send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } } })
      } else if (!method && pendingCalls.has(id)) {
        const meta = pendingCalls.get(id)
        pendingCalls.delete(id)
        if (meta.step === 'read') {
          const readData = JSON.parse(q.result.contentItems[0].text)
          appendFileSync(${JSON.stringify(readSnapshotsFile)}, JSON.stringify(readData) + '\\n')
          const userText = readData.triggers[0].text
          let routeArgs
          if (userText.includes('达人知识图谱') && userText.startsWith('我们讨论')) {
            routeArgs = { kind: 'initiative', mode: 'create', title: '达人知识图谱', slug: 'creator-kg', reason: 'Open design exploration' }
          } else if (userText.includes('邮件地址校验 bug')) {
            routeArgs = { kind: 'accept', title: 'Fix email validation', scope: 'Fix email validation bug', reason: 'Explicit independent bugfix' }
          } else if (userText.includes('计费方案')) {
            routeArgs = { kind: 'initiative', mode: 'create', title: '计费方案', slug: 'billing-plan', reason: 'Second open exploration' }
          } else if (userText.includes('收敛一下')) {
            routeArgs = { kind: 'clarify', reason: 'Multiple active initiatives and tickets', question: '请问你想收敛「达人知识图谱」还是「计费方案」？' }
          } else {
            const target = readData.initiatives.find(i => i.slug === 'creator-kg')
            routeArgs = { kind: 'initiative', mode: 'continue', initiativeId: target.id, reason: 'User selected creator-kg' }
          }
          const nextId = id + 1
          pendingCalls.set(nextId, { step: 'done', role: 'main', threadId: meta.threadId, turnId: meta.turnId })
          send({
            id: nextId,
            method: 'item/tool/call',
            params: { threadId: meta.threadId, turnId: meta.turnId, callId: 'route-' + meta.turnId, namespace: null, tool: 'orchestrator_route', arguments: routeArgs },
          })
        } else {
          send({
            method: 'thread/tokenUsage/updated',
            params: { threadId: meta.threadId, turnId: meta.turnId, tokenUsage: { total: { totalTokens: meta.role === 'design' ? 100 : 25 } } },
          })
          send({ method: 'turn/completed', params: { threadId: meta.threadId, turn: { id: meta.turnId, status: 'completed' } } })
        }
      }
    }
    `,
  )

  const config: Config = {
    actor: 'me',
    repository: 'org/phase-b-route',
    repoDir,
    provider: 'openai',
    codex: codexBin,
    modelKeyEnv: 'WB_PHASE_B_KEY',
    image: 'unused:fixture',
  }
  const host = new Host(config, stateDir)
  const origSession = (host as any).session.bind(host)
  Object.assign(host, {
    session: async (owner: string) => {
      if (owner !== 'main' && !owner.startsWith('initiative:')) {
        throw new Error('Fixture worker container skipped')
      }
      return origSession(owner)
    },
  })
  t.after(() => host.close())
  await host.initialize()

  // 1. Open exploration creates creator-kg initiative and triggers design session reply
  await host.command('say', { id: 'msg-1', text: '我们讨论下达人知识图谱' })
  await waitUntil(async () => {
    await host.tick()
    const events = (await host.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
    return events.some((e) => e.kind === 'reply' && e.text.includes('Design [creator-kg] received'))
  })

  // 2. Fast-path independent bugfix creates Ticket without polluting creator-kg
  await host.command('say', { id: 'msg-2', text: '顺便修一下邮件地址校验 bug' })
  await waitUntil(async () => {
    await host.tick()
    return host.domain.store.tickets.list().length === 1
  })
  const ticketId = host.domain.store.tickets.list()[0].id
  assert.equal(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiatives').get()!.n, 1)
  assert.equal(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiative_tickets').get()!.n, 0)

  // 3. Create 2nd initiative (billing-plan), handing back from the open Ticket as Worker would
  await host.command('say', { id: 'msg-3', text: '我们再讨论下计费方案' })
  host.domain.engine.handback(ticketId, 'msg-3', 'Billing plan is outside email validation ticket')
  await waitUntil(async () => {
    await host.tick()
    const events = (await host.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
    return events.some((e) => e.kind === 'reply' && e.text.includes('Design [billing-plan] received'))
  })

  await host.command('say', { id: 'msg-4', text: '把这个方案收敛一下' })
  host.domain.engine.handback(ticketId, 'msg-4', 'Ambiguous request does not target email ticket')
  await waitUntil(async () => {
    await host.tick()
    const events = (await host.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
    return events.some((e) => e.kind === 'reply' && e.text.includes('请问你想收敛'))
  })
  assert.equal(host.domain.store.tickets.list().length, 1)
  assert.equal(host.domain.db.prepare('SELECT COUNT(*) AS n FROM host_initiatives').get()!.n, 2)

  // 4. Continue creator-kg on its existing design thread
  await host.command('say', { id: 'msg-5', text: '继续达人知识图谱：补充节点关系' })
  host.domain.engine.handback(ticketId, 'msg-5', 'Creator KG continuation is outside email ticket')
  await waitUntil(async () => {
    await host.tick()
    const events = (await host.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
    return events.some((e) => e.kind === 'reply' && e.text.includes('补充节点关系'))
  })

  const view: any = await host.command('workbench-view', { repo: config.repository })
  assert.equal(view.activeInitiatives.length, 2)

  // Verify Design replies carry initiative linkage + trace metrics while routing notices stay clean
  const allEvents = (await host.command('chat-events', { after: 0 })) as Array<{
    id: string
    kind: string
    text: string
    initiative?: string
    traceId?: string
    metrics?: {
      totalTokens: number
      totalToolCalls: number
      durationMs: number | null
      components: string[]
    }
  }>
  const creatorInit = view.activeInitiatives.find((i: any) => i.slug === 'creator-kg')
  const designReplyEv = allEvents.find(
    (e) => e.kind === 'reply' && e.text.includes('Design [creator-kg] received'),
  )
  assert.equal(designReplyEv?.initiative, creatorInit.id)
  assert.equal(designReplyEv?.traceId, 'msg-1')
  assert.equal(designReplyEv?.metrics?.totalTokens, 125)
  assert.deepEqual(designReplyEv?.metrics?.components, ['Engine', 'Main', 'Design'])
  const routingNoticeEv = allEvents.find(
    (e) => e.kind === 'notice' && e.initiative === creatorInit.id && e.text.includes('已开启探索主题'),
  )
  assert.equal(routingNoticeEv?.metrics, undefined)
  const clarifyEv = allEvents.find((e) => e.kind === 'reply' && e.text.includes('请问你想收敛'))
  assert.equal(clarifyEv?.initiative, undefined)
  assert.equal(clarifyEv?.traceId, 'msg-4')
  assert.equal(clarifyEv?.metrics?.totalTokens, 25)

  // Verify debug-traces & debug-trace capture components, models, tools, exact request params & responses
  const traceList: any = await host.command('debug-traces', { repo: config.repository, limit: 20 })
  assert.ok(traceList.traces.length >= 5)
  const msg1Trace: any = await host.command('debug-trace', { repo: config.repository, id: 'msg-1' })
  assert.equal(msg1Trace.summary.id, 'msg-1')
  assert.deepEqual(msg1Trace.summary.components, ['Engine', 'Main', 'Design'])
  assert.ok(msg1Trace.summary.models.some((m: any) => m.component === 'Main' && m.model === 'fixture-model'))
  assert.ok(msg1Trace.summary.models.some((m: any) => m.component === 'Design' && m.model === 'fixture-model'))
  assert.equal(msg1Trace.summary.totalTokens, 125)
  assert.equal(msg1Trace.turns.length, 2)
  assert.equal(msg1Trace.turns[0].component, 'Main')
  assert.equal(msg1Trace.turns[0].inferred, false)
  const routeTool = msg1Trace.turns[0].tools.find((tool: any) => tool.tool === 'orchestrator_route')
  assert.ok(routeTool)
  assert.equal(routeTool.request.kind, 'initiative')
  assert.equal(routeTool.request.mode, 'create')
  assert.equal(routeTool.request.slug, 'creator-kg')
  assert.equal(msg1Trace.turns[1].component, 'Design')
  const replyTool = msg1Trace.turns[1].tools.find((tool: any) => tool.tool === 'initiative_reply')
  assert.ok(replyTool)
  assert.equal(replyTool.request.stage, 'intent')
  assert.ok(String(replyTool.request.text).includes('Design [creator-kg] received'))
  assert.equal(view.tickets.length, 1)
  assert.ok(view.tokens.main > 0)
  assert.ok(view.tokens.design > 0)
  assert.equal(host.supervision.usage(), view.tokens.main)
  assert.equal(host.supervision.usageByRole('design'), view.tokens.design)
})

test('RoleHandlers rejects invalid main reply/initiative payloads cleanly', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-main-validation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const host = new Host(
    {
      actor: 'me',
      repository: 'org/val',
      repoDir: root,
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'TEST_KEY',
      image: 'unused:fixture',
    },
    root,
  )
  t.after(() => host.close())
  const { engine } = host.domain
  engine.receive(terminalTrigger('r1', 'question', 'me'))
  engine.evaluateDue()
  const evalId = engine.candidate('r1')!.evalId
  const handlers = new RoleHandlers(host.domain, {
    valid: () => true,
    runTest: async () => ({}),
    deliver: async () => ({}),
    mayReportReady: async () => false,
    pause: () => {},
    routeInitiative: () => {
      throw new Error('Cannot route to an archived initiative')
    },
  })
  await assert.rejects(
    handlers.call(
      { role: 'main', threadId: 't1', turnId: 'tu1', callId: 'c1', assignmentId: evalId, tool: 'orchestrator_route' },
      { kind: 'reply', reason: 'answer', replyText: '   ' },
    ),
    /replyText/,
  )
  await assert.rejects(
    handlers.call(
      { role: 'main', threadId: 't1', turnId: 'tu1', callId: 'c2', assignmentId: evalId, tool: 'orchestrator_route' },
      { kind: 'initiative', mode: 'continue', reason: 'archived' },
    ),
    /requires initiativeId/,
  )
})

test('TraceRecorder computes per-turn token & cache deltas across multi-turn thread and attaches metrics to assistant chat events', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-usage-delta-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })

  process.env.WB_DELTA_KEY = 'secret-delta-key'
  t.after(() => delete process.env.WB_DELTA_KEY)

  const codexBin = writeControlledCodexScript(
    root,
    `
    let turnSeq = 0
    const pending = new Map()
    const cumulativeTotals = [
      { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 50, outputTokens: 200, reasoningOutputTokens: 40 },
      { totalTokens: 3200, inputTokens: 2600, cachedInputTokens: 1480, cacheWriteInputTokens: 50, outputTokens: 600, reasoningOutputTokens: 140 },
    ]
    const lastTotals = [
      { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 50, outputTokens: 200, reasoningOutputTokens: 40 },
      { totalTokens: 2000, inputTokens: 1600, cachedInputTokens: 1280, cacheWriteInputTokens: 0, outputTokens: 400, reasoningOutputTokens: 100 },
    ]
    function handleMessage(msg, send) {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'codex-orchestration/0.172.0 (test)' } })
      } else if (msg.method === 'thread/start') {
        send({ id: msg.id, result: { thread: { id: 'main-delta-thread', status: { type: 'idle' }, turns: [] }, model: 'gpt-5.4' } })
      } else if (msg.method === 'thread/read') {
        send({ id: msg.id, result: { thread: { id: msg.params.threadId, turns: [] } } })
      } else if (msg.method === 'turn/start') {
        const idx = turnSeq++
        const turnId = 'delta-turn-' + (idx + 1)
        const threadId = msg.params.threadId
        send({ id: msg.id, result: { turn: { id: turnId, status: 'inProgress' } } })
        const readCall = 500 + idx * 10
        pending.set(readCall, { step: 'route', idx, threadId, turnId })
        send({
          id: readCall,
          method: 'item/tool/call',
          params: { threadId, turnId, callId: 'read-' + turnId, namespace: null, tool: 'orchestrator_read', arguments: {} },
        })
      } else if (!msg.method && msg.id && pending.has(msg.id)) {
        const meta = pending.get(msg.id)
        pending.delete(msg.id)
        if (meta.step === 'route') {
          const readData = JSON.parse(msg.result.contentItems[0].text)
          const trigger = readData.triggers[0]
          const routeCall = meta.idx * 10 + 501
          pending.set(routeCall, { step: 'done', idx: meta.idx, threadId: meta.threadId, turnId: meta.turnId })
          send({
            id: routeCall,
            method: 'item/tool/call',
            params: {
              threadId: meta.threadId,
              turnId: meta.turnId,
              callId: 'route-' + meta.turnId,
              namespace: null,
              tool: 'orchestrator_route',
              arguments: {
                kind: 'reply',
                replyText: 'Answer #' + (meta.idx + 1) + ' for ' + trigger.text,
                reason: 'Direct answer',
              },
            },
          })
        } else {
          const total = cumulativeTotals[meta.idx] ?? cumulativeTotals[cumulativeTotals.length - 1]
          const last = lastTotals[meta.idx] ?? lastTotals[lastTotals.length - 1]
          send({
            method: 'thread/tokenUsage/updated',
            params: { threadId: meta.threadId, turnId: meta.turnId, tokenUsage: { total, last, modelContextWindow: 200000 } },
          })
          send({ method: 'turn/completed', params: { threadId: meta.threadId, turn: { id: meta.turnId, status: 'completed' } } })
        }
      }
    }
    `,
  )

  const host = new Host(
    {
      actor: 'me',
      repository: 'org/usage-delta',
      repoDir,
      provider: 'openai',
      codex: codexBin,
      modelKeyEnv: 'WB_DELTA_KEY',
      image: 'unused:fixture',
    },
    stateDir,
  )
  t.after(() => host.close())
  await host.initialize()

  await host.command('say', { id: 'q-delta-1', text: 'First question' })
  await waitUntil(async () => {
    await host.tick()
    const trace: any = await host.command('debug-trace', { repo: 'org/usage-delta', id: 'q-delta-1' })
    return trace.summary.status === 'completed' && trace.summary.totalTokens > 0
  })

  await host.command('say', { id: 'q-delta-2', text: 'Second question' })
  await waitUntil(async () => {
    await host.tick()
    const trace: any = await host.command('debug-trace', { repo: 'org/usage-delta', id: 'q-delta-2' })
    return trace.summary.status === 'completed' && trace.summary.totalTokens > 0
  })

  const t1: any = await host.command('debug-trace', { repo: 'org/usage-delta', id: 'q-delta-1' })
  assert.equal(t1.summary.totalTokens, 1200)
  assert.equal(t1.summary.usage.inputTokens, 1000)
  assert.equal(t1.summary.usage.cachedInputTokens, 200)
  assert.equal(t1.summary.usage.outputTokens, 200)
  assert.equal(t1.summary.usage.reasoningOutputTokens, 40)
  assert.equal(t1.summary.usage.cacheHitRate, 0.2)

  // Turn 2 must reflect exact per-turn delta (3200 - 1200 = 2000), not thread cumulative 3200
  const t2: any = await host.command('debug-trace', { repo: 'org/usage-delta', id: 'q-delta-2' })
  assert.equal(t2.summary.totalTokens, 2000)
  assert.equal(t2.summary.usage.inputTokens, 1600)
  assert.equal(t2.summary.usage.cachedInputTokens, 1280)
  assert.equal(t2.summary.usage.outputTokens, 400)
  assert.equal(t2.summary.usage.reasoningOutputTokens, 100)
  assert.equal(t2.summary.usage.cacheHitRate, 0.8)

  const events = (await host.command('chat-events', { after: 0 })) as Array<{
    id: string
    kind: string
    text: string
    traceId?: string
    metrics?: {
      durationMs: number | null
      totalTokens: number
      inputTokens: number | null
      cachedInputTokens: number | null
      outputTokens: number | null
      reasoningOutputTokens: number | null
      cacheHitRate: number | null
      totalToolCalls: number
    }
  }>
  const userEv1 = events.find((e) => e.id === 'q-delta-1')
  assert.equal(userEv1?.traceId, undefined)
  assert.equal(userEv1?.metrics, undefined)

  const replyEv1 = events.find((e) => e.kind === 'reply' && e.text.includes('Answer #1'))
  assert.equal(replyEv1?.traceId, 'q-delta-1')
  assert.equal(replyEv1?.metrics?.totalTokens, 1200)
  assert.equal(replyEv1?.metrics?.cachedInputTokens, 200)
  assert.equal(replyEv1?.metrics?.cacheHitRate, 0.2)
  assert.equal(typeof replyEv1?.metrics?.durationMs, 'number')

  const replyEv2 = events.find((e) => e.kind === 'reply' && e.text.includes('Answer #2'))
  assert.equal(replyEv2?.traceId, 'q-delta-2')
  assert.equal(replyEv2?.metrics?.totalTokens, 2000)
  assert.equal(replyEv2?.metrics?.cachedInputTokens, 1280)
  assert.equal(replyEv2?.metrics?.cacheHitRate, 0.8)
  assert.equal(replyEv2?.metrics?.totalToolCalls, 2)

  // MAIN_INSTRUCTIONS must guide Main to answer direct human greetings/chitchat via kind='reply'
  assert.match(MAIN_INSTRUCTIONS, /greetings/i)
  assert.match(MAIN_INSTRUCTIONS, /kind='reply'/)
  assert.match(MAIN_INSTRUCTIONS, /never leave a direct human greeting/i)
})
