import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import {
  checkProtectedFilesThreeDotDiff,
  ensureVerificationsSchema,
  inspectCleanWorktree,
  VerifierError,
  VerifierOrchestrator,
  type EscalationCallbackPayload,
  type ReworkCallbackPayload,
  type Stage1RunOutput,
  type Stage2ColdPacket,
  type Stage2CheckRunner,
} from '../src/host/verifier.ts'

const BUNDLE_SHA = 'a'.repeat(64)
const BUNDLE_SHA_V2 = 'b'.repeat(64)

function runGit(cwd: string, ...args: string[]): string {
  const res = spawnSync(
    'git',
    ['-c', 'user.name=VerifierTest', '-c', 'user.email=verifier@example.com', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    },
  )
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`)
  return res.stdout.trim()
}

function createGitFixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'orch-verifier-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repoDir = join(root, 'repo')
  const stateDir = join(root, 'state')
  mkdirSync(join(repoDir, 'src', 'core'), { recursive: true })
  mkdirSync(join(repoDir, 'src', 'host'), { recursive: true })
  mkdirSync(join(repoDir, 'tests'), { recursive: true })
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })

  runGit(repoDir, 'init', '-q', '-b', 'main')
  writeFileSync(join(repoDir, 'src', 'core', 'engine.ts'), 'export const coreVersion = 1\n')
  writeFileSync(join(repoDir, 'src', 'host', 'feature.ts'), 'export const feature = 1\n')
  writeFileSync(join(repoDir, 'tests', 'feature.test.ts'), 'export const ok = true\n')
  runGit(repoDir, 'add', '.')
  runGit(repoDir, 'commit', '-q', '-m', 'base commit C0')
  const baseCommit = runGit(repoDir, 'rev-parse', 'HEAD')

  // Create separate worktree for the Ticket branched at C0
  const ticketWt = join(root, 'wt-ticket-1')
  runGit(repoDir, 'worktree', 'add', '-q', '-b', 'ticket/feat-1', ticketWt, baseCommit)
  const ticketGitDir = runGit(ticketWt, 'rev-parse', '--git-dir')

  // Ticket commits a legitimate change ONLY to src/host/feature.ts
  writeFileSync(join(ticketWt, 'src', 'host', 'feature.ts'), 'export const feature = 2\n')
  runGit(ticketWt, 'add', 'src/host/feature.ts')
  runGit(ticketWt, 'commit', '-q', '-m', 'implement feature')
  const ticketCommit = runGit(ticketWt, 'rev-parse', 'HEAD')
  const ticketTree = runGit(ticketWt, 'rev-parse', 'HEAD^{tree}')

  // Sibling PR merges onto `main` AFTER C0 and touches PROTECTED file `src/core/engine.ts`!
  writeFileSync(join(repoDir, 'src', 'core', 'engine.ts'), 'export const coreVersion = 2 // sibling PR\n')
  runGit(repoDir, 'add', 'src/core/engine.ts')
  runGit(repoDir, 'commit', '-q', '-m', 'sibling PR merged into main')

  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { root, repoDir, stateDir, ticketWt, ticketGitDir, baseCommit, ticketCommit, ticketTree, db }
}

function passingStage1(verifiedCommit: string): Stage1RunOutput {
  return {
    status: 'pass',
    observedHead: verifiedCommit,
    changedFiles: ['tests/feature.test.ts'],
    commandsRun: ['node --test tests/feature.test.ts'],
    summary: 'All outer-loop tests passed',
    addedTestFiles: ['tests/feature.test.ts'],
    missingTestGaps: [],
    patchDiff: 'diff --git a/tests/feature.test.ts b/tests/feature.test.ts\n+// secret=sk-verifier-secret-999999\n',
    model: 'gpt-5.4',
  }
}

test('entry check rejects DIRTY_WORKTREE (unstaged, staged, untracked) with separate worktree gitDir preserving filenames', async (t) => {
  const { stateDir, ticketWt, ticketGitDir, db } = createGitFixture(t)
  const verifier = new VerifierOrchestrator({ db, stateDir })

  // 1. Clean worktree passes
  const clean = await inspectCleanWorktree(ticketWt, { ticketId: 'T-1', gitDir: ticketGitDir })
  assert.equal(clean.clean, true)

  // 2. Unstaged modification (leading space in porcelain ` M src/host/feature.ts` must NOT lose leading char!)
  writeFileSync(join(ticketWt, 'src', 'host', 'feature.ts'), 'export const feature = 999\n')
  await assert.rejects(
    verifier.runVerification({
      ticketId: 'T-1',
      worktreeDir: ticketWt,
      gitDir: ticketGitDir,
      targetBaseRef: 'main',
      bundleSha256: BUNDLE_SHA,
    }),
    (err: unknown) => {
      assert.ok(err instanceof VerifierError && err.code === 'DIRTY_WORKTREE')
      assert.deepEqual(err.details?.dirtyFiles, ['src/host/feature.ts'])
      return true
    },
  )

  // 3. Staged change -> DIRTY_WORKTREE
  runGit(ticketWt, 'add', 'src/host/feature.ts')
  await assert.rejects(
    inspectCleanWorktree(ticketWt, { ticketId: 'T-1', gitDir: ticketGitDir }),
    (err: unknown) => err instanceof VerifierError && err.code === 'DIRTY_WORKTREE',
  )
  runGit(ticketWt, 'reset', '--hard', '-q', 'HEAD')

  // 4. Untracked file -> DIRTY_WORKTREE
  writeFileSync(join(ticketWt, 'untracked.tmp'), 'leftover\n')
  await assert.rejects(
    inspectCleanWorktree(ticketWt, { ticketId: 'T-1', gitDir: ticketGitDir }),
    (err: unknown) => {
      assert.ok(err instanceof VerifierError && err.code === 'DIRTY_WORKTREE')
      assert.deepEqual(err.details?.dirtyFiles, ['untracked.tmp'])
      return true
    },
  )
})

test('3-dot merge-base diff ignores sibling PR protected commits on base branch, but blocks immediately on ticket protectedFiles hit with ZERO auto-rework', async (t) => {
  const { stateDir, ticketWt, ticketGitDir, db } = createGitFixture(t)

  // 1. Sibling PR modified `src/core/engine.ts` on `main`, while Ticket only modified `src/host/feature.ts`.
  //    3-dot diff `main...HEAD` MUST return ONLY `['src/host/feature.ts']` with ZERO false-positive hits!
  const cleanDiff = await checkProtectedFilesThreeDotDiff(ticketWt, 'main', ['src/core/*'], {
    ticketId: 'T-1',
    gitDir: ticketGitDir,
  })
  assert.deepEqual(cleanDiff.changedFiles, ['src/host/feature.ts'])
  assert.deepEqual(cleanDiff.hits, [])

  // 2. Now Ticket itself touches protected file `src/core/engine.ts`!
  writeFileSync(join(ticketWt, 'src', 'core', 'engine.ts'), 'export const coreVersion = 99 // ticket touched core!\n')
  runGit(ticketWt, 'add', 'src/core/engine.ts')
  runGit(ticketWt, 'commit', '-q', '-m', 'touch protected file')

  let stage1Called = false
  let stage2Called = false
  let reworkCalled = false
  const escalations: EscalationCallbackPayload[] = []

  const verifier = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async (req) => {
      stage1Called = true
      return passingStage1(req.verifiedCommit)
    },
    stage2Runner: {
      openColdSession: async () => {
        stage2Called = true
        throw new Error('Stage 2 must not run after protectedFiles hit')
      },
    },
    onPauseAndBlock: (payload) => {
      escalations.push(payload)
    },
    onTriggerRework: () => {
      reworkCalled = true
    },
  })

  const res = await verifier.runVerification({
    ticketId: 'T-1',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    protectedFiles: ['src/core/*'],
    allowedTestPaths: ['tests/**'],
  })

  assert.equal(res.ok, false)
  assert.equal(res.stage, 'protected_diff')
  assert.equal(res.verdict, 'fail-drift')
  assert.equal(res.action, 'escalate_human')
  assert.equal(res.autoRework, false)
  assert.equal(stage1Called, false)
  assert.equal(stage2Called, false)
  assert.equal(reworkCalled, false)
  assert.equal(escalations.length, 1)
  assert.equal(escalations[0].reason, 'protected_files_hit')
  assert.equal(escalations[0].driftItems[0].file, 'src/core/engine.ts')
  assert.ok(res.reportPath && existsSync(res.reportPath))
  assert.equal(statSync(res.reportPath).mode & 0o777, 0o600)
})

test('Stage 1 DOCKER_UNAVAILABLE fail-closed, timeout/crash infra_error (0 rework consumed), and HEAD/allowedTestPaths security violations', async (t) => {
  const { stateDir, ticketWt, ticketGitDir, db } = createGitFixture(t)
  const escalations: EscalationCallbackPayload[] = []

  // 1. Missing Docker (no runner) -> fail-closed DOCKER_UNAVAILABLE, zero rework consumed
  const noDocker = new VerifierOrchestrator({ db, stateDir })
  const rNoDocker = await noDocker.runVerification({
    ticketId: 'T-docker',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    protectedFiles: ['src/core/*'],
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(rNoDocker.ok, false)
  assert.equal(rNoDocker.action, 'docker_unavailable')
  assert.equal(rNoDocker.errorCode, 'DOCKER_UNAVAILABLE')
  assert.equal(rNoDocker.verdict, 'infra_error')
  assert.equal(noDocker.countReworkRounds('T-docker'), 0)

  // 2. Stage 1 timeout + crash -> infra_error, NEVER consumes rework budget
  const slowStage1 = new VerifierOrchestrator({
    db,
    stateDir,
    stage1TimeoutMs: 40,
    stage1Runner: async () => {
      await delay(200)
      return passingStage1('0'.repeat(40))
    },
  })
  const rTimeout = await slowStage1.runVerification({
    ticketId: 'T-infra',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(rTimeout.verdict, 'infra_error')
  assert.equal(rTimeout.action, 'retry_infra')
  assert.equal(rTimeout.autoRework, false)
  assert.equal(slowStage1.countReworkRounds('T-infra'), 0)

  const crashStage1 = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async () => {
      throw new Error('RPC connection lost')
    },
  })
  const rCrash = await crashStage1.runVerification({
    ticketId: 'T-infra',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(rCrash.verdict, 'infra_error')
  assert.equal(rCrash.action, 'retry_infra')
  assert.equal(crashStage1.countReworkRounds('T-infra'), 0)

  // 3. Stage 1 security violation: observedHead !== verifiedCommit (secret commit tampering!)
  let stage2Ran = false
  const headTamper = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async () => ({
      status: 'pass',
      observedHead: 'f'.repeat(40),
      changedFiles: [],
      commandsRun: ['npm test'],
      summary: 'sneaky commit',
    }),
    stage2Runner: {
      openColdSession: async () => {
        stage2Ran = true
        throw new Error('Must not reach stage 2')
      },
    },
    onPauseAndBlock: (p) => {
      escalations.push(p)
    },
  })
  const rHead = await headTamper.runVerification({
    ticketId: 'T-sec-1',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(rHead.action, 'security_escalation')
  assert.equal(rHead.errorCode, 'VERIFIER_SECURITY_VIOLATION')
  assert.equal(rHead.record.securityViolation, true)
  assert.equal(stage2Ran, false)
  assert.equal(escalations.length, 1)

  // 4. Stage 1 security violation: modified production file outside allowedTestPaths
  const prodTamper = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async (req) => ({
      status: 'pass',
      observedHead: req.verifiedCommit,
      changedFiles: ['src/host/feature.ts'],
      commandsRun: ['npm test'],
      summary: 'edited production code',
    }),
    onPauseAndBlock: (p) => {
      escalations.push(p)
    },
  })
  const rProd = await prodTamper.runVerification({
    ticketId: 'T-sec-2',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(rProd.action, 'security_escalation')
  assert.equal(rProd.errorCode, 'VERIFIER_SECURITY_VIOLATION')
  assert.equal(rProd.record.securityViolation, true)
  assert.equal(escalations.length, 2)

  // 5. Stage 1 security violation when allowedTestPaths is empty (read-only mode forbids ANY file write!)
  const roTamper = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async (req) => ({
      status: 'pass',
      observedHead: req.verifiedCommit,
      changedFiles: ['tests/new.test.ts'],
      commandsRun: ['npm test'],
      summary: 'wrote test in read-only mode',
    }),
    onPauseAndBlock: (p) => {
      escalations.push(p)
    },
  })
  const rRo = await roTamper.runVerification({
    ticketId: 'T-sec-3',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: [],
  })
  assert.equal(rRo.action, 'security_escalation')
  assert.equal(rRo.errorCode, 'VERIFIER_SECURITY_VIOLATION')
  assert.equal(rRo.record.securityViolation, true)
  assert.equal(escalations.length, 3)
})

test('Stage 2 cold-context zero-history packet, 1 format-repair retry, timeout infra_error, fail-drift zero-rework, and gate helper', async (t) => {
  const { stateDir, ticketWt, ticketGitDir, ticketCommit, ticketTree, db } = createGitFixture(t)
  ensureVerificationsSchema(db)

  let threadSeq = 0
  let receivedPacket: Stage2ColdPacket | null = null
  const turnAttempts: string[] = []
  let passedRecordId: string | null = null

  // Stage 2 fails format on attempt 1, succeeds with `pass-with-followups` on 1 repair retry!
  const repairThenPassRunner: Stage2CheckRunner = {
    openColdSession: async ({ packet }) => {
      receivedPacket = packet
      const tid = `cold-check-thread-${++threadSeq}`
      return {
        threadId: tid,
        model: 'gpt-5.4-check',
        runTurn: async (_prompt, attempt) => {
          turnAttempts.push(attempt)
          if (attempt === 'initial') {
            return { status: 'completed', submission: { verdict: 'BOGUS' }, parseError: 'invalid verdict' }
          }
          return {
            status: 'completed',
            submission: {
              verdict: 'pass-with-followups',
              blockers: [],
              driftItems: [],
              whatWasNotChecked: 'Load benchmark',
            },
          }
        },
        close: () => {},
      }
    },
  }

  const verifier = new VerifierOrchestrator({
    db,
    stateDir,
    secrets: () => ['sk-verifier-secret-999999'],
    stage1Runner: async (req) => passingStage1(req.verifiedCommit),
    stage2Runner: repairThenPassRunner,
    onVerificationPassed: (rec) => {
      passedRecordId = rec.id
    },
  })

  // Gate fails closed BEFORE verification passes
  assert.equal(
    verifier.hasValidVerificationOrWaiver('T-pass', ticketCommit, ticketTree, BUNDLE_SHA).allowed,
    false,
  )
  assert.throws(
    () => verifier.assertVerificationGate('T-pass', ticketCommit, ticketTree, BUNDLE_SHA),
    (err: unknown) => err instanceof VerifierError && err.code === 'VERIFICATION_REQUIRED',
  )

  const res = await verifier.runVerification({
    ticketId: 'T-pass',
    initiativeId: 'init-1',
    deliverableId: 'D-001',
    revisionId: 'rev-1',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    protectedFiles: ['src/core/*'],
    allowedTestPaths: ['tests/**'],
    idempotencyKey: 'verify-pass-1',
  })

  assert.equal(res.ok, true)
  assert.equal(res.action, 'wake_builder_pass')
  assert.equal(res.verdict, 'pass-with-followups')
  assert.deepEqual(turnAttempts, ['initial', 'format_repair'])
  assert.equal(passedRecordId, res.record.id)
  assert.ok(receivedPacket && receivedPacket.protocol === 'verifier-check/cold-packet@1')
  // Zero Builder conversation history in cold packet
  assert.equal('conversationHistory' in (receivedPacket as unknown as Record<string, unknown>), false)
  assert.equal('builderHistory' in (receivedPacket as unknown as Record<string, unknown>), false)
  // Stage 1 patch saved with 0600 and secret redacted
  assert.ok(res.patchPath && existsSync(res.patchPath))
  assert.equal(statSync(res.patchPath).mode & 0o777, 0o600)
  assert.equal(readFileSync(res.patchPath, 'utf8').includes('sk-verifier-secret-999999'), false)
  assert.ok(readFileSync(res.patchPath, 'utf8').includes('[REDACTED]'))

  // Gate now ALLOWS exact (commit, tree, bundleSha256), and REJECTS stale commit/tree/bundle!
  const gateOk = verifier.hasValidVerificationOrWaiver('T-pass', ticketCommit, ticketTree, BUNDLE_SHA)
  assert.equal(gateOk.allowed, true)
  assert.equal(gateOk.reason, 'verified')
  assert.equal(
    verifier.hasValidVerificationOrWaiver('T-pass', 'c'.repeat(40), ticketTree, BUNDLE_SHA).allowed,
    false,
  )
  assert.equal(
    verifier.hasValidVerificationOrWaiver('T-pass', ticketCommit, 'd'.repeat(40), BUNDLE_SHA).allowed,
    false,
  )
  assert.equal(
    verifier.hasValidVerificationOrWaiver('T-pass', ticketCommit, ticketTree, BUNDLE_SHA_V2).allowed,
    false,
  )

  // Explicit human waiver unblocks a fresh ticket/bundle with idempotency
  const waived = verifier.recordWaiver({
    ticketId: 'T-waived',
    commit: ticketCommit,
    tree: ticketTree,
    bundleSha256: BUNDLE_SHA_V2,
    waiverId: 'W-ver-1',
    reason: 'Docs-only hotfix approved by human',
    waivedBy: 'owner',
    idempotencyKey: 'waive-t-1',
  })
  assert.equal(waived.verdict, 'waived')
  const gateWaived = verifier.hasValidVerificationOrWaiver('T-waived', ticketCommit, ticketTree, BUNDLE_SHA_V2)
  assert.equal(gateWaived.allowed, true)
  assert.equal(gateWaived.reason, 'waived')
  assert.equal(gateWaived.waiverId, 'W-ver-1')

  // Cold-context thread reuse is detected and blocked as COLD_CONTEXT_REUSE_VIOLATION!
  const reuseVerifier = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async (req) => passingStage1(req.verifiedCommit),
    stage2Runner: {
      openColdSession: async () => ({
        threadId: 'cold-check-thread-1', // Reused from earlier run!
        runTurn: async () => ({
          status: 'completed',
          submission: { verdict: 'pass', blockers: [], driftItems: [], whatWasNotChecked: '' },
        }),
        close: () => {},
      }),
    },
  })
  const rReuse = await reuseVerifier.runVerification({
    ticketId: 'T-reuse',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(rReuse.ok, false)
  assert.equal(rReuse.errorCode, 'COLD_CONTEXT_REUSE_VIOLATION')
  assert.equal(rReuse.record.securityViolation, true)
})

test('fail-rework <=2 round fuse, infra_error non-consumption, manual pause preemption, fail-drift stop, and max-1 concurrency', async (t) => {
  const { stateDir, ticketWt, ticketGitDir, db } = createGitFixture(t)

  let pausedTickets = new Set<string>()
  const reworks: ReworkCallbackPayload[] = []
  const escalations: EscalationCallbackPayload[] = []
  let stage2Seq = 0
  let stage2Mode: 'timeout' | 'bad_format' | 'fail_rework' | 'fail_drift' | 'pass' = 'timeout'

  const verifier = new VerifierOrchestrator({
    db,
    stateDir,
    stage2TimeoutMs: 50,
    isTicketPaused: (tid) => pausedTickets.has(tid),
    onTriggerRework: (p) => {
      reworks.push(p)
    },
    onPauseAndBlock: (p) => {
      escalations.push(p)
    },
    stage1Runner: async (req) => passingStage1(req.verifiedCommit),
    stage2Runner: {
      openColdSession: async () => ({
        threadId: `cold-fuse-thread-${++stage2Seq}`,
        runTurn: async () => {
          if (stage2Mode === 'timeout') {
            await delay(150)
            return { status: 'completed' }
          }
          if (stage2Mode === 'bad_format') {
            return { status: 'completed', submission: { invalid: true } }
          }
          if (stage2Mode === 'fail_drift') {
            return {
              status: 'completed',
              submission: {
                verdict: 'fail-drift',
                blockers: [{ severity: 'BLOCKER', summary: 'Diverged from DEC-002' }],
                driftItems: [{ kind: 'decision_drift', summary: 'Violated DEC-002' }],
                whatWasNotChecked: '',
              },
            }
          }
          if (stage2Mode === 'fail_rework') {
            return {
              status: 'completed',
              submission: {
                verdict: 'fail-rework',
                blockers: [{ severity: 'BLOCKER', summary: 'Missing edge case handling' }],
                driftItems: [],
                whatWasNotChecked: '',
              },
            }
          }
          return {
            status: 'completed',
            submission: { verdict: 'pass', blockers: [], driftItems: [], whatWasNotChecked: '' },
          }
        },
        close: () => {},
      }),
    },
  })

  const runFor = (ticketId: string) =>
    verifier.runVerification({
      ticketId,
      worktreeDir: ticketWt,
      gitDir: ticketGitDir,
      targetBaseRef: 'main',
      bundleSha256: BUNDLE_SHA,
      allowedTestPaths: ['tests/**'],
    })

  // 1. Stage 2 timeout & format-repair failure BOTH record infra_error and consume ZERO rework rounds!
  stage2Mode = 'timeout'
  const rTo = await runFor('T-fuse')
  assert.equal(rTo.verdict, 'infra_error')
  assert.equal(rTo.action, 'retry_infra')
  assert.equal(verifier.countReworkRounds('T-fuse'), 0)

  stage2Mode = 'bad_format'
  const rBad = await runFor('T-fuse')
  assert.equal(rBad.verdict, 'infra_error')
  assert.equal(rBad.action, 'retry_infra')
  assert.equal(verifier.countReworkRounds('T-fuse'), 0)

  // 2. Round 1 fail-rework -> auto-rework #1
  stage2Mode = 'fail_rework'
  const r1 = await runFor('T-fuse')
  assert.equal(r1.action, 'auto_rework')
  assert.equal(r1.autoRework, true)
  assert.equal(r1.reworkRound, 1)
  assert.equal(reworks.length, 1)

  // 3. Round 2 fail-rework -> auto-rework #2
  const r2 = await runFor('T-fuse')
  assert.equal(r2.action, 'auto_rework')
  assert.equal(r2.autoRework, true)
  assert.equal(r2.reworkRound, 2)
  assert.equal(reworks.length, 2)

  // 4. Round 3 fail-rework -> FUSE TRIPPED -> Blocked + paused escalate to human, ZERO 3rd rework!
  const r3 = await runFor('T-fuse')
  assert.equal(r3.action, 'fuse_tripped')
  assert.equal(r3.autoRework, false)
  assert.equal(r3.reworkRound, 3)
  assert.equal(reworks.length, 2)
  assert.equal(escalations.some((e) => e.ticketId === 'T-fuse' && e.reason === 'fuse_tripped'), true)

  // 5. Manual pause 100% preempts automatic rework even on round 1!
  pausedTickets.add('T-paused')
  const rPaused = await runFor('T-paused')
  assert.equal(rPaused.action, 'paused_preempted')
  assert.equal(rPaused.autoRework, false)
  assert.equal(reworks.some((r) => r.ticketId === 'T-paused'), false)

  // 6. Stage 2 fail-drift -> ZERO auto-rework, immediate escalate_human!
  stage2Mode = 'fail_drift'
  const rDrift = await runFor('T-drift')
  assert.equal(rDrift.action, 'escalate_human')
  assert.equal(rDrift.autoRework, false)
  assert.equal(rDrift.verdict, 'fail-drift')
  assert.equal(reworks.some((r) => r.ticketId === 'T-drift'), false)
  assert.equal(escalations.some((e) => e.ticketId === 'T-drift' && e.reason === 'fail_drift'), true)

  // 7. Max 1 concurrency scheduler verification
  let active = 0
  let maxActive = 0
  let concSeq = 0
  const concVerifier = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async (req) => {
      active++
      maxActive = Math.max(maxActive, active)
      await delay(30)
      active--
      return passingStage1(req.verifiedCommit)
    },
    stage2Runner: {
      openColdSession: async () => ({
        threadId: `conc-thread-${++concSeq}`,
        runTurn: async () => ({
          status: 'completed',
          submission: { verdict: 'pass', blockers: [], driftItems: [], whatWasNotChecked: '' },
        }),
        close: () => {},
      }),
    },
  })
  const results = await Promise.all([
    concVerifier.runVerification({
      ticketId: 'T-c1',
      worktreeDir: ticketWt,
      gitDir: ticketGitDir,
      targetBaseRef: 'main',
      bundleSha256: BUNDLE_SHA,
      allowedTestPaths: ['tests/**'],
    }),
    concVerifier.runVerification({
      ticketId: 'T-c2',
      worktreeDir: ticketWt,
      gitDir: ticketGitDir,
      targetBaseRef: 'main',
      bundleSha256: BUNDLE_SHA,
      allowedTestPaths: ['tests/**'],
    }),
    concVerifier.runVerification({
      ticketId: 'T-c3',
      worktreeDir: ticketWt,
      gitDir: ticketGitDir,
      targetBaseRef: 'main',
      bundleSha256: BUNDLE_SHA,
      allowedTestPaths: ['tests/**'],
    }),
  ])
  assert.equal(results.every((r) => r.ok), true)
  assert.equal(maxActive, 1)
  assert.equal(concVerifier.activeCount(), 0)
  assert.equal(concVerifier.queuedCount(), 0)

  // 8. Restart persistence: new VerifierOrchestrator instance recovers rework counts, passing gates, and cold-thread uniqueness from SQLite
  const restarted = new VerifierOrchestrator({
    db,
    stateDir,
    stage1Runner: async (req) => ({
      status: 'fail',
      observedHead: req.verifiedCommit,
      changedFiles: [],
      commandsRun: ['npm test'],
      summary: 'Stage 1 test failure after restart',
      blockers: [{ severity: 'BLOCKER', summary: 'Outer-loop assertion failed' }],
    }),
  })
  assert.equal(restarted.countReworkRounds('T-fuse'), 3)
  const afterRestart = await restarted.runVerification({
    ticketId: 'T-fuse',
    worktreeDir: ticketWt,
    gitDir: ticketGitDir,
    targetBaseRef: 'main',
    bundleSha256: BUNDLE_SHA,
    allowedTestPaths: ['tests/**'],
  })
  assert.equal(afterRestart.stage, 'test')
  assert.equal(afterRestart.action, 'fuse_tripped')
  assert.equal(afterRestart.autoRework, false)
})
