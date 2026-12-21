import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ActivityFeed } from '../src/host/activity.ts'
import { redact } from '../src/host/supervision.ts'
import { Host } from '../src/host/runtime.ts'
import { RpcError } from '../src/codex/session.ts'
import { terminalTrigger } from '../src/domain.ts'

test('ActivityFeed enforces 50-entry per-owner cap and isolates owners including main, ticket, and initiative', () => {
  let clock = 1_000
  const feed = new ActivityFeed({ now: () => ++clock })
  assert.ok(feed.instanceId.length > 0)
  assert.equal(feed.latestSeq(), 0)

  for (let i = 1; i <= 80; i++) {
    feed.record({
      owner: 'ticket-a',
      kind: 'lifecycle',
      status: 'info',
      summary: `Step ${i}`,
    })
  }
  feed.record({ owner: 'main', kind: 'lifecycle', status: 'info', summary: 'Main eval' })
  feed.record({ owner: 'initiative:init-1', kind: 'plan', status: 'info', summary: 'Drafting spec' })

  const ticketEntries = feed.list({ owner: 'ticket-a' })
  assert.equal(ticketEntries.length, 50)
  assert.equal(ticketEntries[0].summary, 'Step 31')
  assert.equal(ticketEntries.at(-1)?.summary, 'Step 80')
  assert.equal(feed.detail(ticketEntries[0].seq - 1), undefined)
  assert.equal(feed.list({ owner: 'main' }).length, 1)
  assert.equal(feed.list({ owner: 'initiative:init-1' }).length, 1)
  assert.equal(feed.latestSeq(), 82)
})

test('ActivityFeed merges 200 same-item outputDelta updates without evicting other entries and tail-truncates at 4 KiB UTF-8 boundary', () => {
  let clock = 10_000
  const feed = new ActivityFeed({ now: () => clock })
  for (let i = 1; i <= 49; i++) {
    feed.record({
      owner: 'ticket-merge',
      kind: 'lifecycle',
      status: 'info',
      summary: `Prior step ${i}`,
    })
  }

  feed.record({
    owner: 'ticket-merge',
    kind: 'command',
    status: 'started',
    summary: 'Run command: npm test',
    stepKey: 'turn-1:cmd-42',
  })

  for (let i = 0; i < 200; i++) {
    clock += 10
    feed.record({
      owner: 'ticket-merge',
      kind: 'command',
      status: 'running',
      summary: 'Command output',
      summaryMode: 'keep-existing',
      stepKey: 'turn-1:cmd-42',
      detail: `块${i}:` + '中'.repeat(20) + '\n',
      detailMode: 'append',
    })
  }

  clock += 25
  const completed = feed.record({
    owner: 'ticket-merge',
    kind: 'command',
    status: 'completed',
    summary: 'Command completed: npm test (exit 0)',
    stepKey: 'turn-1:cmd-42',
  })

  const entries = feed.list({ owner: 'ticket-merge' })
  assert.equal(entries.length, 50)
  assert.equal(entries[0].summary, 'Prior step 1')
  assert.equal(entries[48].summary, 'Prior step 49')
  const merged = entries[49]
  assert.equal(merged.seq, completed.seq)
  assert.equal(merged.summary, 'Command completed: npm test (exit 0)')
  assert.equal(merged.status, 'completed')
  assert.equal(merged.hasDetail, true)
  assert.equal(merged.truncated, true)
  assert.equal(merged.durationMs, 2025)
  assert.equal('detail' in merged, false)

  const full = feed.detail(merged.seq)
  assert.ok(full?.detail)
  assert.ok(Buffer.byteLength(full.detail, 'utf8') <= 4096)
  assert.ok(!full.detail.includes('\uFFFD'))
  assert.equal(full.truncated, true)
  assert.equal('turnId' in full, false)
  assert.equal('itemId' in full, false)
  assert.equal('stepKey' in full, false)
})

