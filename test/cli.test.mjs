/**
 * CLI 是机库唯一的写入入口，所以它必须真的能跑通一整轮。
 * 用子进程跑，断言的是"用户敲进去会看到什么"，不是内部函数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bin = join(here, '..', 'bin', 'dsh-vault.mjs')

function run(args) {
  const result = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' })
  return { code: result.status, out: result.stdout, err: result.stderr }
}

function workspace() {
  const home = mkdtempSync(join(tmpdir(), 'vault-cli-'))
  const vaultDir = mkdtempSync(join(tmpdir(), 'vault-cli-store-'))
  mkdirSync(join(home, 'profiles', 'acp'), { recursive: true })
  writeFileSync(join(home, 'profiles', 'acp', 'package.json'), '{"name":"acp"}')
  writeFileSync(join(home, 'settings.json'), '{"v":1}')
  return { home, vaultDir, base: ['--home', home, '--vault', vaultDir] }
}

test('--help 有用法', () => {
  const result = run(['--help'])
  assert.equal(result.code, 0)
  assert.match(result.out, /dsh-vault create/)
  assert.match(result.out, /restore/)
})

test('create → list → verify → diff → restore 全链路', () => {
  const { home, vaultDir, base } = workspace()

  const created = run(['create', '--note', '装插件前', ...base])
  assert.equal(created.code, 0, created.err)
  assert.match(created.out, /已备份 2 个文件/)

  const list = run(['list', ...base])
  assert.equal(list.code, 0)
  const id = (list.out.match(/\d{8}-\d{6}/) || [])[0]
  assert.ok(id, list.out)

  writeFileSync(join(home, 'settings.json'), '{"v":2}')

  const verify = run(['verify', id, ...base])
  assert.equal(verify.code, 0, verify.err)
  assert.match(verify.out, /完整 2\/2/)
  assert.match(verify.out, /已改 1/)

  const diff = run(['diff', id, ...base])
  assert.equal(diff.code, 0)
  assert.match(diff.out, /已改 1/)
  assert.match(diff.out, /settings\.json/)

  const restored = run(['restore', id, ...base])
  assert.equal(restored.code, 0, restored.err)
  assert.equal(readFileSync(join(home, 'settings.json'), 'utf8'), '{"v":1}')
  assert.match(restored.out, /回滚前状态已存为/)

  const doctor = run(['doctor', ...base])
  assert.equal(doctor.code, 0)
  assert.match(doctor.out, /不会备份/)

  rmSync(home, { recursive: true, force: true })
  rmSync(vaultDir, { recursive: true, force: true })
})

test('--json 输出可机读，错误也走 JSON 且退出码为 1', () => {
  const { home, vaultDir, base } = workspace()
  const created = run(['create', '--json', ...base])
  assert.equal(created.code, 0)
  const parsed = JSON.parse(created.out)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.files, 2)

  const missing = run(['verify', '19990101-000000', '--json', ...base])
  assert.equal(missing.code, 1)
  assert.equal(JSON.parse(missing.out).ok, false)

  rmSync(home, { recursive: true, force: true })
  rmSync(vaultDir, { recursive: true, force: true })
})

test('参数缺失时给出用法而不是崩溃堆栈', () => {
  const { home, vaultDir, base } = workspace()
  const result = run(['restore', ...base])
  assert.equal(result.code, 1)
  assert.match(result.err, /用法/)
  assert.ok(!/at .*\.mjs:\d+/.test(result.err), result.err)
  rmSync(home, { recursive: true, force: true })
  rmSync(vaultDir, { recursive: true, force: true })
})

test('未知命令给提示', () => {
  const { home, vaultDir, base } = workspace()
  const result = run(['explode', ...base])
  assert.equal(result.code, 1)
  assert.match(result.err, /未知命令/)
  rmSync(home, { recursive: true, force: true })
  rmSync(vaultDir, { recursive: true, force: true })
})
