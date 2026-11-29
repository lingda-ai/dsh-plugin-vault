/**
 * 备份范围的门禁：这条边界比任何功能都重要。
 * 一个"顺手把凭据也备了"的备份功能，会把泄漏面从 1 份放大到 N 份。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ALWAYS_EXCLUDE_DIRS, DEFAULT_INCLUDE, isSecretName, matchGlob, selectFiles,
} from '../lib/scope.js'

function tempHome() {
  const home = mkdtempSync(join(tmpdir(), 'vault-home-'))
  mkdirSync(join(home, 'profiles', 'acp'), { recursive: true })
  mkdirSync(join(home, 'profiles', 'web'), { recursive: true })
  mkdirSync(join(home, 'app-patches'), { recursive: true })
  mkdirSync(join(home, 'sessions', 'abc'), { recursive: true })
  mkdirSync(join(home, 'storages'), { recursive: true })
  mkdirSync(join(home, 'node_modules', 'x'), { recursive: true })

  writeFileSync(join(home, 'profiles', 'acp', 'package.json'), '{"name":"acp"}')
  writeFileSync(join(home, 'profiles', 'acp', 'cordis.yml'), 'insert: []')
  writeFileSync(join(home, 'profiles', 'web', 'package.json'), '{"name":"web"}')
  writeFileSync(join(home, 'profiles', 'web', 'extra.yaml'), 'a: 1')
  writeFileSync(join(home, 'profiles', 'web', 'notes.txt'), 'not selected')
  writeFileSync(join(home, 'settings.json'), '{"theme":"dark"}')
  writeFileSync(join(home, 'app-patches', 'p.json'), '{}')

  // 必须永不入选的东西
  writeFileSync(join(home, '.credentials.yaml'), 'key: sk-live-do-not-copy')
  writeFileSync(join(home, 'profiles', 'web', 'npm-token.txt'), 'npm_secret')
  writeFileSync(join(home, 'profiles', 'web', 'tls.key'), 'private')
  writeFileSync(join(home, '.env'), 'TOKEN=1')
  writeFileSync(join(home, 'sessions', 'abc', 'session.json'), '{}')
  writeFileSync(join(home, 'node_modules', 'x', 'package.json'), '{}')
  return home
}

test('默认范围只含配置类文件', () => {
  const home = tempHome()
  const paths = selectFiles({ home })
  assert.deepEqual(paths, [
    'app-patches/p.json',
    'profiles/acp/cordis.yml',
    'profiles/acp/package.json',
    'profiles/web/extra.yaml',
    'profiles/web/package.json',
    'settings.json',
  ])
  rmSync(home, { recursive: true, force: true })
})

test('凭据/密钥/令牌一律不进备份，且不可被 include 打开', () => {
  const home = tempHome()
  // 哪怕用户显式 include 全部，密钥仍然被挡住
  const paths = selectFiles({ home, include: ['**'] })
  const joined = paths.join('\n')
  assert.ok(!joined.includes('.credentials'), joined)
  assert.ok(!joined.includes('npm-token'), joined)
  assert.ok(!joined.includes('tls.key'), joined)
  assert.ok(!joined.includes('.env'), joined)
  assert.ok(!joined.includes('sessions/'), joined)
  assert.ok(!joined.includes('node_modules/'), joined)
  rmSync(home, { recursive: true, force: true })
})

test('isSecretName 认得常见写法与大小写', () => {
  for (const name of ['.credentials.yaml', 'a.key', 'b.PEM', 'c.p12', 'gh-token.txt', 'SECRET.env.json', 'my_password.json', 'credentials.json', '.env']) {
    assert.equal(isSecretName(name), true, name)
  }
  for (const name of ['package.json', 'cordis.yml', 'settings.json', 'patches', 'tokens-guide.md']) {
    assert.equal(isSecretName(name), false, name)
  }
})

test('matchGlob 支持 * 与 **，且不通配到跨层意外命中', () => {
  assert.equal(matchGlob('profiles/*/package.json', 'profiles/acp/package.json'), true)
  assert.equal(matchGlob('profiles/*/package.json', 'profiles/acp/x/package.json'), false)
  assert.equal(matchGlob('profiles/**/package.json', 'profiles/acp/x/package.json'), true)
  assert.equal(matchGlob('settings.json', 'settings.json'), true)
  assert.equal(matchGlob('settings.json', 'x/settings.json'), false)
})

test('默认 include 覆盖 profile/补丁层/settings/app-patches', () => {
  assert.deepEqual([...DEFAULT_INCLUDE], [
    'profiles/*/package.json', 'profiles/*/*.yml', 'profiles/*/*.yaml', 'settings.json', 'app-patches',
  ])
})

test('永不备份的目录名单固定，不可配置', () => {
  assert.deepEqual([...ALWAYS_EXCLUDE_DIRS].sort(), ['.git', 'node_modules', 'sessions', 'storages'])
})