test('ActivityFeed isolates new lifecycle rounds when a stepKey reaches terminal state or restarts', () => {
  let clock = 5_000
  const feed = new ActivityFeed({ now: () => clock })
  const started = feed.record({
    owner: 'ticket-round',
    kind: 'lifecycle',
    status: 'started',
    summary: 'Opening worker session',
    stepKey: 'session-open:ticket-round',
  })
  clock += 500
  const failed = feed.record({
    owner: 'ticket-round',
    kind: 'error',
    status: 'failed',
    summary: 'Session open failed: timeout',
    detail: 'first attempt timed out',
    stepKey: 'session-open:ticket-round',
  })
  assert.equal(failed.replacesSeq, started.seq)
  assert.equal(failed.durationMs, 500)

  clock += 1_000
  feed.record({
    owner: 'ticket-round',
    kind: 'lifecycle',
    status: 'started',
    summary: 'Opening worker session',
    stepKey: 'session-open:ticket-round',
  })
  clock += 200
  const succeeded = feed.record({
    owner: 'ticket-round',
    kind: 'lifecycle',
    status: 'completed',
    summary: 'Session ready',
    stepKey: 'session-open:ticket-round',
  })

  const rows = feed.list({ owner: 'ticket-round' })
  assert.equal(rows.length, 2)
  assert.equal(rows[0].seq, failed.seq)
  assert.equal(rows[0].status, 'failed')
  assert.equal(rows[0].durationMs, 500)
  assert.equal(rows[1].seq, succeeded.seq)
  assert.equal(rows[1].status, 'completed')
  assert.equal(rows[1].startedAt, 6_500)
  assert.equal(rows[1].endedAt, 6_700)
  assert.equal(rows[1].durationMs, 200)
  assert.equal(rows[1].hasDetail, false)
  assert.equal(feed.detail(succeeded.seq)?.detail, undefined)
})

test('ActivityFeed redacts configured secrets, tokens, headers, credential URLs and strips ANSI/control chars', () => {
  const modelSecret = 'sk-model-secret-value-99887766'
  const feed = new ActivityFeed({ secrets: () => [modelSecret] })

  const sample = [
    '\u001b[31mError:\u001b[0m',
    `key=${modelSecret}`,
    'ghp_1234567890abcdef1234',
    'Authorization: Bearer top-secret-jwt-token',
    'https://alice:hunter2@github.com/org/repo.git',
    '\r\ninjected-line\x00\x07',
  ].join(' ')

  const created = feed.record({
    owner: 'ticket-sec',
    kind: 'command',
    status: 'failed',
    summary: sample,
    stepKey: 'sec-1',
    detail: 'A'.repeat(4150) + '\n\u001b]0;title\u0007' + sample,
  })

  // Also test secret split across two appended chunks
  feed.record({
    owner: 'ticket-sec',
    kind: 'command',
    status: 'running',
    summary: 'Chunked output',
    stepKey: 'sec-split',
    detail: 'prefix ghp_splitpart1',
    detailMode: 'append',
  })
  const splitDone = feed.record({
    owner: 'ticket-sec',
    kind: 'command',
    status: 'completed',
    summary: 'Chunked output',
    stepKey: 'sec-split',
    detail: 'part2abcdef123 suffix',
    detailMode: 'append',
  })

  assert.doesNotMatch(created.summary, /[\r\n\x00-\x1f\x7f]/)
  assert.doesNotMatch(created.summary, /sk-model-secret-value-99887766|ghp_|top-secret-jwt-token|hunter2/)
  assert.match(created.summary, /\[REDACTED\]/)

  const detail = feed.detail(created.seq)!
  assert.equal(detail.truncated, true)
  assert.doesNotMatch(detail.detail!, /\u001b|\x00|\x07|sk-model-secret-value-99887766|ghp_|top-secret-jwt-token|hunter2/)
  assert.match(detail.detail!, /\[REDACTED\]/)

  const splitDetail = feed.detail(splitDone.seq)!
  assert.doesNotMatch(splitDetail.detail!, /ghp_splitpart1part2abcdef123/)
  assert.match(splitDetail.detail!, /\[REDACTED\]/)

  // Verify supervision.redact preserves exact behavior directly
  assert.equal(
    redact(`Authorization: Bearer abc token=${modelSecret} https://u:p@x.test/r ghp_1234567890abcdef`, [modelSecret]),
    'Authorization: Bearer [REDACTED] token=[REDACTED] https://[REDACTED]@x.test/r [REDACTED]',
  )
})

