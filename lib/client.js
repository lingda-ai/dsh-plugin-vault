/**
 * @lingda-ai/dsh-plugin-vault —— Client 半（右侧栏「机库」tab）
 *
 * 契约同套件其它两件：classic script、一次 __ModuleLoader__.load()、
 * sidebarRightTabs.register + slots.inject 两个座位。
 *
 * 这一屏只读：备份与回滚都在终端（dsh-vault），面板负责"让你看懂现在处于什么状态、
 * 以及真要退回去时该敲哪一行"。
 */

window.__ModuleLoader__.load({
  id: '@lingda-ai/dsh-plugin-vault',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const ID = '@lingda-ai/dsh-plugin-vault'
    const KIND = 'vault.hangar'
    const API = '/dsh-vault/api'

    const C = {
      t1: '#1f2733', t2: '#5a6472', t3: '#64707f', t4: '#8a93a0',
      hair: '#eef1f5', card: '#fafbfd', green: '#2f7d64', amber: '#c98a12', red: '#b4453c', blue: '#2f6feb',
    }

    const DICT = {
      zh: {
        title: '机库',
        guideDesc: '备份与回滚：改坏了能退回去，且知道退到哪一份',
        refresh: '刷新',
        loading: '正在读机库…',
        empty: '机库还是空的',
        emptyBody: '先给现在这份能用的配置拍一张。终端执行一次即可，之后每次装插件前跑一次更稳妥。',
        emptyCmd: 'npx @lingda-ai/dsh-plugin-vault create',
        errTitle: '机库读不出来',
        latest: '最近一份',
        intact: '完整',
        broken: '不一致',
        changed: '已改',
        missing: '缺失',
        added: '新增',
        none: '无',
        diffTitle: '当前配置 vs 这一份',
        history: '历史备份',
        restore: '要退回去，在终端执行',
        restoreNote: '回滚前会自动把当前状态再备一份，点错了也能退回',
        notBackedUp: '不备份：凭据 / 会话 / 存储 / node_modules',
        files: '{n} 个文件',
        open: '查看',
      },
      en: {
        title: 'Hangar',
        guideDesc: 'Backups and rollback: if a change breaks things, you know which snapshot to return to',
        refresh: 'Refresh',
        loading: 'Reading hangar…',
        empty: 'The hangar is empty',
        emptyBody: 'Snapshot the config that works today. One command in the terminal; run it again before installing plugins.',
        emptyCmd: 'npx @lingda-ai/dsh-plugin-vault create',
        errTitle: 'Hangar unavailable',
        latest: 'Latest',
        intact: 'intact',
        broken: 'mismatch',
        changed: 'changed',
        missing: 'missing',
        added: 'added',
        none: 'none',
        diffTitle: 'Current config vs this snapshot',
        history: 'History',
        restore: 'To roll back, run',
        restoreNote: 'A fresh snapshot of the current state is taken first, so a wrong click is recoverable',
        notBackedUp: 'Never backed up: credentials / sessions / storages / node_modules',
        files: '{n} files',
        open: 'View',
      },
    }

    let T = DICT.zh

    function getService(ctx, name) {
      try {
        if (ctx && typeof ctx.get === 'function') return ctx.get(name) ?? null
        return (ctx && ctx[name]) ?? null
      } catch {
        return null
      }
    }

    // 语言策略：跟随宿主，中文兜底。
    // 1) localStorage 显式覆盖（运维/调试用，优先级最高）
    // 2) 宿主 locale 服务快照（0.2.x 的 ctx.locale.getSnapshot().active，用户在设置里切语言即生效）
    // 3) <html lang>（宿主会把当前语言同步到文档上）
    // 4) navigator.language（浏览器语言）
    // 5) 都判不出来 → 中文（套件主用户是中国团队）
    // 只支持 zh / en 两本字典，其它语种一律回落英文，避免中文正文混进日/法界面。
    function serviceOf(ctx, name) {
      try {
        if (ctx && typeof ctx.get === 'function') {
          const value = ctx.get(name)
          if (value) return value
        }
      } catch { /* 服务未注册 */ }
      try { return (ctx && ctx[name]) || null } catch { return null }
    }

    function hostLocaleId(ctx) {
      const svc = serviceOf(ctx, 'locale')
      if (!svc) return ''
      try {
        if (typeof svc.getSnapshot === 'function') {
          const snap = svc.getSnapshot()
          if (snap && (snap.active || snap.id)) return String(snap.active || snap.id)
        }
        if (typeof svc.id === 'string') return svc.id
        if (typeof svc.getLocale === 'function') {
          const value = svc.getLocale()
          if (typeof value === 'string') return value
          if (value && value.id) return String(value.id)
        }
      } catch { /* 快照读失败就往下走 */ }
      return ''
    }

    function pickLocale(id) {
      if (!id) return ''
      return /^zh/i.test(id) ? 'zh' : 'en'
    }

    function detectLocale(ctx) {
      let override = ''
      try {
        for (const key of ['dsh.locale', 'dsh-locale', 'locale']) {
          const value = localStorage.getItem(key)
          if (value) { override = value; break }
        }
      } catch { override = '' }
      if (override) return pickLocale(override)

      const host = hostLocaleId(ctx)
      if (host) return pickLocale(host)

      let docLang = ''
      try { docLang = (document.documentElement && document.documentElement.lang) || document.lang || '' } catch { docLang = '' }
      if (docLang) return pickLocale(docLang)

      let navLang = ''
      try { navLang = navigator.language || '' } catch { navLang = '' }
      if (navLang) return pickLocale(navLang)

      return 'zh'
    }

    // 宿主切语言不必重开页面：订阅 locale 变更 → 重算 T → 通知已挂载的面板重渲染
    const localeListeners = new Set()
    function useLocaleTick() {
      const [, setTick] = useState(0)
      useEffect(() => {
        const listener = () => setTick((n) => n + 1)
        localeListeners.add(listener)
        return () => { localeListeners.delete(listener) }
      }, [])
    }

    function followHostLocale(ctx) {
      const svc = serviceOf(ctx, 'locale')
      if (!svc || typeof svc.subscribe !== 'function') return
      const refresh = () => {
        T = DICT[detectLocale(ctx)] || DICT.zh
        for (const listener of [...localeListeners]) {
          try { listener() } catch { /* 面板已卸载 */ }
        }
      }
      try {
        ctx.effect(() => svc.subscribe(refresh), 'locale: follow host locale')
      } catch {
        const off = svc.subscribe(refresh)
        if (typeof off === 'function' && typeof ctx.on === 'function') ctx.on('dispose', off)
      }
    }
    // 备份 id 形如 20261129-230801（可带 -2 后缀），列表里显示成人读时间
    function stampLabel(id) {
      const m = /^(\d{4})(\d{2})(\d{2})-([\d]{2})(\d{2})/.exec(String(id || ''))
      if (!m) return String(id || '')
      return `${m[2]}/${m[3]} ${m[4]}:${m[5]}`
    }

    function clockOf(at) {
      if (!Number.isFinite(at)) return '—'
      const d = new Date(at)
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    function kb(bytes) {
      if (!Number.isFinite(bytes)) return '—'
      if (bytes < 1024) return bytes + 'B'
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + 'KB'
      return (bytes / 1024 / 1024).toFixed(1) + 'MB'
    }

    async function getJson(query, signal) {
      const response = await fetch(API + '?' + query, { signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const data = await response.json()
      if (!data || data.ok !== true) throw new Error((data && data.error) || '查询失败')
      return data
    }

    function Code(props) {
      return h('div', {
        style: {
          marginTop: 6, padding: '7px 9px', background: '#f5f7fa', borderRadius: 7,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 10.5,
          color: C.t1, wordBreak: 'break-all', lineHeight: 1.6,
        },
      }, props.text)
    }

    function Tag(props) {
      const color = props.tone === 'ok' ? C.green : props.tone === 'warn' ? C.amber : props.tone === 'bad' ? C.red : C.t3
      return h('span', {
        style: {
          fontSize: 10, padding: '1px 6px', borderRadius: 4, color,
          background: props.tone === 'ok' ? '#edf6f1' : props.tone === 'warn' ? '#fdf7ec' : props.tone === 'bad' ? '#fbeeec' : '#f2f4f8',
        },
      }, props.text)
    }

    function Panel() {
      useLocaleTick()
      const [data, setData] = useState(null)
      const [verify, setVerify] = useState(null)
      const [diff, setDiff] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)
      const [tick, setTick] = useState(0)
      const [picked, setPicked] = useState(null)
      const alive = useRef(true)

      useEffect(() => () => { alive.current = false }, [])

      useEffect(() => {
        const controller = new AbortController()
        setLoading(true)
        getJson('list=1', controller.signal)
          .then((payload) => {
            if (!alive.current) return
            setData(payload)
            setError(null)
            setLoading(false)
            const first = (payload.backups || []).find((item) => !item.broken)
            setPicked((current) => current ?? (first ? first.id : null))
          })
          .catch((cause) => {
            if (cause && cause.name === 'AbortError') return
            if (!alive.current) return
            setError(cause.message || '读取失败')
            setLoading(false)
          })
        return () => controller.abort()
      }, [tick])

      // 选中某个备份后再取校验与差异：两个请求都便宜，但只在需要时才发
      useEffect(() => {
        if (!picked) {
          setVerify(null)
          setDiff(null)
          return undefined
        }
        const controller = new AbortController()
        getJson('verify=' + encodeURIComponent(picked), controller.signal)
          .then((payload) => { if (alive.current) setVerify(payload) })
          .catch(() => {})
        getJson('diff=' + encodeURIComponent(picked), controller.signal)
          .then((payload) => { if (alive.current) setDiff(payload) })
          .catch(() => {})
        return () => controller.abort()
      }, [picked, tick])

      const refresh = useCallback(() => setTick((n) => n + 1), [])

      const head = h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 8px',
          borderBottom: '1px solid ' + C.hair,
        },
      },
      h('span', { style: { fontSize: 13, fontWeight: 600, color: C.t1, whiteSpace: 'nowrap' } }, T.title),
      data
        ? h('span', {
          style: {
            fontSize: 10.5, color: C.t3, border: '1px solid #e1e6ee', borderRadius: 999,
            padding: '1px 7px', whiteSpace: 'nowrap',
          },
        }, T.files.replace('{n}', String((data.backups || []).length)))
        : null,
      h('button', {
        type: 'button',
        onClick: refresh,
        style: {
          marginLeft: 'auto', border: '1px solid #d8dee7', background: '#fff',
          borderRadius: 7, padding: '3px 9px', fontSize: 11.5, color: C.t2, cursor: 'pointer',
        },
      }, T.refresh),
      )

      let body
      if (loading && !data) {
        body = h('div', { style: { padding: '16px 14px', fontSize: 11.5, color: C.t3 } }, T.loading)
      } else if (error) {
        body = h('div', { style: { padding: '16px 14px' } },
          h('div', { style: { fontSize: 13, fontWeight: 600, color: C.t1, marginBottom: 6 } }, T.errTitle),
          h('div', { style: { fontSize: 11.5, color: C.t2, lineHeight: 1.7 } }, error))
      } else if (data && (data.backups || []).length === 0) {
        body = h('div', { style: { padding: '18px 14px 14px' } },
          h('div', { style: { fontSize: 14, fontWeight: 600, color: C.t1, marginBottom: 6 } }, T.empty),
          h('div', { style: { fontSize: 11.5, lineHeight: 1.7, color: C.t2 } }, T.emptyBody),
          h(Code, { text: T.emptyCmd }))
      } else if (data) {
        const backups = data.backups || []
        const current = backups.find((item) => item.id === picked) || backups[0]
        const summary = verify ? verify.summary : null
        const intact = summary ? summary.backupIntact === summary.total : null

        body = h('div', null,
          h('div', { style: { padding: '12px 14px 0' } },
            h('div', {
              style: { background: '#fff', border: '1px solid #e9edf3', borderRadius: 10, padding: '10px 11px' },
            },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { style: { fontSize: 10.5, color: C.t3, whiteSpace: 'nowrap' } }, T.latest),
              h('span', {
                style: { fontSize: 13.5, fontWeight: 600, color: C.t1, whiteSpace: 'nowrap' },
                title: current ? current.id : '',
              }, current ? stampLabel(current.id) : '—'),
              intact === null ? null : h('span', { style: { marginLeft: 'auto' } },
                h(Tag, { tone: intact ? 'ok' : 'bad', text: intact ? T.intact : T.broken })),
            ),
            current
              ? h('div', { style: { marginTop: 5, fontSize: 10.5, color: C.t3 } },
                T.files.replace('{n}', String(current.files)) + ' · ' + kb(current.bytes))
              : null,
            ),
          ),

          diff
            ? h('div', { style: { padding: '10px 14px 0' } },
              h('div', { style: { fontSize: 11, fontWeight: 600, color: C.t1, borderTop: '1px solid ' + C.hair, paddingTop: 8 } }, T.diffTitle),
              [
                [T.changed, diff.changed, diff.changed.length ? 'warn' : null],
                [T.missing, diff.missing, diff.missing.length ? 'bad' : null],
                [T.added, diff.added, null],
              ].map(([label, list, tone], index) => h('div', {
                key: index,
                style: { display: 'flex', gap: 8, padding: '4px 0', alignItems: 'baseline' },
              },
              h('span', { style: { width: 34, flex: 'none', fontSize: 11, color: C.t3 } }, label),
              h('span', { style: { flex: 1, minWidth: 0, fontSize: 11, color: C.t2 } },
                list.length === 0 ? T.none : list.slice(0, 4).join('、') + (list.length > 4 ? ` +${list.length - 4}` : '')),
              tone ? h(Tag, { tone, text: String(list.length) }) : null,
              )))
            : null,

          h('div', { style: { padding: '10px 14px 0' } },
            h('div', { style: { fontSize: 11, fontWeight: 600, color: C.t1, borderTop: '1px solid ' + C.hair, paddingTop: 8 } }, T.history),
            backups.slice(0, 6).map((item) => h('div', {
              key: item.id,
              onClick: () => setPicked(item.id),
              style: {
                display: 'flex', gap: 8, padding: '7px 0', alignItems: 'center', cursor: 'pointer',
                opacity: picked === item.id ? 1 : 0.72,
              },
            },
            h('span', {
              style: {
                width: 6, height: 6, flex: 'none', borderRadius: 999,
                background: picked === item.id ? C.blue : '#d5dbe4',
              },
            }),
            h('span', {
              style: { flex: 1, minWidth: 0, fontSize: 11.5, color: C.t2, fontVariantNumeric: 'tabular-nums' },
              title: item.id + (item.broken ? '（损坏）' : ''),
            }, stampLabel(item.id)),
            h('span', { style: { fontSize: 10.5, color: C.t4, fontVariantNumeric: 'tabular-nums' } }, kb(item.bytes)),
            ))),

          h('div', { style: { padding: '10px 14px 4px' } },
            h('div', { style: { fontSize: 11, fontWeight: 600, color: C.t1, borderTop: '1px solid ' + C.hair, paddingTop: 8 } }, T.restore),
            h(Code, { text: picked ? 'npx @lingda-ai/dsh-plugin-vault restore ' + picked : 'npx @lingda-ai/dsh-plugin-vault list' }),
            h('div', { style: { marginTop: 5, fontSize: 10.5, color: C.t4, lineHeight: 1.6 } }, T.restoreNote)))
      }

      const foot = h('div', {
        style: { padding: '10px 14px 12px', fontSize: 10.5, lineHeight: 1.65, color: C.t4 },
      }, T.notBackedUp)

      return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0 } }, head, body, foot)
    }

    function makeTitle() {
      return function Title() {
        useLocaleTick()
        return h('span', { style: { fontSize: 12, fontWeight: 600, color: C.t1 } }, T.title)
      }
    }

    function apply(ctx) {
      if (!ctx) return
      T = DICT[detectLocale(ctx)] || DICT.zh
      followHostLocale(ctx)

      const tabs = getService(ctx, 'sidebarRightTabs')
      const slots = getService(ctx, 'slots')
      let disposers = []

      if (tabs && typeof tabs.register === 'function') {
        try {
          disposers.push(tabs.register({
            id: ID,
            kind: KIND,
            title: () => T.title,
            priority: 'extension',
            keepMounted: false,
            guide: [{ id: 'vault.open', order: 60, title: () => T.title, description: () => T.guideDesc }],
          }))
        } catch (error) {
          console.warn('[vault] 右栏 tab 登记失败：', error)
        }
      }

      if (slots && typeof slots.inject === 'function' && typeof slots.register === 'function') {
        try {
          disposers.push(slots.inject('sidebar.right.pane.tab', () =>
            slots.register({ name: 'sidebar.right.pane.tab', key: ID }, Panel)))
          disposers.push(slots.inject('sidebar.right.pane.tab.title', () =>
            slots.register({ name: 'sidebar.right.pane.tab.title', key: ID }, makeTitle())))
        } catch (error) {
          console.warn('[vault] 面板挂载失败：', error)
        }
      }

      const cleanup = () => {
        for (const dispose of disposers) {
          try {
            dispose && dispose()
          } catch {}
        }
        disposers = []
      }
      if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
      else if (typeof ctx.on === 'function') ctx.on('dispose', cleanup)
    }

    return {
      inject: ['sidebarRightTabs'],
      apply,
      __test: { clockOf, kb, detectLocale, hostLocaleId, pickLocale, DICT, apply },
    }
  },
})
