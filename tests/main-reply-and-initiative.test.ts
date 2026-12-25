import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Host } from '../src/host/runtime.ts'
import type { Config } from '../src/host/config.ts'
import { terminalTrigger } from '../src/domain.ts'
import { key } from '../src/core/ids.ts'
import {
  MAIN_INSTRUCTIONS,
  MAIN_SESSION_FINGERPRINT,
  RoleHandlers,
  mainSessionFingerprint,
} from '../src/host/tools.ts'
import { roleTools } from '../src/codex/tools.ts'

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
    const active = host.domain.db
      .prepare("SELECT COUNT(*) AS n FROM host_turns WHERE owner='main' AND state IN ('prepared', 'active')")
      .get()!.n
    return events.some((e) => e.kind === 'reply' && e.text.includes('Neo4j')) && Number(active) === 0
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

test('mainSessionFingerprint tracks both MAIN_INSTRUCTIONS and roleTools.main changes', () => {
  assert.equal(mainSessionFingerprint(), MAIN_SESSION_FINGERPRINT)
  assert.notEqual(mainSessionFingerprint(MAIN_INSTRUCTIONS + ' extra', roleTools.main), MAIN_SESSION_FINGERPRINT)
  assert.notEqual(
    mainSessionFingerprint(MAIN_INSTRUCTIONS, [
      ...roleTools.main,
      { name: 'extra_tool', description: 'test', inputSchema: { type: 'object' } },
    ]),
    MAIN_SESSION_FINGERPRINT,
  )
})