test('ActivityFeed incremental list supports afterSeq and limit pagination without exposing detail body', () => {
  const feed = new ActivityFeed()
  const a = feed.record({ owner: 'main', kind: 'lifecycle', status: 'info', summary: 'one', detail: 'd1' })
  const b = feed.record({ owner: 'ticket-1', kind: 'tool', status: 'completed', summary: 'two' })
  const c = feed.record({ owner: 'ticket-2', kind: 'file', status: 'completed', summary: 'three', detail: 'd3' })

  const page1 = feed.list({ afterSeq: 0, limit: 2 })
  assert.deepEqual(page1.map((x) => x.seq), [a.seq, b.seq])
  assert.equal(page1[0].hasDetail, true)
  assert.equal(page1[1].hasDetail, false)
  assert.equal('detail' in page1[0], false)

  const page2 = feed.list({ afterSeq: b.seq, limit: 10 })
  assert.deepEqual(page2.map((x) => x.seq), [c.seq])
})

test('src/host/activity.ts remains Provider-agnostic with zero Codex-specific fields', () => {
  const source = readFileSync(new URL('../src/host/activity.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /codex|app-server|outputDelta|patchUpdated|summaryTextDelta|item\/started|turnId|itemId|threadId|codexErrorInfo/i)
  const feed = new ActivityFeed()
  const entry = feed.record({
    owner: 'main',
    kind: 'lifecycle',
    status: 'started',
    summary: 'Check keys',
    stepKey: 'internal-key',
    detail: 'some detail',
  })
  const allowedKeys = new Set([
    'seq',
    'instanceId',
    'owner',
    'kind',
    'status',
    'summary',
    'startedAt',
    'endedAt',
    'durationMs',
    'hasDetail',
    'truncated',
    'detail',
  ])
  for (const obj of [entry, feed.detail(entry.seq)!]) {
    for (const k of Object.keys(obj)) {
      assert.ok(allowedKeys.has(k), `Unexpected field on ActivityEntry: ${k}`)
    }
  }
})

test('Host records lifecycle activities in memory with redaction, zero host_turns growth, and clears on restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-activity-host-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevKey = process.env.ACTIVITY_TEST_KEY
  process.env.ACTIVITY_TEST_KEY = 'super-secret-env-model-key-12345'
  t.after(() => {
    if (prevKey === undefined) delete process.env.ACTIVITY_TEST_KEY
    else process.env.ACTIVITY_TEST_KEY = prevKey
  })

  const h = new Host(
    {
      repoDir: dir,
      repository: 'org/demo',
      actor: 'me',
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'ACTIVITY_TEST_KEY',
      image: 'unused:fixture',
    },
    dir,
  )

  const { engine, db } = h.domain
  engine.receive(terminalTrigger('t1', 'Fix validation', 'me'))
  engine.evaluateDue()
  const accepted = engine.decide('t1', {
    kind: 'accept',
    title: 'Fix validation',
    scope: 'Validate inputs',
    reason: 'explicit',
    evalId: engine.candidate('t1')!.evalId,
  })
  const ticketId = accepted.ticketId!

  // Simulate deterministic RPC overload to exercise fault + retry backoff lifecycle activities
  Object.assign(h, {
    session: async () => ({
      session: {
        startTurn: async () => {
          throw new RpcError('turn/start', {
            code: -32001,
            message: 'server overloaded with key=super-secret-env-model-key-12345',
          })
        },
      },
    }),
  })
  await h.tick()

  const turnsBeforeQuery = Number(db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)
  const list = h.activity.list({ owner: ticketId })
  assert.ok(list.length >= 2)
  assert.ok(list.some((item) => item.kind === 'error' && item.status === 'failed'))
  assert.ok(list.some((item) => item.summary.includes('Retry scheduled')))
  assert.doesNotMatch(JSON.stringify(list), /super-secret-env-model-key-12345/)
  const firstInstanceId = h.activity.instanceId
  const turnsAfterQuery = Number(db.prepare('SELECT COUNT(*) AS n FROM host_turns').get()!.n)
  assert.equal(turnsAfterQuery, turnsBeforeQuery)
  await h.close()

  // Reconstructing Host on the same dir clears memory ActivityFeed while keeping SQLite domain data
  const restarted = new Host(
    {
      repoDir: dir,
      repository: 'org/demo',
      actor: 'me',
      provider: 'openai',
      codex: '/unused',
      modelKeyEnv: 'ACTIVITY_TEST_KEY',
      image: 'unused:fixture',
    },
    dir,
  )
  t.after(() => restarted.close())
  assert.notEqual(restarted.activity.instanceId, firstInstanceId)
  assert.equal(restarted.activity.latestSeq(), 0)
  assert.deepEqual(restarted.activity.list(), [])
  assert.ok(restarted.domain.store.tickets.get(ticketId))
})
