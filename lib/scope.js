/**
 * 备什么、不备什么：这是一条**安全边界**，不是配置项。
 *
 * 默认只备"改坏了会让人开不了工、但又不含密钥"的东西：
 *   - 每个 profile 的 package.json（装了哪些插件、bundle 顺序）
 *   - 每个 profile 的 cordis 补丁层（*.yml / *.yaml）
 *   - 根目录的 settings.json / app-patches
 *
 * 明确**不备**：
 *   - .credentials.yaml、任何 *token* / *secret* / *.key / .env —— 备份目录是普通文件，
 *     把密钥复制进去等于多造一份泄漏面；
 *   - sessions/、storages/、node_modules/ —— 体积大、无配置价值。
 *
 * 用户可以加 include，但"不备密钥"这条不可通过配置打开。
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { homedir } from 'node:os'

/**
 * DSH_HOME 指向的就是 `~/.dsh` 本身（profiles 就在它下面），
 * 所以"家"是 `~/.dsh`，不是 `~`。这条搞错的话，备份会一个文件都匹配不到。
 */
export function dshHomeOf(env = process.env) {
  return env.DSH_HOME ?? join(homedir(), '.dsh')
}

export function defaultVaultDir(home = dshHomeOf()) {
  return join(home, 'ops', 'vault')
}

export const DEFAULT_INCLUDE = Object.freeze([
  'profiles/*/package.json',
  'profiles/*/*.yml',
  'profiles/*/*.yaml',
  'settings.json',
  'app-patches',
])

/** 永远不备份：命中即跳过，且**不能**被 include 覆盖。 */
export const ALWAYS_EXCLUDE_NAMES = Object.freeze([
  '.credentials.yaml', '.credentials.yml', '.env', '.netrc',
])

export const ALWAYS_EXCLUDE_DIRS = Object.freeze(['node_modules', '.git', 'sessions', 'storages'])

export function isSecretName(name) {
  const lower = name.toLowerCase()
  if (ALWAYS_EXCLUDE_NAMES.includes(lower)) return true
  if (lower.endsWith('.key') || lower.endsWith('.pem') || lower.endsWith('.p12')) return true
  return /(^|[._-])(token|secret|password|credential|credentials)([._-]|$)/.test(lower)
}

/** 极简通配：只支持 `*`（单段）与 `**`（任意段），够用且好解释。 */
export function matchGlob(pattern, path) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '(?:.*/)?')
  return new RegExp('^' + escaped + '$').test(path)
}

function walk(root, dir, out, depth) {
  if (depth > 6) return
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (ALWAYS_EXCLUDE_DIRS.includes(entry.name)) continue
      walk(root, full, out, depth + 1)
      continue
    }
    if (!entry.isFile()) continue
    if (isSecretName(entry.name)) continue
    out.push(relative(root, full).split(sep).join('/'))
  }
}

/**
 * 列出"应当备份"的相对路径（相对 DSH_HOME）。
 * @param {{home?: string, include?: string[], exclude?: string[]}} options
 */
export function selectFiles(options = {}) {
  const home = options.home ?? dshHomeOf()
  const include = options.include ?? DEFAULT_INCLUDE
  const exclude = options.exclude ?? []

  const all = []
  // 只走顶层与 profiles：不递归整棵 ~/.dsh（那里有 sessions/storages）
  try {
    for (const entry of readdirSync(home, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (ALWAYS_EXCLUDE_DIRS.includes(entry.name)) continue
        if (entry.name === 'profiles' || entry.name === 'app-patches') walk(home, join(home, entry.name), all, 0)
        continue
      }
      if (isSecretName(entry.name)) continue
      all.push(entry.name)
    }
  } catch {
    return []
  }

  const selected = all.filter((path) => {
    if (isSecretName(path.split('/').pop() ?? '')) return false
    if (exclude.some((pattern) => matchGlob(pattern, path))) return false
    return include.some((pattern) => matchGlob(pattern, path) || path === pattern || path.startsWith(pattern + '/'))
  })
  return selected.sort()
}

/** 文件大小（不读内容）。 */
export function sizeOf(home, relativePath) {
  try {
    return statSync(join(home, relativePath)).size
  } catch {
    return null
  }
}
