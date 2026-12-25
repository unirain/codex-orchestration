import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RoleHandlers, DESIGN_INSTRUCTIONS } from '../src/host/tools.ts'
import { DESIGN_ADAPTER_MAPPING } from '../src/host/deliverable-orchestrator.ts'
import type { InitiativeFsViolation } from '../src/host/initiative-fs.ts'
import type { ToolContext } from '../src/codex/session.ts'
import { domainFixture } from './support/domain.ts'

function designCaller(tool: string, callId = tool, initiativeId = 'init-live-ux'): ToolContext {
  return {
    role: 'design',
    threadId: 'thread-design',
    turnId: 'turn-1',
    assignmentId: 'asg-1',
    tool,
    callId,
    initiativeId,
  }
}

function verifierCheckCaller(tool: string, callId = tool): ToolContext {
  return {
    role: 'verifier-check',
    threadId: 'thread-vc',
    turnId: 'turn-vc-1',
    assignmentId: 'asg-vc-1',
    tool,
    callId,
    ticketId: 'ticket-1',
  }
}

test('benign ENOENT / invalid-query read errors return structured NOT_FOUND / INVALID_ARGUMENT without throwing or recording security violations', async (t) => {
  const f = domainFixture()
  const repoDir = mkdtempSync(join(tmpdir(), 'fix-live-ux-repo-'))
  t.after(() => {
    f.close()
    rmSync(repoDir, { recursive: true, force: true })
  })

  mkdirSync(join(repoDir, 'apps', 'api'), { recursive: true })
  writeFileSync(join(repoDir, 'apps', 'api', 'index.ts'), 'export const health = true\n', 'utf8')
  writeFileSync(join(repoDir, '.env'), 'SECRET=topsecret\n', 'utf8')

  const violations: InitiativeFsViolation[] = []
  const handlers = new RoleHandlers(f.d, {
    valid: () => true,
    runTest: async () => {
      throw new Error('unexpected test')
    },
    deliver: async () => {
      throw new Error('unexpected deliver')
    },
    mayReportReady: async () => false,
    pause: () => {},
    designContext: (initiativeId) => ({
      initiativeId,
      slug: 'health-summary',
      repoDir,
      stage: 'discovery',
      secrets: ['topsecret'],
    }),
    onDesignViolation: (_id, v) => {
      violations.push(v)
    },
    verifierCheckContext: () => ({
      ticketId: 'ticket-1',
      initiativeId: 'init-live-ux',
      worktreeDir: repoDir,
      targetBaseRef: 'HEAD',
      secrets: ['topsecret'],
    }),
  })

  // 1. Missing file on initiative_read_file (exact dogfooding reproduction: src/host/runtime.ts missing in AIHOT)
  const readMissing = (await handlers.call(designCaller('initiative_read_file', 'c-read-missing'), {
    path: 'src/host/runtime.ts',
    offset: 2880,
    limit: 30,
  })) as Record<string, unknown>
  assert.equal(readMissing.ok, false)
  assert.equal(readMissing.code, 'NOT_FOUND')
  assert.match(String(readMissing.reason ?? ''), /src\/host\/runtime\.ts/)
  assert.equal(violations.length, 0, 'ENOENT must not trigger security violation')

  // 2. Missing subPath on initiative_list_files
  const listMissing = (await handlers.call(designCaller('initiative_list_files', 'c-list-missing'), {
    subPath: 'src/host',
  })) as Record<string, unknown>
  assert.equal(listMissing.ok, false)
  assert.equal(listMissing.code, 'NOT_FOUND')
  assert.equal(violations.length, 0)

  // 3. Missing subPath on initiative_search
  const searchMissing = (await handlers.call(designCaller('initiative_search', 'c-search-missing'), {
    query: 'health',
    subPath: 'src/host',
  })) as Record<string, unknown>
  assert.equal(searchMissing.ok, false)
  assert.equal(searchMissing.code, 'NOT_FOUND')
  assert.equal(violations.length, 0)

  // 4. Invalid regex / invalid glob on initiative_search / initiative_list_files
  const badRegex = (await handlers.call(designCaller('initiative_search', 'c-bad-regex'), {
    query: '[unclosed',
    regex: true,
  })) as Record<string, unknown>
  assert.equal(badRegex.ok, false)
  assert.equal(badRegex.code, 'INVALID_ARGUMENT')
  assert.equal(violations.length, 0)

  // 5. verifier-check reading a missing file must also return NOT_FOUND cleanly instead of throwing
  const vcReadMissing = (await handlers.call(verifierCheckCaller('initiative_read_file', 'c-vc-missing'), {
    path: 'does/not/exist.ts',
  })) as Record<string, unknown>
  assert.equal(vcReadMissing.ok, false)
  assert.equal(vcReadMissing.code, 'NOT_FOUND')

  // 6. Security boundary remains intact: reading .env still triggers SENSITIVE_PATH violation
  const envRead = (await handlers.call(designCaller('initiative_read_file', 'c-env'), {
    path: '.env',
  })) as Record<string, unknown>
  assert.equal(envRead.ok, false)
  assert.equal(envRead.blocked, true)
  assert.equal(envRead.code, 'SENSITIVE_PATH')
  assert.equal(violations.length, 1)
  assert.equal(violations[0].code, 'SENSITIVE_PATH')
})

test('DESIGN_ADAPTER_MAPPING suppresses CLI "reply Approve" phrasing and DESIGN_INSTRUCTIONS guides focused exploration', () => {
  assert.match(
    DESIGN_ADAPTER_MAPPING,
    /never instruct.*Approve|do not ask.*reply.*Approve/i,
    'DESIGN_ADAPTER_MAPPING must explicitly forbid asking the user to reply "Approve" in chat',
  )
  assert.match(
    DESIGN_ADAPTER_MAPPING,
    /Documents panel|Workbench/i,
    'DESIGN_ADAPTER_MAPPING must direct human approval to Workbench UI controls',
  )
  assert.match(
    DESIGN_INSTRUCTIONS,
    /current stage|NOT_FOUND/i,
    'DESIGN_INSTRUCTIONS should remind Design to load current-stage skills and avoid probing NOT_FOUND paths repeatedly',
  )
})
