import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'

let api
const context = vm.createContext({
  window: { __ModuleLoader__: { load: ({ factory }) => { api = factory(() => ({ createElement: () => null })).__test__ } } },
  setTimeout, clearTimeout,
})
vm.runInContext(await readFile(new URL('../lib/client.js', import.meta.url), 'utf8'), context)
const now = Date.now()
const future = new Date(now + 3600000).toISOString()
const past = new Date(now - 1000).toISOString()
const plan = windows => ({ enabled: true, display: 'settings', status: 'ok', fetchedAt: now, refreshMinutes: 15, windows })
const cost = windows => ({ codingPlans: { zai: plan(windows) } })
const model = { id: 'm', name: 'Model' }
const group = id => ({ id, name: id, models: [model] })
const sections = (groups, state, current, hidden = [], q = '', roles = []) => api.displaySections(groups, q, roles, {}, hidden, state, current, now)

test('provider labels distinguish API, login, third-party and vision wrappers', () => {
  assert.equal(api.providerDisplayName(group('deepseek-official')), 'DeepSeek · 官方 API')
  assert.equal(api.providerDisplayName(group('deepseek-account')), 'DeepSeek · 账号登录')
  assert.equal(api.providerDisplayName(group('deepseek-alibaba-us-global')), 'deepseek-alibaba-us-global')
  assert.equal(api.providerDisplayName(group('modlens-deepseek-account')), 'DeepSeek · 账号登录')
  assert.equal(api.shortName(group('deepseek-official'), { name: 'DeepSeek-V4-Pro (modlens vision)' }), 'V4-Pro')
  assert.equal(api.nativeVision(group('deepseek-official'), { id: 'deepseek-v4-flash-vision-exp' }), true)
  assert.equal(api.nativeVision(group('deepseek-official'), { id: 'deepseek-v4-pro' }), false)
  assert.equal(api.nativeVision(group('modlens-deepseek-account'), { id: 'deepseek-v4-pro' }), false)
})

test('most constrained valid window controls rank and any full window blocks', () => {
  assert.equal(api.quotaFor('zai-coding-cn', cost({ fiveHour: { percent: 11, resetsAt: future }, weekly: { percent: 87, resetsAt: future } }), now).remaining, 13)
  assert.equal(api.quotaFor('zai-coding-cn', cost({ fiveHour: { percent: 100, resetsAt: future }, weekly: { percent: 20, resetsAt: future } }), now).exhausted, true)
  assert.equal(api.quotaFor('zai-coding-cn', cost({ fiveHour: { percent: 100, resetsAt: past }, weekly: { percent: 100, resetsAt: future } }), now).exhausted, true)
})

test('reset, stale, failed, disabled, and absent data never hide a route', () => {
  const exhausted = { fiveHour: { percent: 100, resetsAt: future } }
  for (const p of [
    { ...plan(exhausted), status: 'error' },
    { ...plan(exhausted), fetchedAt: now - 3600000 },
    { ...plan(exhausted), enabled: false },
    { ...plan(exhausted), display: 'off' },
    plan({ fiveHour: { percent: 100, resetsAt: past } }),
    plan({ fiveHour: { percent: null, resetsAt: future } }),
  ]) assert.equal(api.quotaFor('zai-coding-cn', { codingPlans: { zai: p } }, now).exhausted, false)
  assert.equal(api.quotaFor('zai-coding-cn', null, now).exhausted, false)
})

test('unlimited is not 100% consumed; API and account balances cannot cross routes', () => {
  assert.equal(api.quotaFor('zai-coding-cn', cost({ weekly: { percent: 100, unlimited: true, resetsAt: '' } }), now).remaining, 100)
  for (const provider of ['deepseek-official', 'deepseek-alibaba-us-global', 'chatgpt', 'claude-code', 'company-api']) {
    assert.equal(api.quotaFor(provider, cost({ weekly: { percent: 100, resetsAt: future } }), now).exhausted, false)
  }
})

test('vision merges into one card with both real selection routes intact', () => {
  const rows = sections([group('deepseek-official'), group('deepseek-modlens'), group('deepseek-account')], null)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].models.length, 1)
  assert.deepEqual(Array.from(rows[0].models[0].variants, v => v.group.id), ['deepseek-official', 'deepseek-modlens'])
  const visionOnly = sections([group('deepseek-official'), { ...group('deepseek-modlens'), models: [{ ...model, name: 'Model (modlens vision)' }] }], null, null, [], '', ['vision'])
  assert.equal(visionOnly[0].models[0].variants[0].group.id, 'deepseek-modlens')
})

test('exhausted current route remains visible; recovery automatically unfolds', () => {
  const gs = [group('zai-coding-cn'), group('modlens-zai-coding-cn')]
  const empty = cost({ weekly: { percent: 100, resetsAt: future } })
  assert.equal(sections(gs, empty)[0].autoHidden, true)
  assert.equal(sections(gs, empty, { provider: 'modlens-zai-coding-cn', model: 'm' })[0].autoHidden, false)
  assert.equal(sections(gs, cost({ weekly: { percent: 5, resetsAt: future } }))[0].autoHidden, false)
})

test('sort follows available percent, auto is first, unknown last, manual hides survive', () => {
  const state = { codingPlans: { zai: plan({ weekly: { percent: 29, resetsAt: future } }), kimi: plan({ weekly: { percent: 87, resetsAt: future } }) } }
  const rows = sections([group('deepseek-official'), group('kimi-coding'), group('zai-coding-cn'), group('FallbacksChain')], state)
  assert.deepEqual(Array.from(rows, s => s.group.id), ['FallbacksChain', 'zai-coding-cn', 'kimi-coding', 'deepseek-official'])
  const hidden = sections([group('zai-coding-cn'), group('modlens-zai-coding-cn')], state, null, ['modlens-zai-coding-cn'])
  assert.equal(hidden.length, 2)
  assert.equal(hidden.find(s => s.manual).sourceIds[0], 'modlens-zai-coding-cn')
})

test('explicit per-model API override prevents subscription-based hiding', () => {
  const state = cost({ weekly: { percent: 100, resetsAt: future } })
  state.config = { planBilling: { models: { 'zai-coding-cn:m': 'api' } } }
  assert.equal(sections([group('zai-coding-cn')], state)[0].autoHidden, false)
})

test('RPC handles missing service, deduplicates concurrent reads, strips unrelated data and rejects failure', async () => {
  assert.equal(await api.createCostReader({ get: () => undefined })(), null)
  let calls = 0
  const reader = api.createCostReader({ get: () => ({ getState: async () => { calls++; return { ok: true, value: { codingPlans: {}, history: ['private'], config: { arbitrary: 'private' } } } } }) })
  const [a, b] = await Promise.all([reader(), reader()])
  assert.equal(calls, 1)
  assert.equal(a, b)
  assert.equal(a.history, undefined)
  assert.equal(a.config.arbitrary, undefined)
  await assert.rejects(api.createCostReader({ get: () => ({ getState: async () => ({ ok: false }) }) })())
})
