/**
 * 客户端产物门禁：classic script + 一次 __ModuleLoader__.load() + 两个座位。
 * 这条门禁来自 0.1.1 的教训：面板"登记了"和"挂上了"是两件事。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

const fakeReact = {
  createElement: () => null,
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
  useRef: (initial) => ({ current: initial }),
  useCallback: (fn) => fn,
}

function load() {
  let captured = null
  const win = { __ModuleLoader__: { load: (definition) => { captured = definition } } }
  const requireShim = (name) => {
    if (name === 'react') return fakeReact
    throw new Error('unexpected require: ' + name)
  }
  // eslint-disable-next-line no-new-func
  new Function('window', 'require', source)(win, requireShim)
  assert.ok(captured)
  return captured
}

test('只有一次 __ModuleLoader__.load，id 与包名一致', () => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .filter((line) => !/^\s*\/\//.test(line)).join('\n')
  assert.equal((code.match(/__ModuleLoader__\.load\(/g) || []).length, 1)
  assert.equal(load().id, '@lingda-ai/dsh-plugin-vault')
})

test('没有 ESM 语法', () => {
  const offenders = source.split('\n').filter((line) => /^\s*(import|export)\s/.test(line))
  assert.deepEqual(offenders, [])
})

test('工厂声明 sidebarRightTabs 注入并返回 apply', () => {
  const plugin = load().factory((name) => (name === 'react' ? fakeReact : null))
  assert.deepEqual(plugin.inject, ['sidebarRightTabs'])
  assert.equal(typeof plugin.apply, 'function')
})

test('体积/时间/语言等纯函数在窄栏下可读', () => {
  const { __test } = load().factory((name) => (name === 'react' ? fakeReact : null))
  assert.equal(__test.kb(512), '512B')
  assert.equal(__test.kb(2048), '2.0KB')
  assert.equal(__test.kb(3 * 1024 * 1024), '3.0MB')
  assert.equal(__test.kb(undefined), '—')
  assert.match(__test.clockOf(Date.UTC(2026, 10, 29, 2, 5)), /^11-29/)
  assert.equal(__test.clockOf(undefined), '—')
})

test('两本字典键一致，且中英标题各自正确', () => {
  const { __test } = load().factory((name) => (name === 'react' ? fakeReact : null))
  assert.deepEqual(Object.keys(__test.DICT.zh).sort(), Object.keys(__test.DICT.en).sort())
  assert.equal(__test.DICT.zh.title, '机库')
  assert.equal(__test.DICT.en.title, 'Hangar')
  assert.equal(__test.detectLocale({ get: () => ({ getLocale: () => 'en-US' }) }), 'en')
  assert.equal(__test.detectLocale({}), 'zh')
})

// ── 右栏契约：tab 登记 + 两个座位 ────────────────────────────────────

function fakeCtx(localeId) {
  const calls = { register: [], inject: [], slots: [] }
  const tabs = {
    register: (definition) => {
      calls.register.push(definition)
      return () => {}
    },
  }
  const slots = {
    inject: (name, factory) => {
      calls.inject.push(name)
      const component = factory()
      assert.equal(typeof component, 'function', `座位 ${name} 必须拿到组件`)
      return () => {}
    },
    register: (options, component) => {
      calls.slots.push({ name: options.name, key: options.key, component })
      return () => {}
    },
  }
  const ctx = {
    get: (name) => (name === 'sidebarRightTabs' ? tabs : name === 'slots' ? slots
      : name === 'locale' ? { getLocale: () => localeId } : null),
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') dispose()
    },
  }
  return { ctx, calls }
}

test('右栏 tab：priority=extension、guide 是数组、keepMounted=false', () => {
  const { ctx, calls } = fakeCtx('zh-CN')
  load().factory((name) => (name === 'react' ? fakeReact : null)).apply(ctx)
  assert.equal(calls.register.length, 1)
  const tab = calls.register[0]
  assert.equal(tab.id, '@lingda-ai/dsh-plugin-vault')
  assert.equal(tab.kind, 'vault.hangar')
  assert.equal(tab.priority, 'extension')
  assert.equal(tab.keepMounted, false)
  assert.ok(Array.isArray(tab.guide))
  assert.ok(tab.guide.length >= 1)
  assert.equal(tab.title(), '机库')
})

test('两个座位都挂上：面板本体与 tab 标题', () => {
  const { ctx, calls } = fakeCtx('zh-CN')
  load().factory((name) => (name === 'react' ? fakeReact : null)).apply(ctx)
  assert.deepEqual(calls.inject.sort(), ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'])
  assert.equal(calls.slots.length, 2)
  assert.ok(calls.slots.every((seat) => seat.key === '@lingda-ai/dsh-plugin-vault'))
})

test('英文环境下面板标题跟着切', () => {
  const { ctx, calls } = fakeCtx('en-US')
  load().factory((name) => (name === 'react' ? fakeReact : null)).apply(ctx)
  assert.equal(calls.register[0].title(), 'Hangar')
})

test('没有 sidebarRightTabs 时不抛（tui / acp profile）', () => {
  const plugin = load().factory((name) => (name === 'react' ? fakeReact : null))
  assert.doesNotThrow(() => plugin.apply({ get: () => null, effect: (fn) => fn() }))
})
