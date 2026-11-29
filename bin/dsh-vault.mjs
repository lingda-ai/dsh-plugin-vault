#!/usr/bin/env node
/**
 * dsh-vault —— 机库命令行。
 *
 * 设计取舍：备份与回滚只走命令行，不进 HTTP。原因很直接——
 * 回滚会覆盖用户的配置文件。终端里的一次执行会在 shell 历史里留痕；
 * 网页上的一个按钮不会，而它一样能毁掉一个能用的环境。
 *
 * 用法：
 *   dsh-vault create  [--note "..."]
 *   dsh-vault list
 *   dsh-vault verify  <id>
 *   dsh-vault diff    <id>
 *   dsh-vault restore <id> [--dry-run] [--no-pre-backup]
 *   dsh-vault remove  <id>
 *   dsh-vault doctor
 *
 * 全局：--json 机读；--home <dir>（默认 DSH_HOME 或 ~）；--vault <dir>；--keep <n>
 */
import { join } from 'node:path'
import { createVault } from '../lib/vault.js'
import { selectFiles, DEFAULT_INCLUDE, dshHomeOf } from '../lib/scope.js'

const HELP = `dsh-vault —— 备份与回滚 ~/.dsh 里的配置（不含任何密钥）

  dsh-vault create [--note "装 X 之前"]   给当前状态拍一份
  dsh-vault list                          看有哪些备份
  dsh-vault verify <id>                   校验备份完整性 + 当前文件是否被改过
  dsh-vault diff <id>                     当前配置与这一份差在哪
  dsh-vault restore <id>                  回滚（会先自动备份当前状态）
  dsh-vault remove <id>                   删掉一份
  dsh-vault doctor                        看备份范围与不备份清单

全局：--json 机读输出；--home/--vault/--keep 覆盖默认位置与份数
`

function parse(argv) {
  const args = { _: [], json: false, dryRun: false, preBackup: true, note: null }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--json') args.json = true
    else if (token === '--dry-run') args.dryRun = true
    else if (token === '--no-pre-backup') args.preBackup = false
    else if (token === '--note') args.note = argv[++index] ?? null
    else if (token === '--home') args.home = argv[++index]
    else if (token === '--vault') args.vault = argv[++index]
    else if (token === '--keep') args.keep = Number(argv[++index])
    else if (token === '--help' || token === '-h') args.help = true
    else args._.push(token)
  }
  return args
}

function human(bytes) {
  if (!Number.isFinite(bytes)) return '—'
  if (bytes < 1024) return bytes + 'B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + 'KB'
  return (bytes / 1024 / 1024).toFixed(1) + 'MB'
}

