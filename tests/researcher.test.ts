import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import {
  MAX_RESEARCHER_CONCURRENCY,
  MAX_RESEARCHER_EVIDENCE_BYTES,
  normalizeResearchEvidence,
  ResearcherScheduler,
  type ResearchContainerProvider,
  type ResearcherLlmProvider,
} from '../src/host/researcher.ts'

test('ResearcherScheduler enforces max-2 independent concurrency and cleans up containers & sessions', async () => {
  let active = 0
  let maxActive = 0
  let closedContainers = 0
  let closedSessions = 0
  let seq = 0

  const containerProvider: ResearchContainerProvider = {
    open: async () => ({
      available: true,
      container: {
        execReadonly: async (cmd) => ({
          exitCode: 0,
          stdout: `ran ${cmd} with secret sk-researcher-secret-123456`,
          stderr: '',
          truncated: false,
        }),
        close: () => {
          closedContainers++
        },
      },
    }),
  }

  const llmProvider: ResearcherLlmProvider = {
    openSession: async ({ mode, execReadonly }) => {
      assert.equal(mode, 'container')
      assert.ok(execReadonly)
      const cmdOut = await execReadonly('rg foo src/')
      assert.equal(cmdOut.stdout.includes('sk-researcher-secret-123456'), false)
      assert.ok(cmdOut.stdout.includes('[REDACTED]'))
      return {
        threadId: `res-th-${++seq}`,
        model: 'gpt-5.4-researcher',
        runTurn: async () => {
          active++
          maxActive = Math.max(maxActive, active)
          await delay(35)
          active--
          return {
            status: 'completed',
            submission: {
              summary: 'Located foo implementation',
              findings: [
                {
                  claim: 'foo is defined in src/foo.ts',
                  citations: [{ file: 'src/foo.ts', line: 42, endLine: 50, snippet: 'export function foo() {}' }],
                },
              ],
              openQuestions: [],
              whatWasNotChecked: 'Generated build files',
            },
          }
        },
        close: () => {
          closedSessions++
        },
      }
    },
  }

  const scheduler = new ResearcherScheduler({
    repoDir: '/tmp/repo',
    llmProvider,
    containerProvider,
    secrets: () => ['sk-researcher-secret-123456'],
  })

  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      scheduler.runResearch({
        initiativeId: 'init-1',
        question: `Find symbol ${i}`,
        paths: ['src/'],
      }),
    ),
  )

  assert.equal(results.every((r) => r.ok && r.mode === 'container' && !r.degraded), true)
  assert.equal(maxActive, MAX_RESEARCHER_CONCURRENCY)
  assert.equal(scheduler.activeCount(), 0)
  assert.equal(scheduler.queuedCount(), 0)
  assert.equal(closedContainers, 5)
  assert.equal(closedSessions, 5)
})

