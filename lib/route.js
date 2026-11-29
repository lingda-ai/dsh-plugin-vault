/**
 * 机库的只读 HTTP 面。写操作（创建备份、回滚）**故意不开放 HTTP**：
 * 回滚会覆盖用户文件，必须由人在终端里显式敲一次，才能在日志里留下"谁在什么时候动过"。
 */
export const API_PREFIX = '/dsh-vault/api'

export function createApi({ vault }) {
  return {
    list() {
      const items = vault.list()
      return {
        ok: true,
        vaultDir: vault.vaultDir,
        home: vault.home,
        backups: items,
        policy: {
          excludes: ['credentials', '*token*', '*secret*', '*.key', '.env', 'sessions', 'storages', 'node_modules'],
          keeps: '默认保留最近 10 份',
        },
      }
    },
    verify(id) {
      return vault.verify(id)
    },
    diff(id) {
      return vault.diff(id)
    },
    manifest(id) {
      const manifest = vault.readManifest(id)
      if (manifest === null) return { ok: false, error: `找不到备份 ${id}` }
      return { ok: true, manifest }
    },
  }
}

export function handleRequest(api, req, res) {
  const send = (body) => {
    const text = JSON.stringify(body)
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text),
    })
    res.end(text)
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send({ ok: false, error: '机库只提供只读查询；回滚请在终端执行 npx @lingda-ai/dsh-plugin-vault restore <id>' })
    return
  }

  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    send({ ok: false, error: '请求地址不合法' })
    return
  }

  const id = url.searchParams.get('verify') ?? url.searchParams.get('diff') ?? url.searchParams.get('manifest')
  try {
    if (url.searchParams.has('list')) send(api.list())
    else if (url.searchParams.has('verify')) send(id === null ? { ok: false, error: '缺少备份 id' } : api.verify(id))
    else if (url.searchParams.has('diff')) send(id === null ? { ok: false, error: '缺少备份 id' } : api.diff(id))
    else if (url.searchParams.has('manifest')) send(id === null ? { ok: false, error: '缺少备份 id' } : api.manifest(id))
    else send({ ok: false, error: '未知查询：用 list / verify / diff / manifest' })
  } catch (error) {
    send({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
