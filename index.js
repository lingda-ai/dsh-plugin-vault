/**
 * @lingda-ai/dsh-plugin-vault —— 机库：备份与回滚。
 *
 * 定位：`~/.dsh` 是你的机库。装插件、改 profile、换模型，一旦改出问题，
 * 你需要一个"回到上一次能用的状态"的按钮——而且它不该要求你记得当初改了什么。
 *
 * 边界（刻意收窄）：
 *   - 只备份**配置类**文件（profile/package.json、补丁层、settings、app-patches）；
 *   - 不备份凭据、会话、存储、node_modules；
 *   - HTTP 只读，写操作（备份 / 回滚）走 CLI，留得下审计痕迹。
 *
 * 装配经验（真机踩过）：
 *   cordis 的服务必须"声明了依赖才能用"。`ctx.tools` 在没 inject 的情况下直接取会抛
 *   `cannot get property "tools" without inject`——如果外面套 try 吞掉，表现就是
 *   "插件装上了、工具却不存在"，而且不报错。所以这里一律走 `ctx.inject([...])`。
 */
import { join } from 'node:path'
import { createVault } from './lib/vault.js'
import { rejectUntrusted } from './lib/admission.js'
import { dshHomeOf, DEFAULT_INCLUDE } from './lib/scope.js'
import { createApi, handleRequest, API_PREFIX } from './lib/route.js'
import { createVaultTool } from './lib/tool.js'

export const name = '@lingda-ai/dsh-plugin-vault'

/** 不强制依赖任何服务：没有 webServer / tools 也能备份、回滚（走 CLI）。 */
export const inject = []

const SERVICE_KEY = 'vault'

export function apply(ctx, config = {}) {
  let connection = null
  const home = config.home ?? dshHomeOf()
  const vaultDir = config.vaultDir ?? join(home, 'ops', 'vault')

  const vault = createVault({ home, vaultDir, keep: config.keep, now: config.now })
  const api = createApi({ vault })
  const route = {
    kind: 'prefix',
    path: API_PREFIX,
    handler: (req, res) => {
      if (rejectUntrusted(req, res, connection)) return
      return handleRequest(api, req, res)
    },
  }

  // 0.3 的运行时 ctx.inject([...], cb) 只对调用时已存在的服务生效，晚到的
  // webServer / tools 不会触发回调。改为监听服务注册事件，按名称晚绑定。
  const watch = (serviceName, handler) => {
    let last = null
    try {
      const current = typeof ctx.get === 'function' ? ctx.get(serviceName) : null
      if (current) { last = current; handler(current) }
    } catch {}
    if (typeof ctx.on === 'function') {
      const off = ctx.on('internal/service', (changed, value) => {
        if (changed !== serviceName || !value || value === last) return
        last = value
        handler(value)
      })
      if (typeof ctx.effect === 'function') ctx.effect(() => off)
    }
  }

  watch('connection', (value) => { connection = value })
  watch('webServer', (webServer) => {
    if (!webServer || typeof webServer.register !== 'function') return
    const dispose = webServer.register(route)
    if (typeof ctx.effect === 'function') ctx.effect(() => () => { try { dispose?.() } catch {} })
  })
  watch('tools', (registry) => {
    if (registry && typeof registry.register === 'function') {
      registry.register(createVaultTool({ vault }))
    }
  })

  try {
    if (typeof ctx.provide === 'function' && !(typeof ctx.get === 'function' && ctx.get(SERVICE_KEY))) {
      ctx.provide(SERVICE_KEY, {
        list: () => vault.list(),
        verify: (id) => vault.verify(id),
        diff: (id) => vault.diff(id),
        diagnostics: () => ({ home, vaultDir, include: DEFAULT_INCLUDE }),
      })
    }
  } catch {
    /* 重复装配（HMR）会抛，忽略 */
  }

  return {
    list: () => vault.list(),
    diagnostics: () => ({ home, vaultDir }),
  }
}
