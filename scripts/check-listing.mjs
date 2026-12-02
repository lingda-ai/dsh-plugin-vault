#!/usr/bin/env node
/**
 * 收录前自检（离线）。
 *
 * 为什么要有它：市场收录只认 manifest 与仓库根，任何一项写错都不会有人告诉你，
 * 只会静静地"提交了但没被收录"。这份脚本把硬性条款逐条断言，本地就能过一遍。
 *
 * 用法：
 *   node scripts/check-listing.mjs            # 检查当前仓库
 *   node scripts/check-listing.mjs --strict    # 发布前：任何告警也算失败
 *   node scripts/check-listing.mjs --tarball <path>  # 检查打包产物（解包后同一套断言）
 */
import { readFileSync, existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const strict = args.includes('--strict')
const tarIndex = args.indexOf('--tarball')
const tarball = tarIndex >= 0 ? args[tarIndex + 1] : null

let root = join(here, '..')
let cleanup = null
if (tarball) {
  const work = mkdtempSync(join(tmpdir(), 'listing-'))
  const result = spawnSync('tar', ['-xzf', tarball, '-C', work], { encoding: 'utf8' })
  if (result.status !== 0) {
    console.error('✗ 解包失败：\n' + (result.stderr || ''))
    process.exit(1)
  }
  root = join(work, 'package')
  cleanup = work
}

const read = (relative) => readFileSync(join(root, relative), 'utf8')
const exists = (relative) => existsSync(join(root, relative))

const checks = []
const check = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail })
const warn = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail, soft: true })

let pkg
try {
  pkg = JSON.parse(read('package.json'))
} catch (error) {
  console.error('✗ package.json 无法解析：' + error.message)
  process.exit(1)
}

// ---- 1. 基础身份 ----
check('包名是 scoped 且含 dsh-plugin', /^@[a-z0-9-]+\/dsh-plugin-[a-z0-9-]+$/.test(pkg.name), pkg.name)
check('版本号合法', /^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/.test(pkg.version), pkg.version)
check('许可证存在且为文件', pkg.license === 'Apache-2.0' && exists('LICENSE'), pkg.license)
check('描述 20–300 字', typeof pkg.description === 'string' && pkg.description.length >= 20 && pkg.description.length <= 300, String(pkg.description || '').length + ' 字')
check('关键字至少 5 个且含 dsh-plugin', Array.isArray(pkg.keywords) && pkg.keywords.length >= 5 && pkg.keywords.includes('dsh-plugin'), (pkg.keywords || []).join(','))

// ---- 2. 市场核对要的两个远端 ----
check('repository 指向 GitHub', /github\.com/.test(JSON.stringify(pkg.repository || {})), JSON.stringify(pkg.repository))
// 市场（dsh-plugin.org）按 npm 的 repository 回源到 GitHub 镜像仓，主页与 issues 也必须落在那儿，
// 指向合仓子目录或 Gitee 都会让站点的「去仓库」链接断掉。
const mirror = `lingda-ai/${pkg.name.replace(/^@[a-z0-9-]+\//, '')}`
check('homepage 指向 GitHub 镜像仓', new RegExp(`^https://github\\.com/${mirror}`).test(String(pkg.homepage || '')), String(pkg.homepage || '—'))
check('bugs 指向镜像仓 Issues', new RegExp(`^https://github\\.com/${mirror}/issues`).test(String((pkg.bugs || {}).url || '')), String((pkg.bugs || {}).url || '—'))

// ---- 3. 安装可行性 ----
check('没有安装期脚本（市场明确禁止）', !pkg.scripts || !['preinstall', 'install', 'postinstall'].some((key) => pkg.scripts[key]), JSON.stringify(pkg.scripts || {}))
check('engines.node ≥ 22.6', (() => {
  const range = String(pkg.engines?.node || '')
  const match = range.match(/(\d+)\.(\d+)/)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 22 || (major === 22 && minor >= 6)
})(), String(pkg.engines?.node || '—'))
check('零运行时依赖', !pkg.dependencies || Object.keys(pkg.dependencies).length === 0, JSON.stringify(pkg.dependencies || {}))
check('publishConfig.access = public', pkg.publishConfig?.access === 'public', JSON.stringify(pkg.publishConfig || {}))

