/**
 * vault_query：让 Agent 知道"有没有备份、能不能退回去"。
 *
 * 刻意**不**提供 create/restore：一次误回滚会覆盖用户正在用的配置。
 * Agent 可以查、可以建议，动手必须是人。
 */
export function createVaultTool({ vault }) {
  return {
    name: 'vault_query',
    description:
      '查询机库备份：有哪些备份、某个备份是否完整、它与当前配置差在哪里。'
      + '只读——创建备份与回滚需要用户在终端执行 dsh-vault，Agent 不能代替。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        op: { type: 'string', enum: ['list', 'verify', 'diff'], description: '默认 list' },
        id: { type: 'string', description: '备份 id（verify / diff 需要）' },
      },
      required: [],
    },
    output: {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: String(value) }]
      },
    },
    async execute(args) {
      const op = args?.op ?? 'list'
      if (op === 'list') {
        const items = vault.list()
        if (items.length === 0) return `机库还是空的（${vault.vaultDir}）。终端执行 dsh-vault create 建第一份。`
        const lines = [`共 ${items.length} 份备份：`]
        for (const item of items.slice(0, 10)) {
          lines.push(`- ${item.id} · ${item.files} 个文件 · ${Math.round((item.bytes ?? 0) / 1024)}KB${item.note ? ' · ' + item.note : ''}`)
        }
        return lines.join('\n')
      }

      const id = args?.id
      if (typeof id !== 'string' || id.length === 0) return `op=${op} 需要 id。先 op=list 看有哪些。`

      if (op === 'verify') {
        const result = vault.verify(id)
        if (!result.ok) return result.error
        const s = result.summary
        return `备份 ${id}（${s.total} 个文件）：完整 ${s.backupIntact}/${s.total}；`
          + `当前状态 相同 ${s.currentSame} · 已改 ${s.currentChanged} · 缺失 ${s.currentMissing}`
      }

      const result = vault.diff(id)
      if (!result.ok) return result.error
      const lines = [`当前 vs 备份 ${id}：`]
      lines.push(`- 已改 ${result.changed.length}${result.changed.length ? '：' + result.changed.slice(0, 5).join(', ') : ''}`)
      lines.push(`- 缺失 ${result.missing.length}${result.missing.length ? '：' + result.missing.slice(0, 5).join(', ') : ''}`)
      lines.push(`- 新增 ${result.added.length}${result.added.length ? '：' + result.added.slice(0, 5).join(', ') : ''}`)
      return lines.join('\n')
    },
  }
}
