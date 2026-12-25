import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareStore, formatVersion } from '../src/host/storage.ts'

test('old format has a readable consistent snapshot; a newer format blocks opening', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'business.sqlite'),
    db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE receipt(n); INSERT INTO receipt VALUES(7)')
  db.close()
  const backup = prepareStore(file)!
  assert.equal(statSync(backup).mode & 0o777, 0o600)
  const restored = new DatabaseSync(backup, { readOnly: true })
  assert.equal(restored.prepare('SELECT n FROM receipt').get()!.n, 7)
  restored.close()
  const next = new DatabaseSync(file)
  next.exec('PRAGMA user_version=' + (formatVersion + 1))
  next.close()
  assert.throws(() => prepareStore(file), /newer/)
})

test('formatVersion is 6 and v5 database upgrades with 0600 backup while rejecting v7', (t) => {
  assert.equal(formatVersion, 6)
  const dir = mkdtempSync(join(tmpdir(), 'orch-store-v6-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'v5.sqlite')
  const db = new DatabaseSync(file)
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA user_version=5; CREATE TABLE sample(id TEXT PRIMARY KEY, val TEXT); INSERT INTO sample VALUES('k1', 'v1')",
  )
  db.close()

  const backup = prepareStore(file)
  assert.ok(backup && backup.includes('.v5-') && backup.endsWith('.backup'))
  assert.equal(statSync(backup).mode & 0o777, 0o600)

  const backupDb = new DatabaseSync(backup, { readOnly: true })
  assert.equal(backupDb.prepare('PRAGMA user_version').get()!.user_version, 5)
  assert.equal(backupDb.prepare('SELECT val FROM sample WHERE id=?').get('k1')!.val, 'v1')
  backupDb.close()

  const upgraded = new DatabaseSync(file)
  upgraded.exec('PRAGMA user_version=' + formatVersion)
  assert.equal(upgraded.prepare('SELECT val FROM sample WHERE id=?').get('k1')!.val, 'v1')
  upgraded.close()
  assert.equal(prepareStore(file), undefined)

  // Future v7 database must be rejected (prevents downgrade / incompatible open)
  const v7 = new DatabaseSync(file)
  v7.exec('PRAGMA user_version=7')
  v7.close()
  assert.throws(() => prepareStore(file), /newer/)
})

test('legacy v4 and v3 databases also back up with 0600 before upgrading to v6', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orch-store-legacy-to-v6-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const ver of [3, 4]) {
    const file = join(dir, `v${ver}.sqlite`)
    const db = new DatabaseSync(file)
    db.exec(
      `PRAGMA journal_mode=WAL; PRAGMA user_version=${ver}; CREATE TABLE sample(id TEXT PRIMARY KEY, val TEXT); INSERT INTO sample VALUES('k0', 'v${ver}')`,
    )
    db.close()

    const backup = prepareStore(file)
    assert.ok(backup && backup.includes(`.v${ver}-`) && backup.endsWith('.backup'))
    assert.equal(statSync(backup).mode & 0o777, 0o600)
  }
})
