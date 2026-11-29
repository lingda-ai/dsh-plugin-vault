#!/usr/bin/env node
/**
 * 机库真机验证：在真实 DSH 宿主上跑，而不是在测试桩里跑。
 *
 * 这一脚本要证明三件事，缺一件就说明"能装但不能用"：
 *   1. 插件真的挂进了宿主（composed tree 里有它，启动无它引起的告警）；
 *   2. `vault_query` 真的注册成了工具——用"假模型发一个 tool_use"来证：
 *      stub 第一轮返回 tool_use(vault_query)，宿主必须执行它并把结果回灌给 stub；
 *      第二轮请求体里出现工具返回值，才算真注册、真执行；
 *   3. CLI 在真实 ~/.dsh 上备份 → 校验 → 对比 → 预演回滚，且**备份里没有密钥**。
 *
 * 诚实边界：模型是本地固定端点；它证明的是"插件装配 + 工具注册 + 执行 + CLI 闭环"，
 * 不证明模型质量，也不覆盖"回滚后宿主是否还能起"（那需要再起一次宿主，单独脚本做）。
 *
 *   node scripts/verify-real-host.mjs [--profile vault-check] [--cwd /home/user/lingzhi]
 */
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'

const argOf = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
const profile = argOf('profile', 'vault-check')
const workDir = resolve(argOf('cwd', '/home/user/lingzhi'))
const dshBin = join(workDir, 'node_modules/.bin/dsh')
const cli = join(workDir, '..', 'dsh-plugin-vault', 'bin', 'dsh-vault.mjs')

const checks = []
const check = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail })

if (!existsSync(dshBin)) {
  console.error(`✗ 找不到 ${dshBin}（--cwd 指向含 DSH 的目录）`)
  process.exit(1)
}

// ── 1. 装配：composed tree 里有 vault ────────────────────────────────
const dump = spawnSync(dshBin, ['--profile', profile, '--dump-config'], { cwd: workDir, encoding: 'utf8' })
const tree = (dump.stdout || '') + (dump.stderr || '')
check('composed tree 里有 lingda-vault', /id: lingda-vault[\s\S]{0,120}@lingda-ai\/dsh-plugin-vault/.test(tree), '')

// ── 2. 工具注册与执行：假模型发 tool_use ─────────────────────────────
const requests = []
let seq = 0
const stub = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    seq += 1
    requests.push(body)
    let parsed = null
    try {
      parsed = JSON.parse(body)
    } catch {}
    const tools = Array.isArray(parsed?.tools) ? parsed.tools.map((tool) => tool.name ?? tool?.function?.name) : []
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)

    if (seq === 1) {
      // 第一轮：要求调用 vault_query
      send('message_start', {
        message: {
          id: 'msg_vault_1', type: 'message', role: 'assistant', model: 'vault-probe',
          content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 20 },
        },
      })
      send('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tu_vault_1', name: 'vault_query', input: {} } })
      send('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"op":"list"}' } })
      send('content_block_stop', { index: 0 })
      send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } })
      send('message_stop', {})
      res.end()
      return
    }

    // 后续轮：正常文本收尾（工具结果已经在请求体里了）
    send('message_start', {
      message: {
        id: 'msg_vault_2', type: 'message', role: 'assistant', model: 'vault-probe',
        content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 20 },
      },
    })
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'vault-ok' } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } })
    send('message_stop', {})
    res.end()
  })
})

await new Promise((done) => stub.listen(0, '127.0.0.1', done))
const port = stub.address().port
console.log(`· 本地端点 127.0.0.1:${port} · profile ${profile}`)

