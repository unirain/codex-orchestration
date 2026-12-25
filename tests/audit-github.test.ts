import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GitHub, GitHubBranchError, type Remote } from '../src/host/github.ts'

test('AC-039/040 execute only the bound gh program, enforce login/repo/push permission, and ignore inherited personal OAuth variables', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'orch-gh-audit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const name=join(dir,'gh'),identity=join(dir,'identity.json')
  // The executable reads its isolated config and fails the test if personal credential variables are inherited.
  writeFileSync(name,`#!/usr/bin/env node
const fs=require('node:fs'), path=require('node:path')
if(process.env.GH_TOKEN||process.env.GITHUB_TOKEN||process.env.SSH_AUTH_SOCK)process.exit(44)
const s=JSON.parse(fs.readFileSync(path.join(process.env.GH_CONFIG_DIR,'identity.json')))
if(!s.login){process.stderr.write('HTTP 401');process.exit(1)}
const args=process.argv.slice(2)
if(args[3]==='user') console.log(JSON.stringify({login:s.login}))
else if(args[3]==='repos/org/repo')console.log(JSON.stringify({full_name:s.repo,permissions:{push:s.push}}))
else process.exit(45)
`,{mode:0o700})
  const adapter=new GitHub({repo:'org/repo',account:'dedicated-bot',configDir:dir,gh:name})
  assert.equal(adapter.env.GH_CONFIG_DIR,realpathSync(dir))
  for(const key of ['GH_TOKEN','GITHUB_TOKEN','SSH_AUTH_SOCK','GIT_CONFIG_COUNT'])assert.equal(adapter.env[key],undefined)
  const put=(login:string,push:boolean,repo='org/repo')=>writeFileSync(identity,JSON.stringify({login,push,repo}))
  put('dedicated-bot',true);await adapter.verify()
  put('personal',true);await assert.rejects(adapter.verify(),/identity mismatch/)
  put('dedicated-bot',false);await assert.rejects(adapter.verify(),/permission mismatch/)
  put('dedicated-bot',true,'org/other');await assert.rejects(adapter.verify(),/identity or push permission mismatch/)
  put('',true);await assert.rejects(adapter.verify(),/HTTP 401/)
})

test('AC-038 GitHub CLI headers carry a secondary rate limit delay into PR polling',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'orch-gh-header-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const executable=join(dir,'gh')
  writeFileSync(executable,`#!/usr/bin/env node
if(process.argv.includes('user')){console.log(JSON.stringify({login:'agent'}));process.exit(0)}
if(!process.argv.includes('--include'))process.exit(2)
process.stdout.write('HTTP/2.0 403 Forbidden\\r\\nretry-after: 120\\r\\n\\r\\n{}')
process.stderr.write('gh: forbidden (HTTP 403)')
process.exitCode=1
`,{mode:0o700})
  const adapter=new GitHub({repo:'org/repo',account:'agent',configDir:dir,gh:executable})
  await assert.rejects(adapter.read(3),(error:unknown)=>!!error && typeof error==='object' && 'delayMs' in error && error.delayMs===120000)
})

