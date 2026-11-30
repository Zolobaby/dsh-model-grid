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

test('API credit errors are distinct from rate limits, context failures and generic quota notices', () => {
  assert.equal(api.isCreditFailure('You have no credits remaining. Add credits to continue using the API.'), true)
  assert.equal(api.isCreditFailure({code:'insufficient_quota',message:'quota exhausted'}), true)
  for (const message of ['429 rate limit exceeded', 'context compaction failed', 'compaction still above threshold', 'network error', '当前请求的额度已用尽']) assert.equal(api.isCreditFailure(message), false)
})

test('credit state persists across sessions; restore prevents old history from hiding it again', () => {
  const data=new Map(); const storage={getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)}
  let clock=1000;const store=api.createCreditStore(storage,()=>clock)
  store.record('openai',900,true)
  assert.deepEqual([...store.getSnapshot()],['openai'])
  const nextSession=api.createCreditStore(storage,()=>clock)
  assert.deepEqual([...nextSession.getSnapshot()],['openai'])
  nextSession.restore();nextSession.record('openai',900,true)
  assert.deepEqual([...nextSession.getSnapshot()],[])
  clock=2000;nextSession.record('openai',1900,true)
  assert.deepEqual([...nextSession.getSnapshot()],['openai'])
  nextSession.record('openai',1950,false)
  assert.deepEqual([...nextSession.getSnapshot()],[])
  assert.equal([...data.values()].some(v=>v.includes('credits remaining')),false)
})

test('run errors use request headers; actual success clears only that provider', () => {
  let listener;let snapshot={entries:[],change:{kind:'replace',entries:[]}}
  const source={getSnapshot:()=>snapshot,subscribe:fn=>{listener=fn;return()=>{listener=null}}}
  const store=api.createCreditStore(undefined,()=>10000)
  const event=(type,data,time)=>({type:'event',event:{type,data,time}})
  const append=entries=>{snapshot={entries:[...snapshot.entries,...entries],change:{kind:'append',entries}};listener()}
  const stop=api.observeCreditEvents(source,store)
  append([event('request/header',{header:{config:{provider:'openai',model:'gpt-test'}}},100),event('turn/end',{reason:{kind:'error',error:{message:'You have no credits remaining'}}},200)])
  assert.deepEqual([...store.getSnapshot()],['openai'])
  append([event('request/header',{header:{config:{provider:'other-api'}}},300),event('assistant/message',{},400)])
  assert.deepEqual([...store.getSnapshot()],['openai'])
  append([event('request/header',{header:{config:{provider:'openai'}}},500),event('assistant/message',{},600)])
  assert.deepEqual([...store.getSnapshot()],[])
  stop();assert.equal(listener,null)
})

test('cold history detects credit exhaustion without reading user text or guessing unknown routes', () => {
  const store=api.createCreditStore(undefined,()=>10000)
  const entry=(type,data,time)=>({type:'event',event:{type,data,time}})
  const entries=[entry('user/message',{message:'You have no credits remaining'},100),entry('turn/end',{reason:{kind:'error',error:{message:'You have no credits remaining'}}},200)]
  let source={getSnapshot:()=>({entries}),subscribe:()=>()=>{}}
  api.observeCreditEvents(source,store)()
  assert.deepEqual([...store.getSnapshot()],[])
  entries.unshift(entry('request/header',{header:{config:{provider:'openai'}}},50))
  api.observeCreditEvents(source,store)()
  assert.deepEqual([...store.getSnapshot()],['openai'])
  store.record('FallbacksChain',500,true)
  assert.deepEqual([...store.getSnapshot()],['openai'])
})


test('old billing failures expire and historical replay cannot rehide an expired account', () => {
  const day=24*60*60*1000;let time=day*2
  const data=new Map();const storage={getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v)}
  const store=api.createCreditStore(storage,()=>time)
  store.record('openai',time-day-1,true)
  assert.deepEqual([...store.getSnapshot()],[])
  store.record('openai',time-1,true)
  assert.deepEqual([...store.getSnapshot()],['openai'])
  time+=day;store.reload()
  assert.deepEqual([...store.getSnapshot()],[])
})


test('visual wrapper billing failures do not hide the base provider', () => {
  const store=api.createCreditStore(undefined,()=>1000)
  store.record('modlens-openai',900,true)
  assert.deepEqual([...store.getSnapshot()],['modlens-openai'])
  store.reload()
  assert.deepEqual([...store.getSnapshot()],['modlens-openai'])
})

test('settle-assistant clears its actual provider but cannot erase a newer failure', () => {
  let listener;let snapshot={entries:[],change:{kind:'replace'}}
  const store=api.createCreditStore(undefined,()=>10000)
  const entry=(type,data,time)=>({type:'event',event:{type,data,time}})
  const header=entry('request/header',{header:{config:{provider:'openai'}}},100)
  const failed=entry('turn/end',{reason:{kind:'error',error:{message:'You have no credits remaining'}}},200)
  const source={getSnapshot:()=>snapshot,subscribe:fn=>(listener=fn,()=>{})}
  api.observeCreditEvents(source,store)
  snapshot={entries:[header,failed],change:{kind:'replace'}};listener()
  assert.deepEqual([...store.getSnapshot()],['openai'])
  const older=entry('assistant/message',{},150)
  snapshot={entries:[header,older,failed],change:{kind:'settle-assistant',entry:older}};listener()
  assert.deepEqual([...store.getSnapshot()],['openai'])
  const succeeded=entry('assistant/message',{},300)
  snapshot={entries:[header,older,failed,succeeded],change:{kind:'settle-assistant',entry:succeeded}};listener()
  assert.deepEqual([...store.getSnapshot()],[])
})