test('ResearcherScheduler gracefully degrades to host_readonly on DOCKER_UNAVAILABLE or 256 MiB / 20,000 file cap exceeded', async () => {
  const validSubmission = {
    summary: 'Host read-only findings',
    findings: [{ claim: 'Router lives in src/host/runtime.ts', citations: ['src/host/runtime.ts:120-135'] }],
    openQuestions: [],
    whatWasNotChecked: 'Container-only static analysis tools',
  }

  // 1. Docker unavailable error thrown by container provider -> graceful host_readonly fallback
  const dockerDownScheduler = new ResearcherScheduler({
    repoDir: '/tmp/repo',
    containerProvider: {
      open: async () => {
        throw Object.assign(new Error('DOCKER_UNAVAILABLE: daemon not running'), { code: 'DOCKER_UNAVAILABLE' })
      },
    },
    llmProvider: {
      openSession: async ({ mode, degraded, degradeReason, execReadonly }) => {
        assert.equal(mode, 'host_readonly')
        assert.equal(degraded, true)
        assert.equal(degradeReason, 'DOCKER_UNAVAILABLE')
        assert.equal(execReadonly, undefined)
        return {
          threadId: 'res-fallback-1',
          runTurn: async () => ({ status: 'completed', submission: validSubmission }),
          close: () => {},
        }
      },
    },
  })

  const resDockerDown = await dockerDownScheduler.runResearch({
    initiativeId: 'init-1',
    question: 'Where is the router?',
  })
  assert.equal(resDockerDown.ok, true)
  assert.equal(resDockerDown.mode, 'host_readonly')
  assert.equal(resDockerDown.degraded, true)
  assert.equal(resDockerDown.degradeReason, 'DOCKER_UNAVAILABLE')
  assert.equal(resDockerDown.evidence?.findings[0].citations[0].file, 'src/host/runtime.ts')
  assert.equal(resDockerDown.evidence?.findings[0].citations[0].line, 120)
  assert.equal(resDockerDown.evidence?.findings[0].citations[0].endLine, 135)

  // 2. Repo copy cap exceeded (> 256 MiB / 20,000 files) -> graceful host_readonly fallback
  const capExceededScheduler = new ResearcherScheduler({
    repoDir: '/tmp/huge-repo',
    containerProvider: {
      open: async () => ({
        available: false,
        reason: 'REPO_COPY_LIMIT_EXCEEDED',
        detail: 'Repository copy exceeded 256 MiB / 20,000 file limit',
      }),
    },
    llmProvider: {
      openSession: async ({ mode, degradeReason }) => {
        assert.equal(mode, 'host_readonly')
        assert.equal(degradeReason, 'REPO_COPY_LIMIT_EXCEEDED')
        return {
          threadId: 'res-fallback-2',
          runTurn: async () => ({ status: 'completed', rawText: '```json\n' + JSON.stringify(validSubmission) + '\n```' }),
          close: () => {},
        }
      },
    },
  })

  const resCap = await capExceededScheduler.runResearch({
    initiativeId: 'init-1',
    question: 'Inspect large repo',
  })
  assert.equal(resCap.ok, true)
  assert.equal(resCap.mode, 'host_readonly')
  assert.equal(resCap.degraded, true)
  assert.equal(resCap.degradeReason, 'REPO_COPY_LIMIT_EXCEEDED')
})

test('ResearcherScheduler enforces 5m timeout and max 1 format-repair retry (infra_error on failure)', async () => {
  // 1. Attempt 1 malformed -> format_repair succeeds
  const attempts1: string[] = []
  const repairSuccess = new ResearcherScheduler({
    repoDir: '/tmp/repo',
    llmProvider: {
      openSession: async () => ({
        threadId: 'res-repair-ok',
        runTurn: async (_prompt, attempt) => {
          attempts1.push(attempt)
          if (attempt === 'initial') {
            return { status: 'completed', rawText: 'not valid json at all' }
          }
          return {
            status: 'completed',
            submission: {
              summary: 'Repaired structured summary',
              findings: [{ claim: 'Confirmed export', citations: [{ file: 'src/a.ts', line: 7 }] }],
              whatWasNotChecked: '',
            },
          }
        },
        close: () => {},
      }),
    },
  })
  const rOk = await repairSuccess.runResearch({ initiativeId: 'init-1', question: 'Check export' })
  assert.equal(rOk.ok, true)
  assert.equal(rOk.status, 'completed')
  assert.deepEqual(attempts1, ['initial', 'format_repair'])

  // 2. Attempt 1 + Repair 1 both malformed -> infra_error (never attempts a 3rd turn!)
  const attempts2: string[] = []
  const repairFail = new ResearcherScheduler({
    repoDir: '/tmp/repo',
    llmProvider: {
      openSession: async () => ({
        threadId: 'res-repair-fail',
        runTurn: async (_prompt, attempt) => {
          attempts2.push(attempt)
          return { status: 'completed', submission: { summary: 'missing findings array' } }
        },
        close: () => {},
      }),
    },
  })
  const rFail = await repairFail.runResearch({ initiativeId: 'init-1', question: 'Check export' })
  assert.equal(rFail.ok, false)
  assert.equal(rFail.status, 'infra_error')
  assert.equal(rFail.evidence, null)
  assert.deepEqual(attempts2, ['initial', 'format_repair'])

  // 3. Timeout -> infra_error and cleans up container + session
  let containerClosed = false
  let sessionClosed = false
  const timedOut = new ResearcherScheduler({
    repoDir: '/tmp/repo',
    timeoutMs: 40,
    containerProvider: {
      open: async () => ({
        available: true,
        container: {
          execReadonly: async () => ({ exitCode: 0, stdout: '', stderr: '', truncated: false }),
          close: () => {
            containerClosed = true
          },
        },
      }),
    },
    llmProvider: {
      openSession: async () => ({
        threadId: 'res-timeout',
        runTurn: async () => {
          await delay(200)
          return { status: 'completed' }
        },
        close: () => {
          sessionClosed = true
        },
      }),
    },
  })
  const rTo = await timedOut.runResearch({ initiativeId: 'init-1', question: 'Slow query' })
  assert.equal(rTo.ok, false)
  assert.equal(rTo.status, 'infra_error')
  assert.match(rTo.error ?? '', /timed out/i)
  assert.equal(containerClosed, true)
  assert.equal(sessionClosed, true)
})

