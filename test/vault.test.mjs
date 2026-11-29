/**
 * 机库核心行为：备份 → 改坏 → 发现 → 回滚 → 恢复原样。
 * 全部在临时目录里跑，不碰真实 ~/.dsh。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVault, safeRelative } from '../lib/vault.js'
import { createApi, handleRequest } from '../lib/route.js'

function setup({ keep } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'vault-home-'))
  const vaultDir = mkdtempSync(join(tmpdir(), 'vault-dir-'))
  mkdirSync(join(home, 'profiles', 'acp'), { recursive: true })
  writeFileSync(join(home, 'profiles', 'acp', 'package.json'), '{"name":"acp","plugins":["a"]}')
  writeFileSync(join(home, 'profiles', 'acp', 'cordis.yml'), '- insert:\n    - a\n')
  writeFileSync(join(home, 'settings.json'), '{"theme":"dark"}')
  const vault = createVault({ home, vaultDir, keep })
  return { home, vaultDir, vault }
}

function teardown(home, vaultDir) {
  rmSync(home, { recursive: true, force: true })
  rmSync(vaultDir, { recursive: true, force: true })
}

test('create 产出 manifest 与文件副本，sha256 与内容一致', () => {
  const { home, vaultDir, vault } = setup()
  const result = vault.create({ note: '装插件前' })
  assert.equal(result.ok, true)
  assert.equal(result.files, 3)
  const manifest = JSON.parse(readFileSync(join(result.dir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.v, 1)
  assert.equal(manifest.note, '装插件前')
  assert.equal(manifest.totals.files, 3)
  assert.ok(manifest.items.every((item) => /^[0-9a-f]{64}$/.test(item.sha256)))
  const copy = readFileSync(join(result.dir, 'files', 'settings.json'), 'utf8')
  assert.equal(copy, '{"theme":"dark"}')
  teardown(home, vaultDir)
})

test('list 按时间倒序，keep 生效后只留最近的', () => {
  const { home, vaultDir, vault } = setup({ keep: 3 })
  let clock = 1_700_000_000_000
  const local = createVault({ home, vaultDir, keep: 3, now: () => (clock += 1000) })
  for (let index = 0; index < 5; index += 1) local.create({ note: 'n' + index })
  const items = local.list()
  assert.equal(items.length, 3)
  assert.ok(items[0].id > items[1].id)
  teardown(home, vaultDir)
})

test('verify 区分"备份完整"与"当前已被改"', () => {
  const { home, vaultDir, vault } = setup()
  const created = vault.create()
  writeFileSync(join(home, 'settings.json'), '{"theme":"light"}')
  rmSync(join(home, 'profiles', 'acp', 'cordis.yml'))

  const result = vault.verify(created.id)
  assert.equal(result.ok, true)
  assert.deepEqual(result.summary, {
    total: 3, backupIntact: 3, currentSame: 1, currentChanged: 1, currentMissing: 1,
  })
  const changed = result.items.find((item) => item.path === 'settings.json')
  assert.equal(changed.current, 'changed')
  teardown(home, vaultDir)
})

test('diff 列出已改 / 缺失 / 新增', () => {
  const { home, vaultDir, vault } = setup()
  const created = vault.create()
  writeFileSync(join(home, 'settings.json'), '{"theme":"light"}')
  rmSync(join(home, 'profiles', 'acp', 'cordis.yml'))
  writeFileSync(join(home, 'profiles', 'acp', 'cordis.patch.yml'), '- insert: []')

  const result = vault.diff(created.id)
  assert.deepEqual(result.changed, ['settings.json'])
  assert.deepEqual(result.missing, ['profiles/acp/cordis.yml'])
  assert.deepEqual(result.added, ['profiles/acp/cordis.patch.yml'])
  teardown(home, vaultDir)
})

test('restore 写回原内容，且回滚前自动给当前状态拍了新备份', () => {
  const { home, vaultDir, vault } = setup()
  const created = vault.create()
  writeFileSync(join(home, 'settings.json'), '{"theme":"light"}')

  const result = vault.restore(created.id)
  assert.equal(result.ok, true)
  assert.equal(result.restored.length, 3)
  assert.equal(readFileSync(join(home, 'settings.json'), 'utf8'), '{"theme":"dark"}')

  assert.ok(result.preBackupId, '应当有回滚前快照')
  const pre = vault.readManifest(result.preBackupId)
  const lightCopy = readFileSync(join(pre.id ? join(vaultDir, pre.id, 'files', 'settings.json') : '/nonexistent'), 'utf8')
  assert.equal(lightCopy, '{"theme":"light"}', '点错了还能退回改坏前那一版')
  teardown(home, vaultDir)
})

test('restore --dry-run 只报告不动文件', () => {
  const { home, vaultDir, vault } = setup()
  const created = vault.create()
  writeFileSync(join(home, 'settings.json'), '{"theme":"light"}')
  const result = vault.restore(created.id, { dryRun: true })
  assert.equal(result.dryRun, true)
  assert.equal(result.willRestore.length, 3)
  assert.equal(readFileSync(join(home, 'settings.json'), 'utf8'), '{"theme":"light"}')
  teardown(home, vaultDir)
})

test('备份文件被篡改时拒绝回滚（不写坏用户配置）', () => {
  const { home, vaultDir, vault } = setup()
  const created = vault.create()
  writeFileSync(join(created.dir, 'files', 'settings.json'), '{"tampered":true}')
  writeFileSync(join(home, 'settings.json'), '{"theme":"light"}')

  const verify = vault.verify(created.id)
  assert.equal(verify.summary.backupIntact, 2)

  const result = vault.restore(created.id)
  assert.equal(result.ok, false)
  assert.match(result.error, /损坏|不一致/)
  assert.equal(readFileSync(join(home, 'settings.json'), 'utf8'), '{"theme":"light"}', '拒绝时不得改动任何文件')
  teardown(home, vaultDir)
})

test('saveRelative 挡住绝对路径与 ..（防 manifest 被改成越界写）', () => {
  assert.equal(safeRelative('profiles/acp/package.json'), 'profiles/acp/package.json')
  assert.equal(safeRelative('../etc/passwd'), null)
  assert.equal(safeRelative('/etc/passwd'), null)
  assert.equal(safeRelative('a/../../b'), null)
  assert.equal(safeRelative(''), null)
})

test('空目录 / 无匹配时给出可解释的失败，而不是悄悄成功', () => {
  const home = mkdtempSync(join(tmpdir(), 'vault-empty-'))
  const vaultDir = mkdtempSync(join(tmpdir(), 'vault-dir-'))
  const vault = createVault({ home, vaultDir })
  const result = vault.create()
  assert.equal(result.ok, false)
  assert.match(result.error, /没有匹配/)
  assert.equal(vault.list().length, 0)
  teardown(home, vaultDir)
})

// ── HTTP 只读面 ──────────────────────────────────────────────────────

function fakeRes() {
  const out = { status: 0, headers: {}, body: '' }
  return {
    out,
    writeHead: (status, headers) => {
      out.status = status
      out.headers = headers
    },
    end: (text) => {
      out.body = text
    },
  }
}

test('HTTP：list / verify / diff 可读，非 GET 一律拒绝并提示走 CLI', () => {
  const { home, vaultDir, vault } = setup()
  const created = vault.create()
  const api = createApi({ vault })

  const listRes = fakeRes()
  handleRequest(api, { method: 'GET', url: '/dsh-vault/api?list=1' }, listRes)
  assert.equal(listRes.out.status, 200)
  const listBody = JSON.parse(listRes.out.body)
  assert.equal(listBody.ok, true)
  assert.equal(listBody.backups.length, 1)
  assert.ok(Array.isArray(listBody.policy.excludes))

  const verifyRes = fakeRes()
  handleRequest(api, { method: 'GET', url: '/dsh-vault/api?verify=' + created.id }, verifyRes)
  assert.equal(JSON.parse(verifyRes.out.body).summary.total, 3)

  const postRes = fakeRes()
  handleRequest(api, { method: 'POST', url: '/dsh-vault/api?list=1' }, postRes)
  const postBody = JSON.parse(postRes.out.body)
  assert.equal(postBody.ok, false)
  assert.match(postBody.error, /dsh-vault restore/)

  const bogus = fakeRes()
  handleRequest(api, { method: 'GET', url: '/dsh-vault/api?verify=nope' }, bogus)
  assert.equal(JSON.parse(bogus.out.body).ok, false)
  teardown(home, vaultDir)
})

test('HTTP：未知查询返回可读错误而不是 500 空白', () => {
  const { home, vaultDir, vault } = setup()
  const res = fakeRes()
  handleRequest(createApi({ vault }), { method: 'GET', url: '/dsh-vault/api?nope=1' }, res)
  assert.equal(res.out.status, 200)
  assert.match(JSON.parse(res.out.body).error, /list \/ verify \/ diff/)
  teardown(home, vaultDir)
})