test('FR-015/IR-004/SEC-005 GitHub.createBranch creates refs/heads/{branch}, validates ref & baseCommit, handles BRANCH_ALREADY_EXISTS without overwriting, and keeps Remote.createBranch optional', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-gh-branch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const gh = join(dir, 'gh')
  const stateFile = join(dir, 'state.json')
  const callsFile = join(dir, 'calls.jsonl')

  writeFileSync(
    gh,
    `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path')
if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || process.env.SSH_AUTH_SOCK) process.exit(44)
const args = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n')
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'))
const save = () => fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state))
const endpoint = args[3]

if (endpoint === 'user') {
  console.log(JSON.stringify({ login: state.login }))
  process.exit(0)
}
if (endpoint === 'repos/org/repo') {
  console.log(JSON.stringify({ full_name: 'org/repo', permissions: { push: state.push } }))
  process.exit(0)
}
if (endpoint && endpoint.startsWith('repos/org/repo/git/ref/heads/')) {
  const branch = endpoint.slice('repos/org/repo/git/ref/heads/'.length).split('/').map(decodeURIComponent).join('/')
  if (state.raceHead404 && state.refs[branch]) {
    process.stderr.write('gh: Not Found (HTTP 404)')
    process.exit(1)
  }
  if (!state.refs[branch]) {
    process.stderr.write('gh: Not Found (HTTP 404)')
    process.exit(1)
  }
  console.log(JSON.stringify({ ref: 'refs/heads/' + branch, object: { sha: state.refs[branch] } }))
  process.exit(0)
}
if (endpoint === 'repos/org/repo/git/refs' && args.includes('POST')) {
  const fields = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-f') {
      const [k, ...rest] = args[i + 1].split('=')
      fields[k] = rest.join('=')
    }
  }
  const ref = fields.ref || ''
  const sha = fields.sha || ''
  const branch = ref.replace(/^refs\\/heads\\//, '')
  if (state.refs[branch]) {
    process.stderr.write('gh: Reference already exists (HTTP 422)')
    process.exit(1)
  }
  state.refs[branch] = sha
  save()
  console.log(JSON.stringify({ ref, object: { sha } }))
  process.exit(0)
}
process.exit(45)
`,
    { mode: 0o700 },
  )

  const writeState = (s: { login: string; push: boolean; refs: Record<string, string>; raceHead404?: boolean }) =>
    writeFileSync(stateFile, JSON.stringify(s))
  const commitA = 'a'.repeat(40)
  const commitB = 'b'.repeat(40)
  writeState({ login: 'dedicated-bot', push: true, refs: {} })

  const adapter = new GitHub({ repo: 'org/repo', account: 'dedicated-bot', configDir: dir, gh })

  // 1. Pre-validation rejects dash-prefixed / invalid refs and invalid baseCommit BEFORE calling gh.
  for (const badBranch of [
    '',
    '-flag',
    '--delete',
    'refs/heads/initiative/demo',
    'HEAD',
    '@',
    'initiative/bad..ref',
    'initiative//double',
    'initiative/.hidden',
    'initiative/branch.lock',
    'initiative/with space',
    'initiative/trailing/',
    'initiative/trailing.',
  ]) {
    await assert.rejects(
      adapter.createBranch(badBranch, commitA),
      (err: unknown) => err instanceof GitHubBranchError && err.code === 'INVALID_BRANCH_NAME',
      `expected INVALID_BRANCH_NAME for ${JSON.stringify(badBranch)}`,
    )
  }
  for (const badCommit of ['', 'abc1234', 'main', '-f', 'g'.repeat(40), 'a'.repeat(39), 'a'.repeat(41)]) {
    await assert.rejects(
      adapter.createBranch('initiative/demo', badCommit),
      (err: unknown) => err instanceof GitHubBranchError && err.code === 'INVALID_BASE_COMMIT',
      `expected INVALID_BASE_COMMIT for ${JSON.stringify(badCommit)}`,
    )
  }
  assert.throws(() => readFileSync(callsFile), { code: 'ENOENT' }, 'invalid inputs must never invoke gh')

  // 2. Normal creation calls POST repos/org/repo/git/refs with refs/heads/{branch} and sha.
  const created = await adapter.createBranch('initiative/demo-slug', commitA.toUpperCase())
  assert.deepEqual(created, {
    branch: 'initiative/demo-slug',
    ref: 'refs/heads/initiative/demo-slug',
    commit: commitA,
  })
  const calls = readFileSync(callsFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as string[])
  const postCall = calls.find((c) => c.includes('repos/org/repo/git/refs') && c.includes('POST'))
  assert.ok(postCall)
  assert.ok(postCall.includes('ref=refs/heads/initiative/demo-slug'))
  assert.ok(postCall.includes('sha=' + commitA))

  // 3. Conflict on existing branch returns structured BRANCH_ALREADY_EXISTS and NEVER overwrites!
  await assert.rejects(
    adapter.createBranch('initiative/demo-slug', commitB),
    (err: unknown) => err instanceof GitHubBranchError && err.code === 'BRANCH_ALREADY_EXISTS',
  )
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).refs['initiative/demo-slug'], commitA)

  // 4. TOCTOU race (head returns 404, POST returns 422 Reference already exists) also yields BRANCH_ALREADY_EXISTS.
  writeState({ login: 'dedicated-bot', push: true, refs: { 'initiative/raced': commitA }, raceHead404: true })
  await assert.rejects(
    adapter.createBranch('initiative/raced', commitB),
    (err: unknown) => err instanceof GitHubBranchError && err.code === 'BRANCH_ALREADY_EXISTS',
  )
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).refs['initiative/raced'], commitA)

  // 5. Identity / push permission mismatch fails closed without creating branch.
  writeState({ login: 'wrong-user', push: true, refs: {} })
  await assert.rejects(adapter.createBranch('initiative/blocked', commitA), /identity mismatch/)
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).refs['initiative/blocked'], undefined)

  // 6. Binding plan.md Condition 5: Remote.createBranch is optional so existing Remote doubles stay compatible.
  const minimalRemote: Remote = {
    async verify() {},
    async head() {
      return null
    },
    async push() {},
    async lookup() {
      return []
    },
    async read() {
      throw Error('unused')
    },
    async create() {
      throw Error('unused')
    },
    async edit() {},
    async ready() {},
  }
  assert.equal(minimalRemote.createBranch, undefined)
})
