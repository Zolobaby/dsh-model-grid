/**
 * dsh-model-grid — browser half（版本 A 壳体 + 版本 B 供应商分行 + 供应商隐藏折叠区）。
 *
 * 设计边界（刻意为之）：
 *   - 只调用 ctx.modelDirectories 公开服务；
 *   - 跟随宿主主题：body[data-ds-dark-theme] 存在即深色，CSS 变量两套；
 *   - 用途标签：内置启发式给初值，用户在面板里逐格校正，存 localStorage；
 *   - 隐藏供应商：存 localStorage，被隐藏的收进底部折叠区，可随时恢复。
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-grid',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef, useSyncExternalStore, useCallback } = React

    /* ------------------------------------------------------------------ *
     * 用途标签
     * ------------------------------------------------------------------ */

    const ROLES = [
      { id: 'code', label: '代码', hint: '写代码、改代码、重构' },
      { id: 'reason', label: '推理', hint: '复杂分析、多步推理、长链条判断' },
      { id: 'vision', label: '视觉', hint: '读图、截图、界面识别' },
      { id: 'long', label: '长文', hint: '长上下文、整份文档' },
      { id: 'daily', label: '日常', hint: '短对话、快速问答、日常整理' },
    ]
    const ROLE_BY_ID = new Map(ROLES.map((r) => [r.id, r]))
    const TAG_STORAGE_KEY = 'dsh-model-grid.roles.v1'

    const CREDIT_STORAGE_KEY = 'dsh-model-grid.credit-state.v1'
    const CREDIT_TTL_MS = 24 * 60 * 60 * 1000

    function isCreditFailure(error) {
      const message = typeof error === 'string' ? error : String(error?.message || '')
      return /\bno credits remaining\b|\binsufficient_quota\b|\b(?:insufficient|exhausted) (?:credit|balance)|\bcredit balance (?:is )?too low\b|余额不足|余额已用尽/i.test(message)
        || error?.code === 'insufficient_quota'
    }

    /** Store only provider ids, timestamps and a credit-exhaustion flag, never error text or credentials. */
    function createCreditStore(storage, clock = Date.now) {
      let records = {}
      let blocked = []
      const listeners = new Set()
      const read = () => {
        try {
          const value = storage?.getItem ? JSON.parse(storage.getItem(CREDIT_STORAGE_KEY) || '{}') : records
          if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
          return Object.fromEntries(Object.entries(value).filter(([id, row]) =>
            id.length > 0 && id.length < 200 && row && typeof row.exhausted === 'boolean'
            && Number.isFinite(row.time) && row.time > Math.max(0, clock() - CREDIT_TTL_MS) && row.time <= clock() + 300000).slice(-200))
        } catch { return {} }
      }
      const publish = (persist = true) => {
        blocked = Object.keys(records).filter(id => records[id].exhausted)
        if (persist) { try { storage?.setItem(CREDIT_STORAGE_KEY, JSON.stringify(records)) } catch {} }
        listeners.forEach(listener => listener())
      }
      records = read()
      publish(false)
      return {
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
        getSnapshot: () => blocked,
        record: (provider, time, exhausted) => {
          if (typeof provider !== 'string' || !provider || provider === 'FallbacksChain'
            || !Number.isFinite(time) || time <= Math.max(0, clock() - CREDIT_TTL_MS) || time > clock() + 300000) return
          const id = provider
          if (time <= (records[id]?.time || 0)) return
          records = { ...records, [id]: { time, exhausted } }
          publish()
        },
        restore: () => {
          records = Object.fromEntries(Object.entries(records).map(([id, row]) =>
            [id, { time: Math.max(clock(), row.time + 1), exhausted: false }]))
          publish()
        },
        reload: () => { records = read(); publish(false) },
      }
    }

    let creditStorage
    try { creditStorage = window.localStorage } catch {}
    const creditStore = createCreditStore(creditStorage)

    /** Follow actual request headers, never infer a billing account from a model's name. */
    function observeCreditEvents(source, store) {
      if (!source?.subscribe || !source?.getSnapshot) return () => {}
      let provider
      const consume = entries => {
        for (const entry of entries || []) {
          const event = entry.type === 'event' ? entry.event : undefined
          if (!event) continue
          if (event.type === 'request/header') provider = event.data?.header?.config?.provider
          if (!provider) continue
          if (event.type === 'turn/end' && event.data?.reason?.kind === 'error'
            && isCreditFailure(event.data.reason.error)) store.record(provider, event.time, true)
          if (event.type === 'assistant/message' && !event.data?.interrupted)
            store.record(provider, event.time, false)
        }
      }
      consume(source.getSnapshot().entries)
      return source.subscribe(() => {
        const snapshot = source.getSnapshot()
        if (snapshot.change?.kind === 'append') consume(snapshot.change.entries)
        else if (['replace', 'prepend', 'settle-assistant'].includes(snapshot.change?.kind)) { provider = undefined; consume(snapshot.entries) }
      })
    }

    function displayRoles(roles, visual = false, editMode = false) {
      return ROLES.map(r => r.id).filter(r => roles.includes(r)
        && (editMode || !visual || r !== 'vision'))
    }

    function readUserRoles() {
      try {
        const raw = window.localStorage.getItem(TAG_STORAGE_KEY)
        if (!raw) return {}
        const parsed = JSON.parse(raw)
        return parsed && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    function writeUserRoles(map) {
      try {
        window.localStorage.setItem(TAG_STORAGE_KEY, JSON.stringify(map))
      } catch {
        /* localStorage 不可用时不影响本次会话内渲染 */
      }
    }

    /** 名字里明确命中才给标签，认不出就给一个兜底，不瞎猜。 */
    function heuristicRoles(providerId, model) {
      const s = [providerId, model.id, model.name].filter(Boolean).join(' ').toLowerCase()
      const out = []
      if (/(vision|vlm|-vl\b|vl-|omni|multimodal|\bimage\b|gpt-4o|gemini|claude-3|claude-sonnet|claude-opus)/.test(s)) out.push('vision')
      if (/(coder|coding|codex|code-|-code\b|devstral|codestral)/.test(s)) out.push('code')
      if (/(reason|\br1\b|thinking|think|-o1\b|-o3\b|deepseek-v4-pro|deepseek-v41\b|-pro\b|opus)/.test(s)) out.push('reason')
      if (/(flash|mini|turbo|lite|-air\b|nano|small|haiku|instant)/.test(s)) out.push('daily')
      if (/(128k|200k|256k|1m\b|long-context|gemini)/.test(s)) out.push('long')
      if (out.length === 0) out.push(model.reasoning === undefined ? 'daily' : 'reason')
      return Array.from(new Set(out))
    }

    /**
     * 模型显示名：提供商简名已经在左侧标出，名字里重复的那段裁掉，省空间。
     */
    function shortName(group, model) {
      if (group.id === 'FallbacksChain') return '自动选择 · 失败时切换备用'
      const raw = (model.name || model.id || '').replace(/\s*\(modlens vision\)/ig, '')
      const pool = (((group && group.id) || '') + ' ' + ((group && group.name) || '')).toLowerCase()
        .split(/[^a-z0-9]+/).filter((w) => w.length >= 3)
      const lower = raw.toLowerCase()
      for (const word of pool) {
        if (!lower.startsWith(word)) continue
        let rest = raw.slice(word.length).replace(/^[-_.\s/·]+/, '')
        if (rest.length >= 2) return rest
      }
      return raw
    }

    function resolveRoles(providerId, model, userMap) {
      const key = `${providerId}/${model.id}`
      const user = userMap[key]
      if (Array.isArray(user)) return user.filter((id) => ROLE_BY_ID.has(id))
      return heuristicRoles(providerId, model)
    }

    /** 目录分组 → 可渲染的分节（过滤 + 用途解析）。纯函数，便于离线验证。 */
    function filterSections(groups, query, roleFilter, userMap) {
      const q = String(query || '').trim().toLowerCase()
      const rolesFilter = Array.isArray(roleFilter) ? roleFilter : []
      const out = []
      for (const group of (Array.isArray(groups) ? groups : [])) {
        const models = []
        for (const model of (group.models || [])) {
          const roles = resolveRoles(group.id, model, userMap || {})
          if (rolesFilter.length > 0 && !roles.some((r) => rolesFilter.includes(r))) continue
          if (q) {
            const pm = providerMeta(group)
            const roleLabels = roles.map((r) => (ROLE_BY_ID.get(r) && ROLE_BY_ID.get(r).label) || '').join(' ')
            const hay = `${roles.includes('vision') ? '读图 看图 辅助读图 视觉增强' : ''} ${group.name || ''} ${group.id} ${pm.short} ${pm.display} ${model.id} ${model.name} ${roles.join(' ')} ${roleLabels}`.toLowerCase()
            if (!hay.includes(q)) continue
          }
          models.push({ model, roles })
        }
        if (models.length > 0) out.push({ group, models })
      }
      return out
    }

    // ModLens is a route variant, not another account. Keep real route ids on
    // every choice; only presentation is merged, never the selection payload.
    function upstreamId(id) {
      if (id === 'deepseek-modlens') return 'deepseek-official'
      return String(id || '').replace(/^modlens-/, '')
    }

    function nativeVision(group, model) {
      // Current ModelCatalogModel omits inputModalities. Only this locally
      // configured official vision route is independently verified as native.
      return model.inputModalities?.includes('image') === true
        || (group.id === 'deepseek-official' && model.id === 'deepseek-v4-flash-vision-exp')
    }

    const PLAN_ROUTES = {
      'zai-coding-cn': 'zai', 'zai-coding': 'zai',
      'minimax-cn': 'minimax', 'minimax': 'minimax',
      'kimi-coding': 'kimi', 'arkcli-agent-plan': 'volcengine',
      'xiaomi': 'mimo', 'xiaomi-token-plan-cn': 'mimo',
      'xiaomi-token-plan-sgp': 'mimo', 'xiaomi-token-plan-ams': 'mimo',
    }
    const WINDOW_LABELS = { fiveHour: '5 小时', '5h': '5 小时', '7d': '周', weekly: '周', monthly: '月', daily: '日', '300time': '短周期', plan: '套餐' }

    function quotaFor(provider, cost, now = Date.now()) {
      const planId = PLAN_ROUTES[upstreamId(provider)]
      const plan = cost && cost.codingPlans && cost.codingPlans[planId]
      const unknown = { planId, known: false, exhausted: false, remaining: null, label: '' }
      if (!plan || !plan.enabled || plan.display === 'off') return unknown
      // A price/billing override to API must not inherit subscription exhaustion.
      if (cost.config?.planBilling?.providers?.[planId] === 'api') return unknown
      const age = now - plan.fetchedAt
      const ttl = Math.max(120000, (Number(plan.refreshMinutes) || 15) * 120000)
      if (plan.status !== 'ok' || !plan.fetchedAt || age < -60000 || age > ttl) {
        return { ...unknown, label: '额度待更新' }
      }
      const windows = []
      let unlimited = false, expired = false
      for (const [name, win] of Object.entries(plan.windows || {})) {
        if (!win || name === 'balance') continue
        if (win.unlimited === true) { unlimited = true; continue }
        if (typeof win.percent !== 'number' || !Number.isFinite(win.percent) || win.percent < 0) continue
        const reset = Date.parse(win.resetsAt)
        if (Number.isFinite(reset) && reset <= now) { expired = true; continue }
        windows.push({ name, remaining: Math.max(0, 100 - win.percent), reset })
      }
      windows.sort((a, b) => a.remaining - b.remaining)
      const tightest = windows[0]
      // A live exhausted weekly/monthly window still blocks a reset short window.
      if (tightest?.remaining === 0) {
        const resets = windows.filter(w => w.remaining === 0 && Number.isFinite(w.reset)).map(w => w.reset)
        return { planId, known: true, exhausted: true, remaining: 0,
          label: '额度已用尽', reset: resets.length ? Math.max(...resets) : null }
      }
      if (expired) return { ...unknown, label: '已到重置时间 · 待更新' }
      if (!tightest) return unlimited ? { ...unknown, known: true, remaining: 100, label: '不限额' } : unknown
      const remaining = Math.min(100, tightest.remaining)
      return { planId, known: true, exhausted: false, remaining,
        label: `剩余 ${Math.round(remaining * 10) / 10}% · ${WINDOW_LABELS[tightest.name] || tightest.name}` }
    }

    function displaySections(groups, query, roleFilter, userMap, hidden, cost, current, now) {
      const filtered = filterSections(groups, query, roleFilter, userMap)
      const sections = new Map()
      for (const section of filtered) {
        const base = upstreamId(section.group.id)
        const manual = hidden.includes(section.group.id)
        // Preserve existing per-route manual hides while merging visible variants.
        const key = base + (manual ? ':hidden' : '')
        if (!sections.has(key)) {
          const group = groups.find(g => g.id === base) || { ...section.group, id: base }
          sections.set(key, { key, group, sourceIds: [], models: [], manual, quota: quotaFor(base, cost, now) })
        }
        const target = sections.get(key)
        target.sourceIds.push(section.group.id)
        for (const entry of section.models) {
          let row = target.models.find(r => r.model.id === entry.model.id)
          if (!row) { row = { model: entry.model, variants: [] }; target.models.push(row) }
          row.variants.push({ ...entry, group: section.group, vision: base !== section.group.id })
        }
      }
      const result = [...sections.values()]
      for (const s of result) {
        if (s.models.some(r => r.variants.some(v => cost?.config?.planBilling?.models?.[`${v.group.id}:${v.model.id}`] === 'api'
          || cost?.config?.planBilling?.models?.[`${s.quota.planId}:${v.model.id}`] === 'api'))) {
          s.quota = { known: false, exhausted: false, remaining: null, label: '含按量模型 · 不自动隐藏' }
        }
        s.current = s.models.some(r => r.variants.some(v => v.group.id === current?.provider && v.model.id === current?.model))
        s.autoHidden = s.quota.exhausted && !s.current
      }
      return result.sort((a, b) => {
        const auto = Number(b.group.id === 'FallbacksChain') - Number(a.group.id === 'FallbacksChain')
        return auto || (b.quota.remaining ?? -1) - (a.quota.remaining ?? -1)
      })
    }

    // Use the cost panel's mounted RPC service. No credentials, duplicate quota
    // queries, private store scraping, or changes to the fallback chain.
    function createCostReader(ctx) {
      let pending = null
      return () => {
        if (pending) return pending
        const service = ctx.get?.('remote.costMeter')
        if (!service?.getState) return Promise.resolve(null)
        pending = (async () => {
          let timer
          try {
            const result = await Promise.race([
              service.getState(),
              new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('quota timeout')), 12000) }),
            ])
            if (!result?.ok) throw new Error('quota unavailable')
            const value = result.value
            return { codingPlans: value.codingPlans || {}, config: { planBilling: value.config?.planBilling } }
          } finally { clearTimeout(timer) }
        })().finally(() => { pending = null })
        return pending
      }
    }

    /* ------------------------------------------------------------------ *
     * 供应商隐藏（持久化）
     * ------------------------------------------------------------------ */

    const HIDDEN_STORAGE_KEY = 'dsh-model-grid.hidden-providers.v1'

    function readHiddenProviders() {
      try {
        const raw = window.localStorage.getItem(HIDDEN_STORAGE_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []
      } catch {
        return []
      }
    }

    function writeHiddenProviders(list) {
      try {
        window.localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify(Array.isArray(list) ? list : []))
      } catch {
        /* ignore */
      }
    }

    /* ------------------------------------------------------------------ *
     * 提供商识别（显示名 + 色点）
     * ------------------------------------------------------------------ */

    const PROVIDER_PALETTE = ['--dmg-p-ds', '--dmg-p-mm', '--dmg-p-km', '--dmg-p-oa', '--dmg-p-zp', '--dmg-p-gm', '--dmg-p-ve', '--dmg-p-xm']

    /** 供应商清晰显示名：左侧分节头用。纯函数，导出供测试。 */
    function providerDisplayName(group) {
      const id = upstreamId(group && group.id).toLowerCase()
      const names = {
        'deepseek-official': 'DeepSeek · 官方 API',
        'deepseek-account': 'DeepSeek · 账号登录',
        'deepseek-alibaba-us-global': group.name || 'DeepSeek',
        'fallbackschain': '自动备用', 'zai-coding-cn': '智谱 · Coding Plan',
        'kimi-coding': 'Kimi · Coding Plan', 'minimax-cn': 'MiniMax · Token Plan',
        'arkcli-agent-plan': '火山方舟 · Coding Plan', 'xiaomi': '小米 · MiMo Plan',
        'chatgpt': group.name || 'ChatGPT', 'claude-code': group.name || 'Claude',
        'grok': group.name || 'Grok', 'gemini': group.name || 'Gemini',
        'xai-oauth': 'xAI Grok · 账号登录',
      }
      if (names[id]) return names[id]
      if (id.startsWith('deepseek')) return group.name || group.id
      if (id.startsWith('minimax')) return 'MiniMax'
      if (id.startsWith('moonshot') || id.startsWith('kimi')) return 'Moonshot'
      if (id.startsWith('openai')) return 'OpenAI'
      if (id.startsWith('xiaomi')) return '小米'
      if (id.startsWith('zai') || id.startsWith('zhipu')) return '智谱'
      if (id.startsWith('grok')) return 'Grok'
      if (id.startsWith('gemini')) return 'Gemini'
      if (id.startsWith('volc') || id.startsWith('ark')) return '火山方舟'
      return (group && (group.name || group.id)) || '?'
    }

    function providerMeta(group) {
      const id = upstreamId((group && group.id) || (group && group.name) || '?').toLowerCase()
      const display = providerDisplayName(group)
      if (id.startsWith('deepseek')) return { short: '深度', display, color: 'var(--dmg-p-ds)' }
      if (id.startsWith('minimax')) return { short: 'Mini', display, color: 'var(--dmg-p-mm)' }
      if (id.startsWith('moonshot') || id.startsWith('kimi')) return { short: 'Kimi', display, color: 'var(--dmg-p-km)' }
      if (id.startsWith('openai')) return { short: 'OAI', display, color: 'var(--dmg-p-oa)' }
      if (id.startsWith('xiaomi')) return { short: '小米', display, color: 'var(--dmg-p-xm)' }
      if (id.startsWith('zai') || id.startsWith('zhipu')) return { short: '智谱', display, color: 'var(--dmg-p-zp)' }
      if (id.startsWith('grok')) return { short: 'Grok', display, color: 'var(--dmg-p-gk)' }
      if (id.startsWith('gemini')) return { short: 'Gem', display, color: 'var(--dmg-p-gm)' }
      if (id.startsWith('volc') || id.startsWith('ark')) return { short: '方舟', display, color: 'var(--dmg-p-ve)' }
      let hash = 0
      for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
      return { short: id.slice(0, 3), display, color: `var(${PROVIDER_PALETTE[hash % PROVIDER_PALETTE.length]})` }
    }

    /* ------------------------------------------------------------------ *
     * 样式：两套（浅色默认 / 深色跟随 body[data-ds-dark-theme]）
     * ------------------------------------------------------------------ */

    const CSS = `
.dmg-root,.dmg-root *,.dmg-root *::before,.dmg-root *::after{box-sizing:border-box}
.dmg-root{
  --dmg-surface:#f9f9fb;--dmg-surface2:rgba(255,255,255,.72);--dmg-hover:rgba(235,237,241,.92);--dmg-inset:rgba(118,118,128,.08);
  --dmg-glass:rgba(248,249,252,.88);--dmg-vision-surface:#eaf0f7;--dmg-vision-hover:#e0e9f3;--dmg-card-border:rgba(60,60,67,.07);
  --dmg-text:#1d1d1f;--dmg-text2:#63636b;--dmg-muted:#787880;
  --dmg-border:rgba(60,60,67,.16);--dmg-border-soft:rgba(60,60,67,.08);
  --dmg-accent:#007aff;--dmg-accent-soft:rgba(37,99,235,.08);--dmg-accent-border:rgba(37,99,235,.32);
  --dmg-shadow:0 16px 56px rgba(0,0,0,.14),0 2px 12px rgba(0,0,0,.04),inset 0 1px 0 rgba(255,255,255,.9);
  --dmg-tag-daily-bg:rgba(118,118,128,.07);--dmg-tag-daily-fg:#63636b;
  --dmg-tag-reason-bg:rgba(115,91,165,.08);--dmg-tag-reason-fg:#735ba5;
  --dmg-tag-code-bg:rgba(48,120,99,.08);--dmg-tag-code-fg:#307863;
  --dmg-tag-vision-bg:rgba(76,111,151,.09);--dmg-tag-vision-fg:#4c6f97;
  --dmg-tag-long-bg:rgba(152,84,104,.08);--dmg-tag-long-fg:#985468;
  --dmg-p-ds:#2563eb;--dmg-p-mm:#e11d48;--dmg-p-km:#0f766e;--dmg-p-oa:#16a34a;--dmg-p-xm:#ea580c;--dmg-p-zp:#7c3aed;--dmg-p-gk:#475569;--dmg-p-gm:#0284c7;--dmg-p-ve:#d97706;
}
body[data-ds-dark-theme] .dmg-root{
  --dmg-surface:#242426;--dmg-surface2:rgba(255,255,255,.045);--dmg-hover:rgba(255,255,255,.085);--dmg-inset:rgba(118,118,128,.18);
  --dmg-glass:rgba(31,31,34,.92);--dmg-vision-surface:#283440;--dmg-vision-hover:#314050;--dmg-card-border:rgba(255,255,255,.06);
  --dmg-text:#eef1f6;--dmg-text2:#9ba4b4;--dmg-muted:#98989f;
  --dmg-border:#2e3440;--dmg-border-soft:#252a35;
  --dmg-accent:#60a5fa;--dmg-accent-soft:rgba(96,165,250,.13);--dmg-accent-border:rgba(96,165,250,.42);
  --dmg-shadow:0 -14px 36px -10px rgba(0,0,0,.55),0 -2px 8px rgba(0,0,0,.35);
  --dmg-tag-daily-bg:rgba(118,118,128,.14);--dmg-tag-daily-fg:#b0b0b8;
  --dmg-tag-reason-bg:rgba(167,139,250,.16);--dmg-tag-reason-fg:#c4b5fd;
  --dmg-tag-code-bg:rgba(52,211,153,.15);--dmg-tag-code-fg:#6ee7b7;
  --dmg-tag-vision-bg:rgba(145,179,214,.12);--dmg-tag-vision-fg:#a4bfdc;
  --dmg-tag-long-bg:rgba(248,113,113,.16);--dmg-tag-long-fg:#fca5a5;
  --dmg-p-ds:#60a5fa;--dmg-p-mm:#fb7185;--dmg-p-km:#2dd4bf;--dmg-p-oa:#4ade80;--dmg-p-xm:#fb923c;--dmg-p-zp:#a78bfa;--dmg-p-gk:#94a3b8;--dmg-p-gm:#38bdf8;--dmg-p-ve:#fbbf24;
}

.dmg-trigger{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:26px;padding:0 8px;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;font-size:12.5px;line-height:1;cursor:pointer;opacity:.86;transition:background .12s,opacity .12s;font-family:inherit}
.dmg-trigger:hover{opacity:1;background:var(--dmg-hover)}
.dmg-trigger[data-open="1"]{opacity:1;background:var(--dmg-accent-soft);border-color:var(--dmg-accent-border)}
.dmg-trigger:focus-visible{outline:2px solid var(--dmg-accent);outline-offset:1px}
.dmg-trigger[data-locked="1"]{opacity:.45;cursor:default}
.dmg-triggerIcon{font-size:12px;opacity:.6;flex:none}
.dmg-triggerName{max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dmg-triggerBadges{display:inline-flex;gap:3px;flex:none}
.dmg-triggerEffort{font-size:11px;opacity:.5;flex:none;white-space:nowrap}
.dmg-triggerChevron{font-size:9px;opacity:.45;flex:none}
.dmg-triggerSpin{width:11px;height:11px;border-radius:50%;border:1.5px solid currentColor;border-top-color:transparent;animation:dmg-spin .7s linear infinite;flex:none}
@keyframes dmg-spin{to{transform:rotate(360deg)}}

.dmg-pop{position:fixed;z-index:2147483000;display:flex;flex-direction:column;max-width:calc(100vw - 24px);border-radius:16px 16px 0 0;overflow:hidden;background:var(--dmg-glass);backdrop-filter:blur(28px) saturate(135%);-webkit-backdrop-filter:blur(28px) saturate(135%);color:var(--dmg-text);border:1px solid var(--dmg-border);border-bottom:none;box-shadow:var(--dmg-shadow);animation:dmg-in .1s ease-out;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",sans-serif}
@keyframes dmg-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}

.dmg-head{display:flex;align-items:center;gap:6px;padding:10px 14px 8px;flex-wrap:nowrap;flex-shrink:0;min-width:0;overflow:hidden}
.dmg-searchWrap{flex:1 1 110px;min-width:72px;position:relative;display:flex;align-items:center;overflow:hidden}
.dmg-searchWrap svg{position:absolute;left:10px;width:13px;height:13px;color:var(--dmg-muted);pointer-events:none}
.dmg-search{width:100%;height:30px;padding:0 10px 0 30px;border-radius:8px;border:1px solid transparent;background:var(--dmg-inset);color:var(--dmg-text);font-size:12.5px;font-family:inherit;outline:none;transition:border-color .15s,background .15s}
.dmg-search::placeholder{color:var(--dmg-muted)}
.dmg-search:focus{border-color:var(--dmg-accent-border);background:var(--dmg-surface)}
.dmg-filters{display:flex;align-items:center;gap:4px;flex-shrink:0}
.dmg-flt{height:28px;padding:0 8px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--dmg-text2);font-size:12px;font-family:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;transition:background .12s,color .12s,border-color .12s}
.dmg-flt .dmg-dot{width:6px;height:6px;border-radius:50%;flex-shrink:0}
.dmg-flt:hover{background:var(--dmg-hover);color:var(--dmg-text)}
.dmg-flt[data-on="1"]{background:var(--dmg-accent-soft);border-color:var(--dmg-accent-border);color:var(--dmg-text);font-weight:500}
.dmg-tools{display:flex;align-items:center;gap:3px;margin-left:2px;padding-left:8px;border-left:1px solid var(--dmg-border-soft);flex-shrink:0}
.dmg-tool{height:28px;padding:0 7px;border-radius:7px;border:none;background:transparent;color:var(--dmg-text2);font-size:11.5px;font-family:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.dmg-tool:hover{background:var(--dmg-hover);color:var(--dmg-text)}
.dmg-tool[data-on="1"]{background:var(--dmg-accent-soft);color:var(--dmg-accent);font-weight:600}

.dmg-body{overflow-y:auto;padding:4px 14px 10px;scrollbar-width:thin;scrollbar-color:var(--dmg-border) transparent;flex:1 1 auto;min-height:0}
.dmg-body::-webkit-scrollbar{width:8px}
.dmg-body::-webkit-scrollbar-thumb{background:var(--dmg-border);border-radius:4px}

/* 供应商分节：标题在模型正上方与首格严格左对齐，右侧仅放眼睛图标，防溢出 */
.dmg-section{display:flex;flex-direction:column;gap:4px;margin-top:9px;min-width:0}
.dmg-section:first-child{margin-top:2px}
.dmg-sectionHead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;height:20px;padding:0;overflow:hidden}
.dmg-sectionTitle{display:inline-flex;align-items:baseline;gap:5px;min-width:0;overflow:hidden}
.dmg-sectionDot{width:6px;height:6px;border-radius:50%;flex:none;align-self:center}
.dmg-sectionName{font-size:12px;font-weight:600;color:var(--dmg-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;letter-spacing:-.01em;line-height:1.2}
.dmg-sectionCount{font-size:10px;font-weight:500;color:var(--dmg-muted);opacity:.78;flex:none;line-height:1}
.dmg-hideBtn{flex:none;width:22px;height:22px;padding:0;display:inline-flex;align-items:center;justify-content:center;border:none;border-radius:6px;background:transparent;color:var(--dmg-muted);cursor:pointer;opacity:.55;transition:opacity .12s,background .12s,color .12s}
.dmg-hideBtn:hover{opacity:1;background:var(--dmg-hover);color:var(--dmg-text)}
.dmg-hideBtn svg{width:13px;height:13px;flex:none}
.dmg-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:6px;min-width:0}
.dmg-cell{position:relative;display:flex;align-items:center;flex-wrap:nowrap;gap:6px;height:32px;min-width:0;overflow:hidden;padding:0 10px;border-radius:10px;border:1px solid var(--dmg-card-border);background:var(--dmg-surface2);color:var(--dmg-text);font-family:inherit;text-align:left;cursor:pointer;transition:background .12s,border-color .12s}
.dmg-cell:hover{background:var(--dmg-hover)}
.dmg-cell[data-selected="1"]{background:var(--dmg-accent-soft);border-color:var(--dmg-accent-border)}
.dmg-cell[data-unavailable="1"]{opacity:.4;cursor:not-allowed}
.dmg-cell[data-edit="1"]{height:auto;flex-wrap:wrap;padding-top:6px;padding-bottom:6px}
.dmg-cellName{flex:1 1 0;min-width:0;font-size:12.5px;font-weight:500;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dmg-cell[data-selected="1"] .dmg-cellName{color:var(--dmg-accent);font-weight:600}
.dmg-tags{display:inline-flex;align-items:center;align-content:flex-start;flex-wrap:wrap;gap:4px 3px;flex:0 1 auto;max-width:64%;height:18px;overflow:hidden;min-width:0}
.dmg-badge{display:inline-flex;align-items:center;height:18px;line-height:18px;padding:0 6px;border-radius:6px;font-size:11px;font-weight:500;white-space:nowrap;flex:none}
.dmg-badge[data-role="daily"]{background:var(--dmg-tag-daily-bg);color:var(--dmg-tag-daily-fg)}
.dmg-badge[data-role="reason"]{background:var(--dmg-tag-reason-bg);color:var(--dmg-tag-reason-fg)}
.dmg-badge[data-role="code"]{background:var(--dmg-tag-code-bg);color:var(--dmg-tag-code-fg)}
.dmg-badge[data-role="vision"]{background:var(--dmg-tag-vision-bg);color:var(--dmg-tag-vision-fg)}
.dmg-badge[data-role="long"]{background:var(--dmg-tag-long-bg);color:var(--dmg-tag-long-fg)}
.dmg-tick{font-size:11px;color:var(--dmg-accent);font-weight:700;line-height:1;flex-shrink:0}
.dmg-busy{font-size:10px;color:var(--dmg-muted);white-space:nowrap;flex-shrink:0}
.dmg-cellEdit{position:absolute;top:6px;right:6px;width:18px;height:18px;border-radius:5px;border:none;background:var(--dmg-surface2);color:inherit;font-size:10px;opacity:0;cursor:pointer;padding:0}
.dmg-cell:hover .dmg-cellEdit{opacity:.55}
.dmg-cellEdit:hover{opacity:1!important;background:var(--dmg-hover)}
.dmg-modelCard{min-width:0;border-radius:10px;background:transparent}
.dmg-modelCard .dmg-cell{width:100%;box-sizing:border-box;height:36px}
.dmg-modelCard .dmg-cell[data-edit="1"]{height:auto;min-height:36px}
.dmg-cell[data-vision="1"]{background:var(--dmg-vision-surface)}
.dmg-cell[data-vision="1"]:hover{background:var(--dmg-vision-hover)}
.dmg-cell[data-vision="1"][data-selected="1"]{border-color:var(--dmg-accent-border);box-shadow:inset 0 0 0 1px var(--dmg-accent-border)}
.dmg-cell[data-vision="1"][data-selected="1"] .dmg-cellName{color:var(--dmg-accent)}
.dmg-standard{background:var(--dmg-inset);color:var(--dmg-text2)}
.dmg-quota{font-size:10px;color:var(--dmg-tag-code-fg);white-space:nowrap}
.dmg-quota[data-exhausted="1"]{color:var(--dmg-tag-long-fg)}
.dmg-quotaNote{display:flex;justify-content:space-between;gap:8px;align-items:center;padding:2px 14px 8px;font-size:11px;color:var(--dmg-text2)}
.dmg-section[data-auto="1"]{padding:8px;border:1px solid var(--dmg-border-soft);border-radius:12px;background:var(--dmg-inset);margin-bottom:9px}
.dmg-native{font-size:10px;color:var(--dmg-tag-vision-fg)}
@media(max-width:600px){.dmg-head{flex-wrap:wrap}.dmg-searchWrap{flex-basis:100%}.dmg-filters{gap:0}.dmg-flt{padding:0 5px}.dmg-grid{grid-template-columns:1fr}.dmg-sectionHead{height:auto;min-height:24px;flex-wrap:wrap}.dmg-sectionTitle{flex-wrap:wrap}.dmg-triggerBadges{display:none}}
.dmg-empty{padding:32px 12px;text-align:center;font-size:12.5px;color:var(--dmg-muted)}

/* 底部折叠区：被隐藏的供应商收在这里 */
.dmg-collapsedBox{margin-top:10px;border:1px solid var(--dmg-border-soft);border-radius:10px;background:var(--dmg-surface2);overflow:hidden}
.dmg-collapsedBar{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:8px 10px;border:none;background:transparent;color:var(--dmg-text2);font-size:11.5px;font-family:inherit;cursor:pointer;text-align:left}
.dmg-collapsedBar:hover{background:var(--dmg-hover)}
.dmg-collapsedLabel{display:inline-flex;align-items:center;gap:5px;min-width:0}
.dmg-collapsedChev{font-size:9px;color:var(--dmg-muted);flex:none}
.dmg-showAllBtn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:24px;line-height:1;padding:0 8px;border-radius:6px;border:1px solid var(--dmg-border);background:var(--dmg-surface);color:var(--dmg-text2);font-size:11px;font-family:inherit;cursor:pointer;white-space:nowrap;flex:none}
.dmg-showAllBtn:hover{color:var(--dmg-text);border-color:var(--dmg-accent-border);background:var(--dmg-accent-soft)}
.dmg-collapsedBody{padding:2px 10px 8px;opacity:.72}
.dmg-collapsedBody .dmg-hideBtn{opacity:.7}

.dmg-seam{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 14px 10px;flex-shrink:0;flex-wrap:wrap;border-top:1px solid var(--dmg-border-soft)}
.dmg-seamLeft{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dmg-text2);min-width:0}
.dmg-seamLabel{flex:none;white-space:nowrap}
.dmg-seg{display:inline-flex;padding:2px;border-radius:7px;background:var(--dmg-inset)}
.dmg-seg button{height:20px;padding:0 9px;border:none;border-radius:5px;background:transparent;color:var(--dmg-text2);font-size:11px;font-family:inherit;cursor:pointer;white-space:nowrap}
.dmg-seg button[data-on="1"]{background:var(--dmg-surface);color:var(--dmg-text);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.dmg-meta{font-size:11px;color:var(--dmg-muted);white-space:nowrap;flex:none}
.dmg-err{color:#ef4444;font-size:11px}
.dmg-link{border:none;background:transparent;color:inherit;font-size:11px;cursor:pointer;text-decoration:underline;opacity:.72;padding:0;font-family:inherit}
.dmg-link:hover{opacity:1}
.dmg-root button:focus-visible,.dmg-cell:focus-visible{outline:2px solid var(--dmg-accent);outline-offset:2px}
@media(prefers-reduced-motion:reduce){.dmg-root,.dmg-root *{animation:none!important;transition:none!important}}
@media(prefers-reduced-transparency:reduce){.dmg-pop{background:var(--dmg-surface);backdrop-filter:none;-webkit-backdrop-filter:none}}
@media(prefers-contrast:more){.dmg-cell{border-color:var(--dmg-text2)}.dmg-pop{background:var(--dmg-surface)}}
`

    let styleInstalled = false
    function ensureStyle() {
      if (styleInstalled) return
      if (typeof document === 'undefined') return
      const existing = document.getElementById('dsh-model-grid-style')
      if (existing) { existing.textContent = CSS; styleInstalled = true; return }
      const el = document.createElement('style')
      el.id = 'dsh-model-grid-style'
      el.textContent = CSS
      document.head.appendChild(el)
      styleInstalled = true
    }

    /* ------------------------------------------------------------------ *
     * 面板
     * ------------------------------------------------------------------ */

    const EMPTY_SNAPSHOT = { current: null, routable: null, groups: [], failures: [], status: 'idle', pending: null, error: null }

    const ROLE_DOT = {
      daily: 'var(--dmg-tag-daily-fg)',
      reason: 'var(--dmg-tag-reason-fg)',
      code: 'var(--dmg-tag-code-fg)',
      vision: 'var(--dmg-tag-vision-fg)',
      long: 'var(--dmg-tag-long-fg)',
    }

    function RoleBadge({ role, small }) {
      return h('span', {
        className: 'dmg-badge',
        'data-role': role.id,
        style: small ? { height: '14px', lineHeight: '14px', padding: '0 4px', fontSize: '9.5px' } : undefined,
        title: role.hint,
      }, role.label)
    }

    const SEARCH_SVG = h('svg', {
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2',
      strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
    }, h('circle', { cx: '11', cy: '11', r: '7' }), h('line', { x1: '21', y1: '21', x2: '16.5', y2: '16.5' }))

    const EYE_OFF_SVG = h('svg', {
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2',
      strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
    },
      h('path', { d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' }),
      h('line', { x1: '1', y1: '1', x2: '23', y2: '23' }),
    )

    /** 面板头：内凹搜索框 + 带彩色圆点的用途筛选 + 轻量工具按钮。单行不换行。 */
    function PopHead({ total, query, setQuery, roleFilter, toggleRole, searchRef, onClose, editMode, onToggleEdit, onResetTags, hasCustomTags }) {
      const filters = ROLES.map((role) => h('button', {
        key: role.id,
        type: 'button',
        className: 'dmg-flt',
        'data-on': roleFilter.includes(role.id) ? '1' : '0',
        title: role.hint,
        onClick: () => toggleRole(role.id),
      },
        h('span', { key: 'dot', className: 'dmg-dot', style: { background: ROLE_DOT[role.id] } }),
        role.label,
      ))
      return h('div', { className: 'dmg-head' },
        h('div', { className: 'dmg-searchWrap' },
          SEARCH_SVG,
          h('input', {
            ref: searchRef,
            className: 'dmg-search',
            placeholder: '搜模型、提供商或用途…',
            value: query,
            spellCheck: false,
            onChange: (e) => setQuery(e.target.value),
          }),
        ),
        h('div', { className: 'dmg-filters' }, filters),
        h('div', { className: 'dmg-tools' },
          h('button', {
            type: 'button',
            className: 'dmg-tool',
            'data-on': editMode ? '1' : '0',
            title: editMode ? '结束标签编辑' : '编辑用途标签',
            onClick: onToggleEdit,
          }, editMode ? '完成' : '标签'),
          h('button', {
            type: 'button',
            className: 'dmg-tool',
            title: hasCustomTags ? '清除手动修改，恢复自动标签' : '当前已是自动标签，无需恢复',
            disabled: !hasCustomTags,
            style: { opacity: hasCustomTags ? 1 : 0.4 },
            onClick: onResetTags,
          }, '恢复'),
          h('button', { type: 'button', className: 'dmg-tool', title: '关闭 (Esc)', onClick: onClose }, '✕'),
        ),
      )
    }

    /** 一个模型格：模型名 + 用途标签 + 选中勾（供应商已在左侧分节头标出，格内不再重复）。 */
    function ModelCell(props) {
      const { group, model, roles, selected, busy, available, editMode, visual, onPick, onEdit, onToggleRole } = props
      const kids = [
        h('span', { key: 'name', className: 'dmg-cellName' }, shortName(group, model)),
      ]
      const tags = []
      for (const rid of displayRoles(roles, visual, editMode)) tags.push(h(RoleBadge, { key: rid, role: ROLE_BY_ID.get(rid) }))
      if (!visual && group.id !== 'FallbacksChain') {
        tags.push(h('span', { key: 'standard', className: 'dmg-badge dmg-standard' }, '标准'))
      }
      if (busy) tags.push(h('span', { key: 'busy', className: 'dmg-busy' }, '…'))
      kids.push(h('span', { key: 'tags', className: 'dmg-tags' }, tags))
      kids.push(h('span', { key: 'tick', className: 'dmg-tick', style: selected ? undefined : { display: 'none' } }, '✓'))
      if (!editMode) {
        kids.push(h('button', {
          key: 'edit',
          type: 'button',
          className: 'dmg-cellEdit',
          title: '标用途',
          onClick: (e) => { e.stopPropagation(); onEdit() },
        }, '✎'))
      }
      if (editMode) {
        const editors = ROLES.map((role) => h('button', {
          key: role.id,
          type: 'button',
          className: 'dmg-flt',
          'data-on': roles.includes(role.id) ? '1' : '0',
          style: { height: '19px', padding: '0 6px', fontSize: '10px' },
          onClick: () => onToggleRole(role.id),
        },
          h('span', { key: 'dot', className: 'dmg-dot', style: { background: ROLE_DOT[role.id] } }),
          role.label,
        ))
        kids.push(h('div', {
          key: 'roles',
          style: { display: 'flex', gap: '3px', flexWrap: 'wrap', flexBasis: '100%', marginTop: '3px' },
          onClick: (e) => e.stopPropagation(),
        }, editors))
      }
      return h('div', {
        role: 'button',
        tabIndex: 0,
        className: 'dmg-cell',
        'data-selected': selected ? '1' : '0',
        'data-unavailable': available ? '0' : '1',
        'data-edit': editMode ? '1' : '0',
        'data-vision': visual ? '1' : '0',
        'data-route': group.id + '/' + model.id,
        title: [providerDisplayName(group), model.name, model.id, roles.map(r => ROLE_BY_ID.get(r)?.label).filter(Boolean).join(' · '), model.description].filter(Boolean).join('\n'),
        onClick: (e) => {
          if (editMode) return
          if (e && e.target && e.target.closest && e.target.closest('.dmg-cellEdit')) return
          onPick()
        },
        onKeyDown: (e) => {
          if (e.target !== e.currentTarget) return
          if (editMode) return
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick() }
        },
      }, kids)
    }

    function AdaptiveGrid({ children }) {
      const gridRef = useRef(null)
      const [columns, setColumns] = useState(2)
      React.useLayoutEffect(() => {
        const grid = gridRef.current
        if (!grid) return
        const canvas = document.createElement('canvas')
        const context = canvas.getContext('2d')
        const measure = () => {
          const width = grid.clientWidth
          let required = 210
          for (const cell of grid.querySelectorAll('.dmg-cell')) {
            const name = cell.querySelector('.dmg-cellName')
            if (!name || !context) continue
            context.font = getComputedStyle(name).font
            const nameWidth = context.measureText(name.textContent || '').width
            const badges = [...cell.querySelectorAll('.dmg-tags > *')]
            const tagsWidth = badges.reduce((sum, badge) => sum + badge.getBoundingClientRect().width, 0) + Math.max(0, badges.length - 1) * 3
            // Include padding, gaps and selection indicator; keep complete capability tags.
            required = Math.max(required, nameWidth + tagsWidth + 44, tagsWidth / 0.64 + 22)
          }
          setColumns(width < 540 ? 1 : (width - 12) / 3 >= required ? 3 : 2)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(grid)
        let active = true
        document.fonts?.ready.then(() => { if (active) measure() })
        return () => { active = false; observer.disconnect() }
      }, [children])
      return h('div', { ref: gridRef, className: 'dmg-grid', style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } }, children)
    }

    function Popover({ directory, load, select, readCost, available, anchorRef, onClose, blockedRoutes, onBlockRoute, onClearBlocked, creditBlocked }) {
      const state = useSyncExternalStore(
        (fn) => (directory && directory.subscribe ? directory.subscribe(fn) : () => {}),
        () => (directory && directory.getSnapshot ? directory.getSnapshot() : EMPTY_SNAPSHOT),
        () => (directory && directory.getSnapshot ? directory.getSnapshot() : EMPTY_SNAPSHOT),
      )
      const [query, setQuery] = useState('')
      const [roleFilter, setRoleFilter] = useState([])
      const [editMode, setEditMode] = useState(false)
      const [quotaEnabled, setQuotaEnabled] = useState(() => {
        try { return localStorage.getItem('dsh-model-grid.quota-enabled.v1') === 'true' } catch { return false }
      })
      const [userMap, setUserMap] = useState(readUserRoles)
      const [busyKey, setBusyKey] = useState(null)
      const [localError, setLocalError] = useState(null)
      const [effortPick, setEffortPick] = useState(null)
      const [pos, setPos] = useState(null)
      const [hidden, setHidden] = useState(readHiddenProviders)
      const [collapsedOpen, setCollapsedOpen] = useState(false)
      const [cost, setCost] = useState(null)
      const [costStatus, setCostStatus] = useState('loading')
      const [quotaOpen, setQuotaOpen] = useState(false)
      const [now, setNow] = useState(Date.now)
      const [quotaRefresh, setQuotaRefresh] = useState(0)
      const searchRef = useRef(null)

      useEffect(() => {
        let active = true, inFlight = false
        const refresh = async () => {
          if (inFlight) return
          inFlight = true
          setNow(Date.now())
          try {
            const value = quotaEnabled ? await readCost?.() : null
            if (active) { setCost(value || null); setCostStatus(value ? 'ready' : 'unavailable') }
          } catch {
            if (active) { setCost(null); setCostStatus('error') }
          } finally { inFlight = false }
        }
        refresh()
        const timer = setInterval(refresh, 30000)
        window.addEventListener('focus', refresh)
        return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refresh) }
      }, [readCost, quotaRefresh, quotaEnabled])

      useEffect(() => { if (load) load() }, [load])

      // 定位：向上找真正的输入框外框（520~920px），并保证最小舒展宽度 720px（绝不缩成窄条）
      useEffect(() => {
        const place = () => {
          const node = anchorRef.current
          if (!node) return
          const r = node.getBoundingClientRect()
          let box = r
          let p = node.parentElement
          for (let i = 0; i < 8 && p && p !== document.body; i++) {
            const pr = p.getBoundingClientRect()
            if (pr.width >= 520 && pr.width <= 960 && pr.height >= 44 && pr.height <= 360) {
              box = pr
              break
            }
            if (pr.width > box.width && pr.width <= 960 && pr.height <= 360) box = pr
            p = p.parentElement
          }
          const maxW = Math.max(320, window.innerWidth - 32)
          const W = Math.min(maxW, Math.max(box.width, Math.min(760, maxW)))
          const centerLeft = box.left + (box.width - W) / 2
          const left = Math.max(16, Math.min(centerLeft, window.innerWidth - W - 16))
          const roomAbove = box.top - 16
          const roomBelow = window.innerHeight - box.bottom - 16
          if (roomAbove >= 280 || roomAbove >= roomBelow) {
            const maxHeight = Math.max(240, Math.min(520, roomAbove))
            setPos({ left, bottom: Math.max(8, window.innerHeight - box.top - 1), width: W, maxHeight })
          } else {
            const maxHeight = Math.max(240, Math.min(520, roomBelow))
            setPos({ left, top: box.bottom + 6, width: W, maxHeight, below: true })
          }
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [anchorRef])

      useEffect(() => {
        const t = setTimeout(() => { if (searchRef.current) searchRef.current.focus() }, 30)
        return () => clearTimeout(t)
      }, [])

      // 点外面 / Esc 关闭
      useEffect(() => {
        const onDown = (e) => {
          const el = e.target
          if (el && el.closest && el.closest('.dmg-pop')) return
          if (anchorRef.current && el && anchorRef.current.contains && anchorRef.current.contains(el)) return
          onClose()
        }
        const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
        window.addEventListener('mousedown', onDown, true)
        window.addEventListener('keydown', onKey, true)
        return () => {
          window.removeEventListener('mousedown', onDown, true)
          window.removeEventListener('keydown', onKey, true)
        }
      }, [onClose, anchorRef])

      const sections = useMemo(
        () => displaySections(state.groups, query, roleFilter, userMap, hidden, cost, state.current, now),
        [state.groups, query, roleFilter, userMap, hidden, cost, state.current, now],
      )

      // 主列表 / 折叠区拆分
      const { mainSections, hiddenSections, exhaustedSections } = useMemo(() => {
        const main = []
        const hid = [], exhausted = []
        for (const section of sections) {
          (section.manual ? hid : section.autoHidden ? exhausted : main).push(section)
        }
        return { mainSections: main, hiddenSections: hid, exhaustedSections: exhausted }
      }, [sections])

      const total = useMemo(() => sections.reduce((n, s) => n + s.models.reduce((n, r) => n + r.variants.length, 0), 0), [sections])
      const hiddenModelCount = useMemo(() => hiddenSections.reduce((n, s) => n + s.models.reduce((n, r) => n + r.variants.length, 0), 0), [hiddenSections])
      const hiddenGroupCount = hiddenSections.length

      // 搜索命中隐藏供应商的模型时自动展开折叠区
      const searching = query.trim().length > 0
      useEffect(() => {
        if (searching && hiddenModelCount > 0) setCollapsedOpen(true)
      }, [searching, hiddenModelCount])

      const hideProvider = (groupIds) => {
        const next = [...new Set([...hidden, ...groupIds])]
        setHidden(next)
        writeHiddenProviders(next)
      }
      const showProvider = (groupIds) => {
        const next = hidden.filter((x) => !groupIds.includes(x))
        setHidden(next)
        writeHiddenProviders(next)
      }
      const showAllProviders = () => {
        setHidden([])
        writeHiddenProviders([])
      }

      const reportSelectionError = (selection, message) => {
        if (isCreditFailure(message)) {
          setLocalError('切换过程中有 API 报告余额不足，原模型保持不变。请检查相关 API 的余额。')
        } else if (/compaction still above threshold/i.test(message)) {
          const differentModel = selection.provider !== state.current?.provider || selection.model !== state.current?.model
          if (differentModel) onBlockRoute(selection.provider + '/' + selection.model)
          setLocalError(differentModel
            ? '当前对话超出目标模型的上下文限制，已暂时收起该模型。原模型保持不变；可新建对话，或恢复后重试。'
            : '当前对话压缩后仍超出上下文限制，模型和档位保持不变。请缩短上下文或新建对话后重试。')
        } else setLocalError(message)
      }
      const commit = async (selection) => {
        setLocalError(null)
        try {
          const result = await select(selection)
          if (result && result.ok === false) {
            reportSelectionError(selection, (result.error && result.error.message) || '切换失败')
            return false
          }
          return true
        } catch (error) {
          reportSelectionError(selection, String((error && error.message) || error))
          return false
        }
      }

      const pickModel = async (group, model) => {
        if (!available) return
        const key = group.id + '/' + model.id
        setBusyKey(key)
        try {
          const ok = await commit({ provider: group.id, model: model.id })
          if (!ok) return
          const efforts = model.reasoning && model.reasoning.efforts
          if (Array.isArray(efforts) && efforts.length > 1) setEffortPick({ provider: group.id, model: model.id })
          else onClose()
        } finally {
          setBusyKey(null)
        }
      }

      const toggleRole = (roleId) => {
        setRoleFilter((prev) => (prev.includes(roleId) ? prev.filter((x) => x !== roleId) : [...prev, roleId]))
      }

      const toggleModelRole = (group, model, roleId) => {
        const key = group.id + '/' + model.id
        const current = resolveRoles(group.id, model, userMap)
        const next = current.includes(roleId) ? current.filter((r) => r !== roleId) : [...current, roleId]
        const map = { ...userMap, [key]: next }
        setUserMap(map)
        writeUserRoles(map)
      }

      /** 当前应展示档位的模型：刚点的优先，否则当前选中。 */
      const effortTarget = effortPick || (state.current ? { provider: state.current.provider, model: state.current.model } : null)
      let effortInfo = null
      if (effortTarget) {
        const g = (state.groups || []).find((x) => x.id === effortTarget.provider)
        const m = g && (g.models || []).find((x) => x.id === effortTarget.model)
        const efforts = m && m.reasoning && m.reasoning.efforts
        if (Array.isArray(efforts) && efforts.length > 0) {
          const cur = (state.current && state.current.reasoningEffort) || m.reasoning.defaultEffort
          effortInfo = { efforts, current: cur, name: shortName(g, m) }
        }
      }

      const pickEffort = async (effortId) => {
        if (!effortTarget) return
        const ok = await commit({ provider: effortTarget.provider, model: effortTarget.model, reasoningEffort: effortId })
        if (ok) onClose()
      }

      const currentKey = state.current ? state.current.provider + '/' + state.current.model : null
      const pendingKey = state.pending ? state.pending.provider + '/' + state.pending.model : null

      const renderSection = (section, collapsed) => {
        const pm = providerMeta(section.group)
        const cells = section.models.flatMap(({ variants }) => variants.filter(v => currentKey === v.group.id + '/' + v.model.id || (!blockedRoutes.includes(v.group.id + '/' + v.model.id) && !creditBlocked.includes(v.group.id))).map(v => {
          const key = v.group.id + '/' + v.model.id
          const visual = v.vision || nativeVision(v.group, v.model)
          const canPick = available && !section.quota.exhausted && !creditBlocked.includes(v.group.id) && !busyKey && !pendingKey
          return h('div', { key, className: 'dmg-modelCard' }, h(ModelCell, {
            group: v.group, model: v.model,
            roles: v.roles,
            visual,
            selected: key === currentKey,
            busy: busyKey === key || pendingKey === key,
            available: canPick, editMode,
            onPick: () => { if (canPick) pickModel(v.group, v.model) },
            onEdit: () => setEditMode(true),
            onToggleRole: rid => toggleModelRole(v.group, v.model, rid),
          }))
        }))
        if (!cells.length) return null
        return h('div', { key: section.key, className: 'dmg-section', 'data-auto': section.group.id === 'FallbacksChain' ? '1' : '0' },
          h('div', { className: 'dmg-sectionHead' },
            h('span', { className: 'dmg-sectionTitle' },
              h('span', { className: 'dmg-sectionDot', style: { background: pm.color } }),
              h('span', { className: 'dmg-sectionName', title: section.group.name || section.group.id }, pm.display),
              h('span', { className: 'dmg-sectionCount' }, String(cells.length)),
              section.quota.label ? h('span', {
                className: 'dmg-quota', 'data-exhausted': section.quota.exhausted ? '1' : '0',
                title: section.quota.reset ? `预计重置：${new Date(section.quota.reset).toLocaleString()}；以费用数据恢复为准` : '按当前有效周期中最少的剩余额度排序',
              }, section.quota.label + (section.current && section.quota.exhausted ? ' · 当前使用' : '')) : null,
            ),
            collapsed
              ? h('button', {
                  type: 'button',
                  className: 'dmg-hideBtn',
                  style: { opacity: 0.9 },
                  title: '恢复显示该供应商',
                  'aria-label': '恢复显示该供应商',
                  onClick: (e) => { e.stopPropagation(); showProvider(section.sourceIds) },
                }, h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z' }),
                  h('circle', { cx: '12', cy: '12', r: '3' })))
              : h('button', {
                  type: 'button',
                  className: 'dmg-hideBtn',
                  title: '隐藏该供应商（收进底部折叠区）',
                  'aria-label': '隐藏该供应商',
                  onClick: (e) => { e.stopPropagation(); hideProvider(section.sourceIds) },
                }, EYE_OFF_SVG),
          ),
          h(AdaptiveGrid, null, cells),
        )
      }

      // 正文
      let body = null
      if (state.status === 'error' && state.error) {
        body = h('div', { className: 'dmg-empty' },
          h('div', null, '模型目录加载失败：' + state.error),
          h('button', { type: 'button', className: 'dmg-link', onClick: () => { if (load) load() } }, '重试'),
        )
      } else if (state.status === 'loading' && state.groups.length === 0) {
        body = h('div', { className: 'dmg-empty' }, '正在读取模型目录…')
      } else if (state.groups.length === 0) {
        body = h('div', { className: 'dmg-empty' }, '这个会话没有可选的模型。')
      } else if (total === 0) {
        body = h('div', { className: 'dmg-empty' }, '没有匹配的模型，换个词或清掉筛选。')
      } else {
        const parts = []
        if (mainSections.length > 0) {
          parts.push(h('div', { key: 'main' }, mainSections.map((s) => renderSection(s, false))))
        }
        if (exhaustedSections.length > 0) {
          parts.push(h('div', { key: 'exhausted', className: 'dmg-collapsedBox' },
            h('button', { type: 'button', className: 'dmg-collapsedBar',
              'aria-expanded': quotaOpen || searching, onClick: () => setQuotaOpen(v => !v) },
              `${quotaOpen || searching ? '▾' : '▸'} 额度已用尽 · ${exhaustedSections.length} 个通道 · 恢复后自动显示`),
            quotaOpen || searching ? h('div', { className: 'dmg-collapsedBody' }, exhaustedSections.map(s => renderSection(s, false))) : null,
          ))
        }
        if (hiddenGroupCount > 0) {
          parts.push(h('div', { key: 'collapsed', className: 'dmg-collapsedBox' },
            h('button', {
              type: 'button',
              className: 'dmg-collapsedBar',
              onClick: () => setCollapsedOpen((v) => !v),
            },
              h('span', { className: 'dmg-collapsedLabel' },
                h('span', { className: 'dmg-collapsedChev' }, collapsedOpen ? '▾' : '▸'),
                `已隐藏 ${hiddenGroupCount} 个供应商（${hiddenModelCount} 个模型）`,
              ),
              h('span', {
                role: 'button',
                tabIndex: 0,
                className: 'dmg-showAllBtn',
                title: '取消全部隐藏',
                onClick: (e) => { e.stopPropagation(); showAllProviders() },
                onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); showAllProviders() } },
              }, '全部显示'),
            ),
            collapsedOpen
              ? h('div', { className: 'dmg-collapsedBody' }, hiddenSections.map((s) => renderSection(s, true)))
              : null,
          ))
        }
        body = h('div', null, parts)
      }

      // 极简衔接行：左侧档位/提示，右侧计数
      const seamLeft = localError
        ? h('span', { className: 'dmg-err' }, localError)
        : effortInfo
          ? h('span', { className: 'dmg-seamLeft' },
              h('span', { className: 'dmg-seamLabel' }, `${effortInfo.name} · 思考档`),
              h('span', { className: 'dmg-seg' },
                effortInfo.efforts.map((eff) => h('button', {
                  key: eff.id,
                  type: 'button',
                  'data-on': eff.id === effortInfo.current ? '1' : '0',
                  title: eff.description || eff.name,
                  onClick: () => pickEffort(eff.id),
                }, eff.name || eff.id)),
              ),
            )
          : h('span', { className: 'dmg-seamLeft' },
              editMode ? '标签模式：点格子上的徽章改用途' : '点格子即切换',
            )
      const seam = h('div', { className: 'dmg-seam' },
        seamLeft,
        localError ? null : h('span', { className: 'dmg-meta' }, `${total} 个模型卡片`),
      )

      const style = pos
        ? (pos.below
            ? { left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.maxHeight, borderRadius: '14px', borderBottom: '1px solid var(--dmg-border)' }
            : { left: pos.left, bottom: pos.bottom, width: pos.width, maxHeight: pos.maxHeight })
        : { left: -9999, bottom: 100, width: 760 }

      return ReactDOM.createPortal(
        h('div', { className: 'dmg-pop dmg-root', style, role: 'dialog', 'aria-label': '模型网格' },
          h(PopHead, {
            total, query, setQuery, roleFilter, toggleRole, searchRef, onClose, editMode,
            hasCustomTags: Object.keys(userMap).length > 0,
            onToggleEdit: () => setEditMode((v) => !v),
            onResetTags: () => { setUserMap({}); writeUserRoles({}) },
          }),
          h('div', { className: 'dmg-quotaNote' },
            h('span', null, !quotaEnabled ? '额度联动未启用' : costStatus === 'ready' ? '按剩余额度排序 · 耗尽自动收起' : costStatus === 'loading' ? '正在读取费用额度…' : '额度暂不可用 · 保留所有通道'),
            h('span', { style: { display: 'flex', gap: '12px' } },
              h('button', { type: 'button', className: 'dmg-link', title: '仅当所列通道使用对应订阅套餐时启用；API 付费通道请关闭', onClick: () => {
                const next = !quotaEnabled
                setQuotaEnabled(next)
                try { localStorage.setItem('dsh-model-grid.quota-enabled.v1', String(next)) } catch {}
              } }, quotaEnabled ? '关闭联动' : '启用额度联动'),
              quotaEnabled ? h('button', { type: 'button', className: 'dmg-link', onClick: () => { setCostStatus('loading'); setQuotaRefresh(v => v + 1) } }, '同步额度') : null),
          ),
          creditBlocked.length ? h('div', { className: 'dmg-quotaNote', role: 'status' },
            h('span', null, `API 余额不足 · ${creditBlocked.length} 个通道已收起（当前模型保留）`),
            h('button', { type: 'button', className: 'dmg-link', title: '充值或更换 API 配置后恢复；不会自动发起付费请求', onClick: () => creditStore.restore() }, '充值后恢复')) : null,
          blockedRoutes.length ? h('div', { className: 'dmg-quotaNote', role: 'status' },
            h('span', null, `本对话暂不可切换 · ${blockedRoutes.length} 个模型已收起`),
            h('button', { type: 'button', className: 'dmg-link', onClick: onClearBlocked }, '恢复重试')) : null,
          h('div', { className: 'dmg-body' }, body),
          seam,
        ),
        document.body,
      )
    }

    /* ------------------------------------------------------------------ *
     * 入口：接管 composer 的模型座位
     * ------------------------------------------------------------------ */

    /**
     * @param props - 宿主给的 { locked } + inject 面
     */
    function ModelSeat({ locked, available, directory, load, select, readCost, eventSource }) {
      const [open, setOpen] = useState(false)
      const creditBlocked = useSyncExternalStore(creditStore.subscribe, creditStore.getSnapshot, creditStore.getSnapshot)
      useEffect(() => observeCreditEvents(eventSource, creditStore), [eventSource])
      const triggerRef = useRef(null)
      const [blocked, setBlocked] = useState({ directory, routes: [] })
      const blockedRoutes = blocked.directory === directory ? blocked.routes : []
      const onBlockRoute = route => setBlocked(previous => ({ directory, routes: [...new Set([...(previous.directory === directory ? previous.routes : []), route])] }))
      const onClearBlocked = () => setBlocked({ directory, routes: [] })
      useEffect(() => { ensureStyle() }, [])

      const state = useSyncExternalStore(
        (fn) => (directory && directory.subscribe ? directory.subscribe(fn) : () => {}),
        () => (directory && directory.getSnapshot ? directory.getSnapshot() : EMPTY_SNAPSHOT),
        () => (directory && directory.getSnapshot ? directory.getSnapshot() : EMPTY_SNAPSHOT),
      )

      const close = useCallback(() => setOpen(false), [])

      const groups = state.groups || []
      const cur = state.current
      let curGroup = null
      let curModelEntry = null
      if (cur) {
        curGroup = groups.find((g) => g.id === cur.provider) || null
        curModelEntry = curGroup ? ((curGroup.models || []).find((m) => m.id === cur.model) || null) : null
      }
      const roles = curModelEntry ? displayRoles(resolveRoles(cur.provider, curModelEntry, readUserRoles())) : []
      const effortLabel = cur && cur.reasoningEffort
        ? ((curModelEntry && curModelEntry.reasoning && curModelEntry.reasoning.efforts || []).find((e) => e.id === cur.reasoningEffort) || {}).name || cur.reasoningEffort
        : null
      const isBusy = state.status === 'loading' || state.status === 'selecting'
      const displayName = curModelEntry ? shortName(curGroup || { id: cur.provider }, curModelEntry) : (cur ? cur.model : '模型')

      return h(React.Fragment, null,
        h('button', {
          ref: triggerRef,
          type: 'button',
          className: 'dmg-trigger dmg-root',
          'data-open': open ? '1' : '0',
          'data-locked': locked || !available ? '1' : '0',
          title: locked ? '本会话的模型已锁定' : '模型网格',
          onClick: () => { if (locked || !available) return; setOpen((v) => !v) },
        },
          h('span', { className: 'dmg-triggerIcon' }, '▦'),
          h('span', { className: 'dmg-triggerName' }, displayName),
          roles.length > 0
            ? h('span', { className: 'dmg-triggerBadges' }, roles.map((rid) => h(RoleBadge, { key: rid, role: ROLE_BY_ID.get(rid), small: true })))
            : null,
          effortLabel ? h('span', { className: 'dmg-triggerEffort' }, effortLabel) : null,
          isBusy ? h('span', { className: 'dmg-triggerSpin' }) : h('span', { className: 'dmg-triggerChevron' }, '▾'),
        ),
        open
          ? h(Popover, { directory, load, select, readCost, available, blockedRoutes, onBlockRoute, onClearBlocked, creditBlocked, anchorRef: triggerRef, onClose: close })
          : null,
      )
    }

    /* ------------------------------------------------------------------ *
     * 注册
     * ------------------------------------------------------------------ */

    const inject = ['sessions', 'slots', 'modelDirectories']

    function apply(ctx) {
      ensureStyle()
      const readCost = createCostReader(ctx)
      if (ctx.effect && window.addEventListener) ctx.effect(() => {
        const changed = event => { if (event.key === CREDIT_STORAGE_KEY) creditStore.reload() }
        window.addEventListener('storage', changed)
        const expiryTimer = setInterval(() => creditStore.reload(), 60000)
        return () => { clearInterval(expiryTimer); window.removeEventListener('storage', changed) }
      }, 'model-grid: credit state')

      // 接管 composer 的模型座位：比宿主默认（priority 0）更低即遮蔽它。
      ctx.slots.inject('conversation.input.model', () => ctx.slots.register({
        name: 'conversation.input.model',
        priority: -1,
        inject: (sessionId) => {
          const sid = sessionId ?? (ctx.sessions && ctx.sessions.current ? ctx.sessions.current() : undefined)
          let directory
          try {
            directory = sid === undefined ? undefined : ctx.modelDirectories.directoryFor(sid)
          } catch (error) {
            console.warn('[model-grid] directoryFor failed:', error)
          }
          const available = sid !== undefined && directory !== undefined
            && (() => {
              try { return ctx.sessions.subagentAddress(sid) === undefined } catch { return true }
            })()
          return {
            sessionId: sid,
            eventSource: sid === undefined ? undefined : ctx.sessions.binding?.(sid)?.eventSource,
            available,
            readCost,
            directory: directory ? directory.store : undefined,
            load: () => { if (available) directory.load().catch(() => {}) },
            select: (selection) => (available ? directory.select(selection) : Promise.resolve(undefined)),
          }
        },
      }, ModelSeat))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = 'model-grid'
    /** 仅供离线验证：组件与纯函数，不参与宿主运行时契约。 */
    exports.__test__ = {
      ModelSeat, Popover, PopHead, ModelCell, RoleBadge,
      isCreditFailure, createCreditStore, observeCreditEvents,
      shortName, heuristicRoles, resolveRoles, filterSections,
      upstreamId, nativeVision, quotaFor, displaySections, createCostReader,
      ROLES, providerMeta,
      readHiddenProviders, writeHiddenProviders, providerDisplayName,
    }
    return module.exports
  },
})