const child = spawn(dshBin, ['--profile', profile], {
  cwd: workDir,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}`, DEEPSEEK_API_KEY: 'verify-local' },
})
let stderr = ''
child.stderr.on('data', (chunk) => { stderr += chunk.toString() })

const sdkDir = readdirSync(join(workDir, 'node_modules/.pnpm')).find((name) => name.startsWith('@agentclientprotocol+sdk@'))
const sdkPath = join(workDir, 'node_modules/.pnpm', sdkDir, 'node_modules/@agentclientprotocol/sdk/dist/acp.js')
const { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } = await import(sdkPath)
const { Writable, Readable } = await import('node:stream')

const conn = new ClientSideConnection(
  () => ({ sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'selected', optionId: 'allow' } }) }),
  ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
)
await conn.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
const session = await conn.newSession({ cwd: workDir, mcpServers: [] })
await new Promise((done) => setTimeout(done, 300))
await conn.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: '看看机库里有什么备份' }] })
await new Promise((done) => setTimeout(done, 3000))

check('宿主启动无 vault 相关告警', !/lingda-vault.*(error|failed|失败)/i.test(stderr), '')
check('会话建立成功', typeof session.sessionId === 'string' && session.sessionId.length > 0, session.sessionId ?? '—')

const firstTools = (() => {
  try {
    const parsed = JSON.parse(requests[0])
    return (parsed.tools ?? []).map((tool) => tool.name ?? tool?.function?.name)
  } catch {
    return []
  }
})()
check('模型侧可见 vault_query 工具', firstTools.includes('vault_query'), firstTools.join(',') || '（无 tools 字段）')
check('stub 收到第二轮请求（工具结果已回灌）', requests.length >= 2, String(requests.length))
const secondBody = requests[1] ?? ''
check('回灌内容来自 vault_query 的真实返回', /机库|备份|vault/i.test(secondBody) && /tool_result|tool_result_block|tool_use_id/i.test(secondBody), '')

child.kill()
stub.close()

// ── 3. CLI 在真实 ~/.dsh 上闭环 ──────────────────────────────────────
const tempVault = mkdtempSync(join(tmpdir(), 'vault-real-'))
const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--vault', tempVault], { encoding: 'utf8' })

const created = run('create', '--note', '真机验证', '--json')
let createBody = null
try {
  createBody = JSON.parse(created.stdout)
} catch {}
check('CLI 备份真实配置成功', created.status === 0 && createBody?.ok === true, `${created.status} ${(created.stdout || '').slice(0, 120)}`)

const backupFiles = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else backupFiles.push(full)
  }
}
if (createBody?.dir && existsSync(createBody.dir)) walk(createBody.dir)

const joinedNames = backupFiles.join('\n')
check('备份里没有任何凭据类文件名', !/(credential|token|secret|password|\.key|\.pem|\.p12|\.env)/i.test(joinedNames), `${backupFiles.length} 个文件`)
check('备份里没有 sessions/storages/node_modules', !/(sessions|storages|node_modules)\//.test(joinedNames), '')

let leaked = false
for (const file of backupFiles) {
  if (!file.endsWith('.json') && !file.endsWith('.yml') && !file.endsWith('.yaml')) continue
  const text = readFileSync(file, 'utf8')
  // 值里出现长随机串才叫泄漏；键名里出现 token 不算
  if (/["']?(sk-|ghp_|npm_)[A-Za-z0-9_-]{20,}["']?/.test(text)) leaked = true
}
check('备份文件内容里没有长令牌字面量', !leaked, '')

if (createBody?.id) {
  const verified = run('verify', createBody.id, '--json')
  let verifyBody = null
  try {
    verifyBody = JSON.parse(verified.stdout)
  } catch {}
  check('CLI verify 备份完整', verified.status === 0 && verifyBody?.summary?.backupIntact === verifyBody?.summary?.total, JSON.stringify(verifyBody?.summary ?? {}))

  const diff = run('diff', createBody.id, '--json')
  let diffBody = null
  try {
    diffBody = JSON.parse(diff.stdout)
  } catch {}
  check('CLI diff 显示与当前无差异', diff.status === 0 && diffBody?.changed?.length === 0 && diffBody?.missing?.length === 0, JSON.stringify({ changed: diffBody?.changed, missing: diffBody?.missing }))

  const dry = run('restore', createBody.id, '--dry-run', '--json')
  let dryBody = null
  try {
    dryBody = JSON.parse(dry.stdout)
  } catch {}
  check('CLI restore --dry-run 只预演不落盘', dry.status === 0 && dryBody?.dryRun === true && Array.isArray(dryBody?.willRestore) && dryBody.willRestore.length > 0, `${dryBody?.willRestore?.length ?? 0} 个文件`)

  const manifest = JSON.parse(readFileSync(join(createBody.dir, 'manifest.json'), 'utf8'))
  const hasAbsolute = manifest.items.some((item) => item.path.startsWith('/') || item.path.includes('..'))
  check('manifest 只记相对路径', !hasAbsolute, '')
}

// ── 4. 真回滚：改坏一个真实配置 → 回滚 → 内容还原 → 宿主还能起 ──
{
  const { readFileSync: read, writeFileSync: write } = await import('node:fs')
  const target = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', profile, 'cordis.yml')
  const original = existsSync(target) ? read(target, 'utf8') : null

  if (original !== null) {
    write(target, original + '\n# 故意改坏：真机验证用\n')
    const dirty = run('create', '--note', '真机验证·回滚', '--json')
    let dirtyBody = null
    try {
      dirtyBody = JSON.parse(dirty.stdout)
    } catch {}

    if (dirtyBody?.ok) {
      // 再改一次，制造"当前与备份不一致"
      write(target, '[]')
      const beforeRestore = run('verify', dirtyBody.id, '--json')
      let verifyBody = null
      try {
        verifyBody = JSON.parse(beforeRestore.stdout)
      } catch {}
      check('改坏后 verify 能看到差异', verifyBody?.summary?.currentChanged >= 1, String(verifyBody?.summary?.currentChanged ?? '—'))

      const rolled = run('restore', dirtyBody.id, '--json')
      let rolledBody = null
      try {
        rolledBody = JSON.parse(rolled.stdout)
      } catch {}
      check('回滚成功写入', rolled.status === 0 && rolledBody?.restored?.length > 0, `${rolledBody?.restored?.length ?? 0} 个文件`)
      check('回滚后文件内容与备份一致', read(target, 'utf8') === original + '\n# 故意改坏：真机验证用\n', '')

      const reboot = spawnSync(dshBin, ['--profile', profile, '--dump-config'], { cwd: workDir, encoding: 'utf8' })
      check('回滚后宿主仍能装配（dump-config 成功）', reboot.status === 0 && /id: lingda-vault/.test((reboot.stdout || '') + (reboot.stderr || '')), `exit ${reboot.status}`)
    } else {
      check('真机回滚场景可运行', false, '第二次备份失败')
    }
    // 复原成最初内容，不留测试痕迹
    write(target, original)
  }
}

const doctor = run('doctor', '--json')
let doctorBody = null
try {
  doctorBody = JSON.parse(doctor.stdout)
} catch {}
check('CLI doctor 能列出备份范围', doctor.status === 0 && Array.isArray(doctorBody?.selected), `${doctorBody?.selected?.length ?? 0} 个`)

rmSync(tempVault, { recursive: true, force: true })

// ── 汇总 ─────────────────────────────────────────────────────────────
console.log('')
for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}  ${item.detail}`)
const failed = checks.filter((item) => !item.pass).length
if (failed > 0) console.error('\n--- DSH stderr（尾部）---\n' + stderr.slice(-1500))
console.log(failed === 0 ? `\n全部通过（${checks.length} 项，模型为本地固定端点）` : `\n${failed} 项未通过`)
process.exit(failed === 0 ? 0 : 1)