test('Main rotates to a fresh thread after recovery when instructions/tools fingerprint is missing or stale, preserves history/traces, and reuses thread when unchanged', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-main-rotate-'))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  const serverStatePath = join(root, 'codex-threads.json')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.WB_ROTATE_KEY
  process.env.WB_ROTATE_KEY = 'sk-rotate-test-key'
  t.after(() => {
    if (prevKey === undefined) delete process.env.WB_ROTATE_KEY
    else process.env.WB_ROTATE_KEY = prevKey
  })

  // Stateful fake Codex App Server that persists threads to disk across Host restarts
  // and faithfully reproduces Codex's thread/resume behavior (keeps initial developerInstructions,
  // ignoring developerInstructions passed on thread/resume).
  const codexBin = writeControlledCodexScript(
    root,
    `
    const stateFile = ${JSON.stringify(serverStatePath)}
    function loadState() {
      try { return JSON.parse(readFileSync(stateFile, 'utf8')) }
      catch { return { seq: 0, turnSeq: 0, threads: {}, rpcLog: [] } }
    }
    function saveState(s) { writeFileSync(stateFile, JSON.stringify(s), 'utf8') }
    const pendingCalls = new Map()
    let callSeq = 0

    function handleMessage(msg, send) {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'codex-orchestration/0.179.0 rotate-fixture' } })
        return
      }
      if (msg.method === 'thread/start') {
        const st = loadState()
        const threadId = 'main-thread-' + (++st.seq)
        st.threads[threadId] = {
          id: threadId,
          developerInstructions: msg.params.developerInstructions || '',
          dynamicTools: msg.params.dynamicTools || [],
          turns: [],
        }
        st.rpcLog.push({ method: 'thread/start', threadId, hasDynamicTools: Array.isArray(msg.params.dynamicTools) && msg.params.dynamicTools.length > 0 })
        saveState(st)
        send({ id: msg.id, result: { thread: { id: threadId, status: { type: 'idle' }, turns: [] }, model: msg.params.model || 'rotate-model' } })
        return
      }
      if (msg.method === 'thread/resume') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        if (!thread) {
          send({ id: msg.id, error: { code: -32000, message: 'Unknown thread: ' + msg.params.threadId } })
          return
        }
        // Intentionally do NOT overwrite thread.developerInstructions (matching real Codex App Server)
        st.rpcLog.push({ method: 'thread/resume', threadId: thread.id })
        saveState(st)
        send({ id: msg.id, result: { thread: { id: thread.id, status: { type: 'idle' }, turns: thread.turns }, model: msg.params.model || 'rotate-model' } })
        return
      }
      if (msg.method === 'thread/read') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        if (!thread) {
          send({ id: msg.id, error: { code: -32000, message: 'Unknown thread: ' + msg.params.threadId } })
          return
        }
        st.rpcLog.push({ method: 'thread/read', threadId: thread.id })
        saveState(st)
        send({ id: msg.id, result: { thread: { id: thread.id, status: { type: 'idle' }, turns: thread.turns } } })
        return
      }
      if (msg.method === 'turn/start') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        const turnId = 'turn-' + (++st.turnSeq)
        const text = msg.params.input?.[0]?.text || ''
        const clientId = msg.params.clientUserMessageId
        const turnObj = {
          id: turnId,
          status: 'inProgress',
          itemsView: 'full',
          items: [{ type: 'userMessage', clientId }],
        }
        thread.turns.push(turnObj)
        saveState(st)
        send({ id: msg.id, result: { turn: { id: turnId, status: 'inProgress' } } })

        const readCallId = ++callSeq
        pendingCalls.set(readCallId, { step: 'read', threadId: thread.id, turnId, text })
        send({
          id: readCallId,
          method: 'item/tool/call',
          params: { threadId: thread.id, turnId, callId: 'c-read-' + readCallId, tool: 'orchestrator_read', arguments: {} },
        })
        return
      }
      if (msg.id && pendingCalls.has(msg.id)) {
        const meta = pendingCalls.get(msg.id)
        pendingCalls.delete(msg.id)
        const st = loadState()
        const thread = st.threads[meta.threadId]
        if (meta.step === 'read') {
          const hasGreetingRule = thread.developerInstructions.includes('never leave a direct human greeting')
          const routeCallId = ++callSeq
          pendingCalls.set(routeCallId, { step: 'route', threadId: meta.threadId, turnId: meta.turnId })
          send({
            id: routeCallId,
            method: 'item/tool/call',
            params: {
              threadId: meta.threadId,
              turnId: meta.turnId,
              callId: 'c-route-' + routeCallId,
              tool: 'orchestrator_route',
              arguments: hasGreetingRule
                ? { kind: 'reply', replyText: '你好！来自 ' + meta.threadId, reason: 'Greeting replied on fresh instructions' }
                : { kind: 'ignore', reason: 'Legacy ignore rule' },
            },
          })
        } else if (meta.step === 'route') {
          const turnObj = thread.turns.find((x) => x.id === meta.turnId)
          if (turnObj) turnObj.status = 'completed'
          saveState(st)
          send({ method: 'turn/completed', params: { threadId: meta.threadId, turn: { id: meta.turnId, status: 'completed' } } })
        }
      }
    }
    `,
  )

  const config: Config = {
    actor: 'me',
    repository: 'org/rotate-demo',
    repoDir,
    provider: 'openai',
    codex: codexBin,
    modelKeyEnv: 'WB_ROTATE_KEY',
    image: 'unused:fixture',
  }

  // Phase 1: initial Host creates main-thread-1 and records host_session_spec + host_turns.thread
  const host1 = new Host(config, stateDir)
  try {
    await host1.initialize()
    await host1.command('say', { id: 'q-1', text: '你好呀' })
    await waitUntil(async () => {
      await host1.tick()
      const tr: any = await host1.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-1' })
      return tr.summary.status === 'completed'
    })
    assert.equal(host1.domain.db.prepare("SELECT thread FROM host_sessions WHERE owner='main'").get()?.thread, 'main-thread-1')
    assert.equal(
      host1.domain.db.prepare("SELECT fingerprint FROM host_session_spec WHERE owner='main'").get()?.fingerprint,
      MAIN_SESSION_FINGERPRINT,
    )

    // Simulate a pre-fix legacy DB + stale developerInstructions cached inside main-thread-1
    host1.domain.db.prepare("DELETE FROM host_session_spec WHERE owner='main'").run()
    host1.domain.db.prepare("UPDATE host_turns SET thread=NULL WHERE owner='main'").run()
    const diskState = JSON.parse(readFileSync(serverStatePath, 'utf8'))
    diskState.threads['main-thread-1'].developerInstructions = 'Legacy instructions. Ignore incidental conversation.'
    writeFileSync(serverStatePath, JSON.stringify(diskState), 'utf8')
  } finally {
    await host1.close()
  }

  // Phase 2: restart Host — recovery reconciles main-thread-1 first, then rotates Main to main-thread-2
  const host2 = new Host(config, stateDir)
  try {
    await host2.initialize()
    await waitUntil(async () => {
      await host2.tick()
      return !host2.domain.db.prepare("SELECT 1 FROM host_recovery WHERE owner='main'").get()
    })

    await host2.command('say', { id: 'q-2', text: '你好' })
    await waitUntil(async () => {
      await host2.tick()
      const tr: any = await host2.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-2' })
      return tr.summary.status === 'completed'
    })

    assert.equal(host2.domain.db.prepare("SELECT thread FROM host_sessions WHERE owner='main'").get()?.thread, 'main-thread-2')
    const spec2 = host2.domain.db.prepare("SELECT thread, fingerprint FROM host_session_spec WHERE owner='main'").get()
    assert.equal(spec2?.thread, 'main-thread-2')
    assert.equal(spec2?.fingerprint, MAIN_SESSION_FINGERPRINT)

    // Greeting MUST receive reply from main-thread-2 (not ignored by stale main-thread-1!)
    const events2 = (await host2.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
    assert.ok(events2.some((e) => e.kind === 'reply' && e.text.includes('main-thread-2')))

    // Old turn is tagged with main-thread-1, new turn with main-thread-2, and Trace preserves both sessionRefs
    const turnThreads = host2.domain.db
      .prepare("SELECT thread, state FROM host_turns WHERE owner='main' ORDER BY rowid ASC")
      .all() as Array<{ thread: string | null; state: string }>
    assert.deepEqual(
      turnThreads.map((r) => [r.thread, r.state]),
      [
        ['main-thread-1', 'completed'],
        ['main-thread-2', 'completed'],
      ],
    )
    const tr1: any = await host2.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-1' })
    const tr2: any = await host2.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-2' })
    assert.equal(tr1.summary.status, 'completed')
    assert.equal(tr2.summary.status, 'completed')
    const spanRefs = host2.domain.db
      .prepare("SELECT triggerId, sessionRef FROM host_trace_spans WHERE owner='main' AND kind='turn' ORDER BY seq ASC")
      .all() as Array<{ triggerId: string; sessionRef: string }>
    assert.deepEqual(
      spanRefs.map((r) => [r.triggerId, r.sessionRef]),
      [
        ['q-1', 'main-thread-1'],
        ['q-2', 'main-thread-2'],
      ],
    )
    // Verify fallback receipt lookup and thread-scoped usage lookup still isolate main-thread-1 vs main-thread-2
    // even if two rotated threads share identical turnIds in worker_usage
    host2.domain.db
      .prepare("INSERT OR REPLACE INTO worker_usage(threadId,role,ticketId,turnId,total) VALUES('main-thread-1','main',NULL,'turn-1',111),('main-thread-2','main',NULL,'turn-1',222)")
      .run()
    host2.domain.db.prepare("DELETE FROM host_trace_spans WHERE triggerId='q-1'").run()
    const tr1Fallback: any = await host2.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-1' })
    assert.ok(tr1Fallback.turns[0].tools.some((tool: { tool: string }) => tool.tool === 'orchestrator_route'))
    assert.equal(tr1Fallback.turns[0].tokens, 111)

    // Simulate a subsequent instruction/tool fingerprint change
    host2.domain.db
      .prepare("UPDATE host_session_spec SET fingerprint='previous-code-fingerprint' WHERE owner='main'")
      .run()
  } finally {
    await host2.close()
  }

  // Phase 3: restart with stale fingerprint -> recovers cleanly against main-thread-2 (ignoring retired main-thread-1),
  // then rotates to main-thread-3
  const host3 = new Host(config, stateDir)
  try {
    await host3.initialize()
    await waitUntil(async () => {
      await host3.tick()
      return !host3.domain.db.prepare("SELECT 1 FROM host_recovery WHERE owner='main'").get()
    })
    assert.equal(host3.domain.db.prepare("SELECT message FROM host_faults WHERE owner='main'").get(), undefined)

    await host3.command('say', { id: 'q-3', text: '再问好一次' })
    await waitUntil(async () => {
      await host3.tick()
      const tr: any = await host3.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-3' })
      return tr.summary.status === 'completed'
    })
    assert.equal(host3.domain.db.prepare("SELECT thread FROM host_sessions WHERE owner='main'").get()?.thread, 'main-thread-3')
  } finally {
    await host3.close()
  }

  // Phase 4: restart with UNCHANGED fingerprint -> recovers cleanly and REUSES main-thread-3 (no extra rotation)
  const host4 = new Host(config, stateDir)
  try {
    const rpcCountBefore = JSON.parse(readFileSync(serverStatePath, 'utf8')).rpcLog.filter(
      (e: { method: string }) => e.method === 'thread/start',
    ).length
    await host4.initialize()
    await waitUntil(async () => {
      await host4.tick()
      return !host4.domain.db.prepare("SELECT 1 FROM host_recovery WHERE owner='main'").get()
    })
    await host4.command('say', { id: 'q-4', text: '你好呀 4' })
    await waitUntil(async () => {
      await host4.tick()
      const tr: any = await host4.command('debug-trace', { repo: 'org/rotate-demo', id: 'q-4' })
      return tr.summary.status === 'completed'
    })
    assert.equal(host4.domain.db.prepare("SELECT thread FROM host_sessions WHERE owner='main'").get()?.thread, 'main-thread-3')
    const rpcCountAfter = JSON.parse(readFileSync(serverStatePath, 'utf8')).rpcLog.filter(
      (e: { method: string }) => e.method === 'thread/start',
    ).length
    assert.equal(rpcCountAfter, rpcCountBefore)
  } finally {
    await host4.close()
  }
})

