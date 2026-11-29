/**
 * 机库的活：备份、校验、对比、回滚。
 *
 * 四个动作都围绕同一份 manifest，且都不碰"备份目录之外的任何东西"：
 *   create  读 home 下的选中文件 → 复制进 <vault>/<id>/files/ → 写 manifest
 *   verify  重新算 hash，告诉你"备份里那份还在不在、当前文件有没有变"
 *   diff    当前状态 vs 某个备份：改了哪些、少了哪些、多了哪些
 *   restore 先给当前状态拍一份新备份，再按 manifest 逐文件写回
 *
 * 为什么 restore 要做 pre-backup：
 *   回滚是唯一会覆盖用户文件的动作。哪怕用户点错了备份，也得能退回来。
 */
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { selectFiles, isSecretName, defaultVaultDir } from './scope.js'

export const MANIFEST = 'manifest.json'

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function stampOf(at) {
  const d = new Date(at)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/** 备份内文件路径必须相对、且不含 ..，否则拒绝（防 manifest 被改坏导致越界写）。 */
export function safeRelative(path) {
  if (typeof path !== 'string' || path.length === 0) return null
  if (path.startsWith('/') || path.includes('\\')) return null
  const parts = path.split('/')
  if (parts.some((part) => part === '..' || part === '' || part === '.')) return null
  return path
}

export function createVault(options = {}) {
  const home = options.home ?? process.env.DSH_HOME ?? ''
  const vaultDir = options.vaultDir ?? defaultVaultDir(home || undefined)
  const now = options.now ?? (() => Date.now())
  const keep = options.keep ?? 10

  function list() {
    let names
    try {
      names = readdirSync(vaultDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch {
      return []
    }
    const items = []
    for (const id of names.sort().reverse()) {
      const manifest = readManifest(id)
      if (manifest === null) {
        items.push({ id, broken: true })
        continue
      }
      items.push({
        id,
        createdAt: manifest.createdAt,
        files: manifest.totals?.files ?? manifest.items?.length ?? 0,
        bytes: manifest.totals?.bytes ?? 0,
        note: manifest.note ?? null,
        pre: manifest.pre === true,
      })
    }
    return items
  }

  function readManifest(id) {
    try {
      return JSON.parse(readFileSync(join(vaultDir, id, MANIFEST), 'utf8'))
    } catch {
      return null
    }
  }

  /**
   * 建一份备份。
   * @returns {{ok:true, id:string, dir:string, files:number, bytes:number, skipped:string[]}
   *          |{ok:false, error:string}}
   */
  function create({ note = null, include, exclude } = {}) {
    if (typeof home !== 'string' || home.length === 0) return { ok: false, error: '没有 DSH_HOME，不知道该备哪里' }
    if (!existsSync(home)) return { ok: false, error: `目录不存在：${home}` }

    const paths = selectFiles({ home, include, exclude })
    if (paths.length === 0) return { ok: false, error: '没有匹配到任何可备份文件（检查 include 配置）' }

    const at = now()
    let id = stampOf(at)
    let suffix = 1
    while (existsSync(join(vaultDir, id))) {
      suffix += 1
      id = `${stampOf(at)}-${suffix}`
    }
    const dir = join(vaultDir, id)
    mkdirSync(join(dir, 'files'), { recursive: true })

    const items = []
    const skipped = []
    let bytes = 0
    for (const path of paths) {
      const safe = safeRelative(path)
      if (safe === null) {
        skipped.push(path)
        continue
      }
      if (isSecretName(safe.split('/').pop() ?? '')) {
        skipped.push(path)
        continue
      }
      let buffer
      try {
        buffer = readFileSync(join(home, safe))
      } catch {
        skipped.push(path)
        continue
      }
      const target = join(dir, 'files', safe)
      mkdirSync(dirname(target), { recursive: true })
      copyFileSync(join(home, safe), target)
      const hash = sha256(buffer)
      items.push({ path: safe, bytes: buffer.length, sha256: hash, mtimeMs: statSync(join(home, safe)).mtimeMs })
      bytes += buffer.length
    }

    const manifest = {
      v: 1,
      id,
      createdAt: at,
      home,
      note,
      pre: false,
      items,
      skipped,
      totals: { files: items.length, bytes },
      host: { node: process.version, platform: process.platform },
      excludedPolicy: '不备份密钥：credentials / *token* / *secret* / *.key / .env',
    }
    writeFileSync(join(dir, MANIFEST), JSON.stringify(manifest, null, 2), 'utf8')
    prune()
    return { ok: true, id, dir, files: items.length, bytes, skipped }
  }

  function prune() {
    const items = list().filter((item) => !item.broken)
    if (items.length <= keep) return []
    const drop = items.slice(keep)
    for (const item of drop) {
      try {
        rmSync(join(vaultDir, item.id), { recursive: true, force: true })
      } catch {}
    }
    return drop.map((item) => item.id)
  }

  /**
   * 校验：备份里的文件是否还在、哈希是否与 manifest 一致；
   * 同时给出当前 home 里这些文件的状态（same / changed / missing）。
   */
  function verify(id) {
    const manifest = readManifest(id)
    if (manifest === null) return { ok: false, error: `找不到备份 ${id}` }
    const items = manifest.items.map((item) => {
      let backupOk = false
      try {
        backupOk = sha256(readFileSync(join(vaultDir, id, 'files', item.path))) === item.sha256
      } catch {
        backupOk = false
      }
      let current = 'missing'
      try {
        const buffer = readFileSync(join(home, item.path))
        current = sha256(buffer) === item.sha256 ? 'same' : 'changed'
      } catch {
        current = 'missing'
      }
      return { path: item.path, bytes: item.bytes, backupOk, current }
    })
    const summary = {
      total: items.length,
      backupIntact: items.filter((item) => item.backupOk).length,
      currentSame: items.filter((item) => item.current === 'same').length,
      currentChanged: items.filter((item) => item.current === 'changed').length,
      currentMissing: items.filter((item) => item.current === 'missing').length,
    }
    return { ok: true, id, createdAt: manifest.createdAt, items, summary }
  }

  /** 当前状态 vs 备份：改了什么、少了什么、多了什么。 */
  function diff(id) {
    const manifest = readManifest(id)
    if (manifest === null) return { ok: false, error: `找不到备份 ${id}` }
    const known = new Set(manifest.items.map((item) => item.path))
    const currentPaths = selectFiles({ home })
    const changed = []
    const missing = []
    for (const item of manifest.items) {
      try {
        const buffer = readFileSync(join(home, item.path))
        if (sha256(buffer) !== item.sha256) changed.push(item.path)
      } catch {
        missing.push(item.path)
      }
    }
    const added = currentPaths.filter((path) => !known.has(path))
    return { ok: true, id, changed, missing, added, total: manifest.items.length }
  }

  /**
   * 回滚。默认先给当前状态拍一份（pre=true）再写回，写回前逐条校验 manifest 完整性。
   */
  function restore(id, { dryRun = false, preBackup = true } = {}) {
    const manifest = readManifest(id)
    if (manifest === null) return { ok: false, error: `找不到备份 ${id}` }

    const planned = []
    for (const item of manifest.items) {
      const safe = safeRelative(item.path)
      if (safe === null) return { ok: false, error: `备份里有不安全的路径：${item.path}` }
      let intact = false
      try {
        intact = sha256(readFileSync(join(vaultDir, id, 'files', safe))) === item.sha256
      } catch {
        intact = false
      }
      if (!intact) return { ok: false, error: `备份文件损坏或不一致：${safe}（先跑 verify）` }
      planned.push({ item, safe })
    }
    if (dryRun) return { ok: true, dryRun: true, willRestore: planned.map((entry) => entry.safe) }

    let pre = null
    if (preBackup) {
      const created = create({ note: `restore 前自动备份（准备回到 ${id}）` })
      if (created.ok) pre = created.id
    }

    const restored = []
    const failed = []
    for (const { item, safe } of planned) {
      try {
        const target = join(home, safe)
        mkdirSync(dirname(target), { recursive: true })
        copyFileSync(join(vaultDir, id, 'files', safe), target)
        restored.push({ path: safe, bytes: item.bytes })
      } catch (error) {
        failed.push({ path: safe, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { ok: failed.length === 0, id, preBackupId: pre, restored, failed }
  }

  function remove(id) {
    if (readManifest(id) === null) return { ok: false, error: `找不到备份 ${id}` }
    try {
      rmSync(join(vaultDir, id), { recursive: true, force: true })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  return { home, vaultDir, create, list, verify, diff, restore, remove, readManifest }
}