function timeOf(at) {
  if (!Number.isFinite(at)) return '—'
  const d = new Date(at)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function main(argv) {
  const args = parse(argv)
  if (args.help || args._.length === 0) {
    process.stdout.write(HELP)
    return 0
  }

  const home = args.home ?? dshHomeOf()
  const vaultDir = args.vault ?? join(home, 'ops', 'vault')
  const vault = createVault({ home, vaultDir, keep: args.keep })
  const command = args._[0]
  const id = args._[1]

  const emit = (payload, humanText) => {
    if (args.json) {
      process.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    } else if (humanText !== undefined) {
      process.stdout.write(humanText)
    }
    return payload.ok === false ? 1 : 0
  }

  const fail = (message) => {
    if (args.json) process.stdout.write(JSON.stringify({ ok: false, error: message }) + '\n')
    else process.stderr.write(`✗ ${message}\n`)
    return 1
  }

  if (command === 'create') {
    const result = vault.create({ note: args.note })
    if (!result.ok) return fail(result.error)
    return emit(
      result,
      `✓ 已备份 ${result.files} 个文件（${human(result.bytes)}）→ ${result.dir}\n`
      + (result.skipped.length > 0 ? `  跳过 ${result.skipped.length} 个（消失或命中排除规则）\n` : ''),
    )
  }

  if (command === 'list') {
    const items = vault.list()
    if (items.length === 0) {
      return emit({ ok: true, vaultDir, backups: items }, `机库是空的（${vaultDir}）。先跑一次 dsh-vault create。\n`)
    }
    const lines = [`${items.length} 份备份 · ${vaultDir}`, '']
    for (const item of items) {
      lines.push(item.broken
        ? `  ${item.id}  manifest 读取失败`
        : `  ${item.id}  ${timeOf(item.createdAt)}  ${item.files} 文件  ${human(item.bytes)}${item.note ? '  · ' + item.note : ''}`)
    }
    return emit({ ok: true, vaultDir, backups: items }, lines.join('\n') + '\n')
  }

  if (command === 'verify') {
    if (!id) return fail('用法：dsh-vault verify <id>')
    const result = vault.verify(id)
    if (!result.ok) return fail(result.error)
    const s = result.summary
    const lines = [
      `备份 ${id}（${timeOf(result.createdAt)}）`,
      `  完整 ${s.backupIntact}/${s.total}${s.backupIntact === s.total ? ' ✓' : ' ✗'}`,
      `  当前：相同 ${s.currentSame} · 已改 ${s.currentChanged} · 缺失 ${s.currentMissing}`,
    ]
    for (const item of result.items) if (!item.backupOk) lines.push(`  ! 备份文件不一致：${item.path}`)
    return emit(result, lines.join('\n') + '\n')
  }

  if (command === 'diff') {
    if (!id) return fail('用法：dsh-vault diff <id>')
    const result = vault.diff(id)
    if (!result.ok) return fail(result.error)
    const section = (label, list) => (list.length === 0 ? `  ${label} 0` : `  ${label} ${list.length}：\n    ${list.join('\n    ')}`)
    return emit(result, [
      `当前配置 vs 备份 ${id}（共 ${result.total} 个文件）`,
      section('已改', result.changed),
      section('缺失', result.missing),
      section('新增', result.added),
    ].join('\n') + '\n')
  }

  if (command === 'restore') {
    if (!id) return fail('用法：dsh-vault restore <id>')
    const result = vault.restore(id, { dryRun: args.dryRun, preBackup: args.preBackup })
    if (!result.ok) return fail(result.error)
    if (result.dryRun) {
      return emit(result, `将恢复 ${result.willRestore.length} 个文件：\n  ${result.willRestore.join('\n  ')}\n`)
    }
    const lines = [`✓ 已恢复到 ${id}：${result.restored.length} 个文件`]
    if (result.preBackupId) lines.push(`  回滚前状态已存为 ${result.preBackupId}（点错了用 dsh-vault restore ${result.preBackupId} 退回）`)
    if (result.failed.length > 0) {
      lines.push(`✗ ${result.failed.length} 个文件写入失败：`)
      for (const item of result.failed) lines.push(`  ${item.path}: ${item.error}`)
    }
    return emit(result, lines.join('\n') + '\n')
  }

  if (command === 'remove') {
    if (!id) return fail('用法：dsh-vault remove <id>')
    const result = vault.remove(id)
    if (!result.ok) return fail(result.error)
    return emit(result, `✓ 已删除备份 ${id}\n`)
  }

  if (command === 'doctor') {
    const paths = selectFiles({ home })
    return emit({ ok: true, home, vaultDir, include: DEFAULT_INCLUDE, selected: paths }, [
      `home:  ${home}`,
      `vault: ${vaultDir}`,
      `会备份 ${paths.length} 个文件：`,
      `  ${paths.join('\n  ') || '（无）'}`,
      '不会备份：.credentials.yaml / *token* / *secret* / *.key|pem|p12 / .env / sessions / storages / node_modules / .git',
    ].join('\n') + '\n')
  }

  return fail(`未知命令：${command}（dsh-vault --help）`)
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  process.stderr.write(`✗ ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