test('Main crash during in-flight turn with stale fingerprint recovers/interrupts old thread first, then rotates and finishes retry on new thread', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orch-main-inflight-rotate-'))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  const serverStatePath = join(root, 'codex-inflight.json')
  mkdirSync(repoDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const prevKey = process.env.WB_INFLIGHT_KEY
  process.env.WB_INFLIGHT_KEY = 'sk-inflight-test-key'
  t.after(() => {
    if (prevKey === undefined) delete process.env.WB_INFLIGHT_KEY
    else process.env.WB_INFLIGHT_KEY = prevKey
  })

  const codexBin = writeControlledCodexScript(
    root,
    `
    const stateFile = ${JSON.stringify(serverStatePath)}
    function loadState() { return JSON.parse(readFileSync(stateFile, 'utf8')) }
    function saveState(s) { writeFileSync(stateFile, JSON.stringify(s), 'utf8') }
    const pendingCalls = new Map()
    let callSeq = 0

    function handleMessage(msg, send) {
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'codex-orchestration/0.179.0 inflight-fixture' } })
        return
      }
      if (msg.method === 'thread/start') {
        const st = loadState()
        const threadId = 'main-thread-' + (++st.seq)
        st.threads[threadId] = { id: threadId, turns: [] }
        st.events.push('start:' + threadId)
        saveState(st)
        send({ id: msg.id, result: { thread: { id: threadId, status: { type: 'idle' }, turns: [] }, model: 'fixture-model' } })
        return
      }
      if (msg.method === 'thread/resume') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        st.events.push('resume:' + thread.id)
        saveState(st)
        const hasActive = thread.turns.some((x) => x.status === 'inProgress')
        send({ id: msg.id, result: { thread: { id: thread.id, status: { type: hasActive ? 'active' : 'idle' }, turns: thread.turns }, model: 'fixture-model' } })
        return
      }
      if (msg.method === 'thread/read') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        send({ id: msg.id, result: { thread: { id: thread.id, status: { type: 'idle' }, turns: thread.turns } } })
        return
      }
      if (msg.method === 'turn/interrupt') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        const turnObj = thread.turns.find((x) => x.id === msg.params.turnId)
        if (turnObj) turnObj.status = 'interrupted'
        st.events.push('interrupt:' + thread.id + ':' + msg.params.turnId)
        saveState(st)
        send({ id: msg.id, result: {} })
        send({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: msg.params.turnId, status: 'interrupted' } } })
        return
      }
      if (msg.method === 'turn/start') {
        const st = loadState()
        const thread = st.threads[msg.params.threadId]
        const turnId = 'turn-' + (++st.turnSeq)
        thread.turns.push({
          id: turnId,
          status: 'inProgress',
          itemsView: 'full',
          items: [{ type: 'userMessage', clientId: msg.params.clientUserMessageId }],
        })
        st.events.push('turn:' + thread.id + ':' + turnId)
        saveState(st)
        send({ id: msg.id, result: { turn: { id: turnId, status: 'inProgress' } } })

        const readCallId = ++callSeq
        pendingCalls.set(readCallId, { step: 'read', threadId: thread.id, turnId })
        send({
          id: readCallId,
          method: 'item/tool/call',
          params: { threadId: thread.id, turnId, callId: 'c-read-' + readCallId, tool: 'orchestrator_read', arguments: {} },
        })
        return
      }
      if (msg.id && pendingCalls.has(msg.id)) {
        const meta = pendingCalls.get(msg.id)
        pendingCalls.delete(msg.id)
        const st = loadState()
        const thread = st.threads[meta.threadId]
        if (meta.step === 'read') {
          const routeCallId = ++callSeq
          pendingCalls.set(routeCallId, { step: 'route', threadId: meta.threadId, turnId: meta.turnId })
          send({
            id: routeCallId,
            method: 'item/tool/call',
            params: {
              threadId: meta.threadId,
              turnId: meta.turnId,
              callId: 'c-route-' + routeCallId,
              tool: 'orchestrator_route',
              arguments: { kind: 'reply', replyText: '恢复后在新线程回复：' + meta.threadId, reason: 'Recovered and rotated' },
            },
          })
        } else if (meta.step === 'route') {
          const turnObj = thread.turns.find((x) => x.id === meta.turnId)
          if (turnObj) turnObj.status = 'completed'
          saveState(st)
          send({ method: 'turn/completed', params: { threadId: meta.threadId, turn: { id: meta.turnId, status: 'completed' } } })
        }
      }
    }
    `,
  )

  const config: Config = {
    actor: 'me',
    repository: 'org/inflight-rotate',
    repoDir,
    provider: 'openai',
    codex: codexBin,
    modelKeyEnv: 'WB_INFLIGHT_KEY',
    image: 'unused:fixture',
  }

  // Seed a crashed in-flight Main assess turn on main-thread-1 with stale fingerprint
  const seed = new Host(config, stateDir)
  let evalId: string
  let dispatchId: string
  try {
    seed.domain.engine.receive(terminalTrigger('q-inflight', '你好，崩了能恢复吗', 'me'))
    seed.domain.engine.evaluateDue()
    evalId = seed.domain.engine.candidate('q-inflight')!.evalId
    dispatchId = key('assess', evalId)
    seed.domain.db.prepare("INSERT INTO host_sessions VALUES('main','main-thread-1','fixture-model','runtime default')").run()
    seed.domain.db.prepare("INSERT INTO host_session_spec VALUES('main','main-thread-1','stale-fingerprint')").run()
    seed.domain.db
      .prepare("INSERT INTO host_turns(id,owner,assignment,ids,text,turn,state,attempt,due,thread) VALUES(?,'main',?,'[]','Evaluate pending','turn-old-active','active',0,0,'main-thread-1')")
      .run(dispatchId, evalId)
    seed.domain.db
      .prepare(
        "INSERT INTO host_trace_spans(id,seq,owner,role,component,kind,name,triggerId,assignmentId,sessionRef,runRef,provider,model,status,startedAt) VALUES(?,1,'main','main','Main','turn','main.route','q-inflight',?,'main-thread-1','turn-old-active','openai','fixture-model','running',?)",
      )
      .run(`turn:${dispatchId}:0`, evalId, Date.now() - 1000)
    writeFileSync(
      serverStatePath,
      JSON.stringify({
        seq: 1,
        turnSeq: 1,
        events: [],
        threads: {
          'main-thread-1': {
            id: 'main-thread-1',
            turns: [
              {
                id: 'turn-old-active',
                status: 'inProgress',
                itemsView: 'full',
                items: [{ type: 'userMessage', clientId: key('turn-input', dispatchId, '0') }],
              },
            ],
          },
        },
      }),
      'utf8',
    )
  } finally {
    await seed.close()
  }

  // Restart Host: must interrupt main-thread-1 first, then rotate to main-thread-2 and complete the retry
  const recovered = new Host(config, stateDir)
  try {
    await recovered.initialize()
    await waitUntil(async () => {
      await recovered.tick()
      const events = (await recovered.command('chat-events', { after: 0 })) as Array<{ kind: string; text: string }>
      const active = recovered.domain.db
        .prepare("SELECT COUNT(*) AS n FROM host_turns WHERE owner='main' AND state IN ('prepared', 'active')")
        .get()!.n
      return events.some((e) => e.kind === 'reply' && e.text.includes('main-thread-2')) && Number(active) === 0
    })

    const st = JSON.parse(readFileSync(serverStatePath, 'utf8'))
    assert.deepEqual(st.events, [
      'resume:main-thread-1',
      'interrupt:main-thread-1:turn-old-active',
      'start:main-thread-2',
      'turn:main-thread-2:turn-2',
    ])
    assert.equal(recovered.domain.db.prepare("SELECT thread FROM host_sessions WHERE owner='main'").get()?.thread, 'main-thread-2')
    const finalTurn = recovered.domain.db
      .prepare('SELECT state, thread, turn, attempt FROM host_turns WHERE id=?')
      .get(dispatchId)
    assert.equal(finalTurn?.state, 'completed')
    assert.equal(finalTurn?.thread, 'main-thread-2')
    assert.equal(finalTurn?.turn, 'turn-2')
    assert.equal(finalTurn?.attempt, 1)

    // Debug Trace must select the completed rotated attempt-1 turn span rather than the interrupted attempt-0 span
    const traceAfterRetry: any = await recovered.command('debug-trace', {
      repo: 'org/inflight-rotate',
      id: 'q-inflight',
    })
    assert.equal(traceAfterRetry.summary.status, 'completed')
    assert.equal(traceAfterRetry.turns[0].id, `turn:${dispatchId}:1`)
    assert.equal(traceAfterRetry.turns[0].status, 'completed')
  } finally {
    await recovered.close()
  }
})