// ---- 4. dsh 契约 ----
const dsh = pkg.dsh || {}
check('dsh.bundle.patch 已声明且文件存在', typeof dsh.bundle?.patch === 'string' && exists(dsh.bundle.patch.replace(/^\.\//, '')), String(dsh.bundle?.patch || '—'))
check('dsh.client.platform = web', dsh.client?.platform === 'web', String(dsh.client?.platform || '—'))
check('catalog.category 已填', typeof dsh.catalog?.category === 'string' && dsh.catalog.category.length > 0, String(dsh.catalog?.category || '—'))
const summary = dsh.catalog?.summary || {}
check('catalog 双语摘要齐全', typeof summary.en === 'string' && typeof summary.zh === 'string' && summary.en.length > 40 && summary.zh.length > 20, `en ${String(summary.en || '').length} / zh ${String(summary.zh || '').length}`)
check('catalog.capabilities ≥ 3', Array.isArray(dsh.catalog?.capabilities) && dsh.catalog.capabilities.length >= 3, String((dsh.catalog?.capabilities || []).length))

// ---- 5. 入口与产物 ----
const main = String(pkg.main || '').replace(/^\.\//, '')
check('main 存在', main.length > 0 && exists(main), main || '—')
check('client 导出指向存在的文件', (() => {
  const target = String(pkg.exports?.['./client'] || '').replace(/^\.\//, '')
  return target.length > 0 && exists(target)
})(), String(pkg.exports?.['./client'] || '—'))
check('files 覆盖入口与 client', Array.isArray(pkg.files) && pkg.files.some((f) => f.startsWith('lib')) && pkg.files.includes('index.js'), JSON.stringify(pkg.files || []))

// patch 里的 insert.name 必须与包名一致，否则宿主装了也不会挂载
let patchName = null
try {
  const yml = read('cordis.patch.yml')
  const match = yml.match(/name:\s*['"]?(@?[A-Za-z0-9@/._-]+)['"]?/)
  patchName = match ? match[1] : null
} catch {}
check('cordis.patch.yml 的 insert.name 等于包名', patchName === pkg.name, `${patchName} vs ${pkg.name}`)

// ---- 6. 客户端形态（宿主原样拼接） ----
let clientSource = ''
try {
  clientSource = read('lib/client.js')
} catch {}
const codeLines = clientSource.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((line) => !/^\s*\/\//.test(line))
check('client.js 无 ESM 语法', codeLines.every((line) => !/^\s*(import|export)\s/.test(line)), '')
check('client.js 只有一次 __ModuleLoader__.load', (codeLines.join('\n').match(/__ModuleLoader__\.load\(/g) || []).length === 1, '')
check('client.js 不直接引用 node 内置模块', !/require\(['"]node:/.test(clientSource), '')
warn('client.js 体积 < 300KB', Buffer.byteLength(clientSource) < 300 * 1024, Math.round(Buffer.byteLength(clientSource) / 1024) + 'KB')

// ---- 7. 文档 ----
let readme = ''
try {
  readme = read('README.md')
} catch {}
check('README 存在且 > 1500 字', readme.length > 1500, readme.length + ' 字')
check('README 有「权限与兼容」章节', /权限与兼容/.test(readme), '')
check('README 写明落盘路径', /\.dsh\/ops\/vault/.test(readme), '')

// ---- 8. 不可接受的泄漏面 ----
const hostSources = exists('index.js') ? ['index.js', 'lib/vault.js', 'lib/scope.js', 'lib/route.js']
  .filter((file) => exists(file)).map((file) => read(file)).join('\n') : ''
check('宿主代码不含硬编码的外网域名请求', !/fetch\(['"]https?:/.test(hostSources) && !/https?:\/\/[a-z0-9.-]+\.(com|net|org)\/api/.test(hostSources), '')
warn('仓库里没有 node_modules / tgz 混入 files', !(pkg.files || []).some((f) => f.includes('node_modules')), '')

// ---- 输出 ----
let failed = 0
let warned = 0
for (const item of checks) {
  if (item.pass) {
    console.log(`✓ ${item.name}${item.detail ? '  ' + item.detail : ''}`)
    continue
  }
  if (item.soft) {
    warned += 1
    console.log(`! ${item.name}${item.detail ? '  ' + item.detail : ''}`)
  } else {
    failed += 1
    console.log(`✗ ${item.name}${item.detail ? '  ' + item.detail : ''}`)
  }
}
console.log('')
console.log(`${checks.length - failed - warned}/${checks.length} 项通过${warned > 0 ? `，${warned} 项告警` : ''}`)

if (cleanup) {
  try {
    spawnSync('rm', ['-rf', cleanup])
  } catch {}
}

if (failed > 0 || (strict && warned > 0)) {
  console.log(strict && failed === 0 ? '严格模式下告警也算失败' : '存在未通过项')
  process.exit(1)
}
process.exit(0)