test('normalizeResearchEvidence strips sensitive citations, redacts secrets, and enforces strict <= 32 KiB cap', () => {
  const secret = 'sk-evidence-secret-leak-778899'
  const hugeFindings = Array.from({ length: 120 }, (_, i) => ({
    claim: `Finding #${i}: module ${i} references token ${secret} and ghp_abcd1234567890efgh ` + 'x'.repeat(250),
    citations: [
      {
        file: `src/mod-${i}.ts`,
        line: i + 1,
        snippet: `const token = "${secret}"; ` + 'y'.repeat(200),
      },
      {
        file: '.env.local',
        line: 1,
      },
    ],
  }))

  const normalized = normalizeResearchEvidence(
    {
      summary: `Evidence summary with ${secret}`,
      findings: [
        { claim: 'Injected sensitive-only finding', citations: [{ file: '.git/config', line: 3 }, { file: 'certs/tls.key', line: 1 }] },
        ...hugeFindings,
      ],
      openQuestions: ['Question with Authorization: Bearer secret-bearer-token-999'],
      whatWasNotChecked: 'Nothing skipped',
    },
    { secrets: [secret] },
  )

  assert.equal(normalized.ok, true)
  if (!normalized.ok) return
  assert.equal(normalized.evidence.truncated, true)
  assert.ok(normalized.bytes <= MAX_RESEARCHER_EVIDENCE_BYTES, `Expected <= 32768 bytes, got ${normalized.bytes}`)
  const serialized = JSON.stringify(normalized.evidence)
  assert.equal(Buffer.byteLength(serialized, 'utf8'), normalized.bytes)
  assert.equal(serialized.includes(secret), false)
  assert.equal(serialized.includes('ghp_abcd1234567890efgh'), false)
  assert.equal(serialized.includes('secret-bearer-token-999'), false)
  assert.equal(serialized.includes('.env.local'), false)
  assert.equal(serialized.includes('.git/config'), false)
  assert.equal(serialized.includes('tls.key'), false)
  assert.ok(normalized.evidence.droppedSensitiveCitations >= 122)

  // Multi-byte UTF-8 CJK oversized summary is trimmed safely without broken surrogate/bytes and stays <= 32 KiB
  const cjkRes = normalizeResearchEvidence({
    summary: '中文安全截断测试🚀'.repeat(4000),
    findings: [],
    whatWasNotChecked: '',
  })
  assert.equal(cjkRes.ok, true)
  if (cjkRes.ok) {
    assert.equal(cjkRes.evidence.truncated, true)
    assert.ok(cjkRes.bytes <= MAX_RESEARCHER_EVIDENCE_BYTES)
    assert.equal(cjkRes.evidence.summary.includes('\uFFFD'), false)
  }
})
