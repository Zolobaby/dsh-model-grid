import { chromium } from 'playwright'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { mkdirSync } from 'node:fs'
const require = createRequire(import.meta.url)
const artifacts = new URL('../artifacts/', import.meta.url).pathname
mkdirSync(artifacts, { recursive: true })
import assert from 'node:assert/strict'

const browser = await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHANNEL ? {channel:process.env.PLAYWRIGHT_CHANNEL} : {})})
try {
 const page = await browser.newPage({viewport:{width:1200,height:900}})
 page.setDefaultTimeout(10000)
 const errors=[]; page.on('pageerror',e=>errors.push(e.message))
 await page.setContent('<html lang="zh"><body style="margin:24px;font-family:system-ui"><h2>模型选择 · 额度联动验证</h2><div id="root" style="position:absolute;bottom:40px;left:120px;width:900px;padding:20px;border:1px solid #ddd;border-radius:12px"></div></body></html>')
 await page.addScriptTag({path:join(dirname(require.resolve('react/package.json')), 'umd/react.development.js')})
 await page.addScriptTag({path:join(dirname(require.resolve('react-dom/package.json')), 'umd/react-dom.development.js')})
 await page.evaluate(()=>{window.__ModuleLoader__={load:({factory})=>window.grid=factory(n=>n==='react'?React:ReactDOM)}})
 await page.addScriptTag({path:new URL('../lib/client.js',import.meta.url).pathname})
 await page.evaluate(()=>{
   const future=new Date(Date.now()+3600000).toISOString()
   const plan=p=>({enabled:true,display:'settings',status:'ok',fetchedAt:Date.now(),refreshMinutes:15,windows:{weekly:{percent:p,resetsAt:future}}})
   window.cost={codingPlans:{zai:plan(29),minimax:plan(46),kimi:plan(100)}}
   const m=(id,name)=>({id,name})
   window.snapshot={status:'ready',current:{provider:'deepseek-official',model:'deepseek-v4-pro'},groups:[
    {id:'deepseek-official',name:'DeepSeek',models:[m('deepseek-v4-pro','DeepSeek-V4-Pro'),m('deepseek-v4-flash-vision-exp','DeepSeek-V4-Flash-Vision-Exp')]},
    {id:'deepseek-modlens',name:'DeepSeek (modlens vision)',models:[m('deepseek-v4-pro','DeepSeek-V4-Pro (modlens vision)')]},
    {id:'deepseek-account',name:'DeepSeek Account',models:[m('deepseek-v4-pro','DeepSeek-V4-Pro')]},
    {id:'zai-coding-cn',name:'zai',models:[m('glm-5.3','GLM-5.3-pro-128k-flash')]},
    {id:'minimax-cn',name:'minimax',models:[m('MiniMax-M3','MiniMax M3')]},
    {id:'kimi-coding',name:'kimi',models:[m('k3','K3 (Coding)')]},
    {id:'FallbacksChain',name:'FallbacksChain',models:[m('Auto','Auto: MiniMax-M3[all-day]')]}
   ]}
   window.listeners=new Set();window.selections=[]
   window.eventListeners=new Set();window.eventSnapshot={entries:[],change:{kind:'replace',entries:[]}}
   const eventSource={subscribe:fn=>(eventListeners.add(fn),()=>eventListeners.delete(fn)),getSnapshot:()=>eventSnapshot}
   window.appendEvents=events=>{const entries=events.map(event=>({type:'event',event}));eventSnapshot={entries:[...eventSnapshot.entries,...entries],change:{kind:'append',entries}};eventListeners.forEach(fn=>fn())}
   const directory={subscribe:fn=>(listeners.add(fn),()=>listeners.delete(fn)),getSnapshot:()=>snapshot}
   grid.apply({slots:{inject:()=>{}},get:()=>null})
   ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(grid.__test__.ModelSeat,{directory,eventSource,available:true,readCost:async()=>cost,
    select:async s=>{if(window.failNext){window.failNext=false;return {ok:false,error:{message:"Cannot switch: context compaction failed: compaction still above threshold after 2 attempts"}}}selections.push(s);window.snapshot={...snapshot,current:s};listeners.forEach(fn=>fn());return {ok:true}}}))
 })
 const open=async()=>{await page.locator('.dmg-trigger').click();if(await page.getByRole('button',{name:'启用额度联动',exact:true}).count())await page.getByRole('button',{name:'启用额度联动',exact:true}).click();await page.getByText('按剩余额度排序 · 耗尽自动收起',{exact:true}).waitFor()}
 await open()
 const names=await page.locator('.dmg-sectionName').allTextContents()
 assert.deepEqual(names,['自动备用','智谱 · Coding Plan','MiniMax · Token Plan','DeepSeek · 官方 API','DeepSeek · 账号登录'])
 assert.equal(await page.locator('.dmg-section').filter({hasText:'DeepSeek · 官方 API'}).locator('.dmg-modelCard').count(),3)
 assert.equal(await page.locator('.dmg-variant').count(),0)
 assert.equal(await page.locator('.dmg-cell[data-vision="1"]').count(),2)
 const badges=await page.locator('[data-route="minimax-cn/MiniMax-M3"] .dmg-badge').evaluateAll(es=>es.map(e=>({text:e.textContent,y:e.getBoundingClientRect().y})))
 assert.deepEqual(badges.map(b=>b.text),['日常','标准']);assert.equal(badges[0].y,badges[1].y)
 const capabilityBadges=await page.locator('[data-route="zai-coding-cn/glm-5.3"] .dmg-tags').evaluate(e=>{const r=e.getBoundingClientRect();return [...e.children].filter(c=>c.getBoundingClientRect().bottom<=r.bottom).map(c=>c.textContent)})
 assert.deepEqual(capabilityBadges.slice(0,4),['代码','推理','长文','日常'])
 const compactGrid=page.locator('.dmg-section').filter({hasText:'DeepSeek · 官方 API'}).locator('.dmg-grid')
 assert.equal(await compactGrid.evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length),3)
 const longGrid=page.locator('.dmg-section').filter({hasText:'智谱 · Coding Plan'}).locator('.dmg-grid')
 assert.equal(await longGrid.evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(' ').length),2)
 assert.equal(await page.getByRole('button',{name:'恢复',exact:true}).isDisabled(),true)
 await page.getByRole('button',{name:'标签',exact:true}).click()
 const edited=page.locator('[data-route="minimax-cn/MiniMax-M3"]')
 assert.equal(await edited.evaluate(e=>{const r=e.getBoundingClientRect();return [...e.querySelectorAll('button')].every(b=>b.getBoundingClientRect().bottom<=r.bottom)}),true)
 await edited.getByRole('button',{name:'代码',exact:true}).click()
 assert.equal(await page.getByRole('button',{name:'恢复',exact:true}).isEnabled(),true)
 await page.getByRole('button',{name:'恢复',exact:true}).click()
 assert.equal(await page.getByRole('button',{name:'恢复',exact:true}).isDisabled(),true)
 await page.getByRole('button',{name:'完成',exact:true}).click()
 await page.locator('.dmg-pop').screenshot({animations:'disabled',path:artifacts+'model-grid-light.png'})
 await page.getByRole('button',{name:/额度已用尽 · 1 个通道/}).click()
 assert.equal(await page.locator('.dmg-section').filter({hasText:'Kimi · Coding Plan'}).locator('.dmg-cell').getAttribute('data-unavailable'),'1')
 await page.locator('[data-route="deepseek-modlens/deepseek-v4-pro"]').click()
 assert.deepEqual(await page.evaluate(()=>selections.at(-1)),{provider:'deepseek-modlens',model:'deepseek-v4-pro'})
 await open()
 await page.locator('[data-route="deepseek-official/deepseek-v4-pro"]').click()
 assert.deepEqual(await page.evaluate(()=>selections.at(-1)),{provider:'deepseek-official',model:'deepseek-v4-pro'})
 await open()
 await page.evaluate(()=>{cost.codingPlans.kimi.windows.weekly.percent=10})
 await page.getByRole('button',{name:'同步额度',exact:true}).click()
 await page.getByText('剩余 90% · 周',{exact:true}).waitFor()
 assert.equal((await page.locator('.dmg-sectionName').allTextContents())[1],'Kimi · Coding Plan')
 await page.evaluate(()=>document.body.setAttribute('data-ds-dark-theme','true'))
 await page.locator('.dmg-pop').screenshot({animations:'disabled',path:artifacts+'model-grid-dark.png'})
 await page.setViewportSize({width:390,height:844})
 await page.locator('.dmg-pop').screenshot({animations:'disabled',path:artifacts+'model-grid-mobile.png'})
 const bounds=await page.locator('.dmg-pop').boundingBox();assert.ok(bounds.x>=0 && bounds.x+bounds.width<=390)
 await page.locator('.dmg-section').filter({hasText:'MiniMax · Token Plan'}).getByRole('button',{name:'隐藏该供应商',exact:true}).click()
 const all=page.getByRole('button',{name:'全部显示',exact:true});await all.waitFor()
 assert.equal(await all.evaluate(e=>getComputedStyle(e).alignItems),'center')
 await all.click();await page.locator('.dmg-sectionName').filter({hasText:'MiniMax · Token Plan'}).waitFor()
 await page.evaluate(()=>window.failNext=true)
 await page.locator('[data-route="minimax-cn/MiniMax-M3"]').click()
 await page.getByText('本对话暂不可切换 · 1 个模型已收起',{exact:true}).waitFor()
 assert.equal(await page.locator('[data-route="minimax-cn/MiniMax-M3"]').count(),0)
 assert.equal(await page.evaluate(()=>snapshot.current.provider),'deepseek-official')
 await page.getByTitle('关闭 (Esc)',{exact:true}).click()
 await open()
 assert.equal(await page.locator('[data-route="minimax-cn/MiniMax-M3"]').count(),0)
 await page.getByRole('button',{name:'恢复重试',exact:true}).click()
 assert.equal(await page.locator('[data-route="minimax-cn/MiniMax-M3"]').count(),1)
 await page.evaluate(()=>{
   snapshot={...snapshot,groups:[...snapshot.groups,{id:'openai',name:'OpenAI API',models:[{id:'gpt-test-a',name:'GPT A'},{id:'gpt-test-b',name:'GPT B'}]}]};listeners.forEach(fn=>fn())
 })
 await page.locator('[data-route="openai/gpt-test-a"]').waitFor()
 await page.evaluate(()=>appendEvents([
   {type:'request/header',time:Date.now()-20,data:{header:{config:{provider:'openai',model:'gpt-test-a'}}}},
   {type:'turn/end',time:Date.now()-10,data:{reason:{kind:'error',error:{message:'You have no credits remaining. Add credits to continue using the API.'}}}}
 ]))
 await page.getByText('API 余额不足 · 1 个通道已收起（当前模型保留）',{exact:true}).waitFor()
 assert.equal(await page.locator('[data-route^="openai/"]').count(),0)
 assert.equal(await page.locator('[data-route="minimax-cn/MiniMax-M3"]').count(),1)
 await page.getByTitle('关闭 (Esc)',{exact:true}).click();await open()
 assert.equal(await page.locator('[data-route^="openai/"]').count(),0)
 await page.evaluate(()=>{snapshot={...snapshot,current:{provider:'openai',model:'gpt-test-a'}};listeners.forEach(fn=>fn())})
 const retained=page.locator('[data-route="openai/gpt-test-a"]')
 await retained.waitFor()
 assert.equal(await retained.getAttribute('data-unavailable'),'1')
 assert.equal(await page.locator('[data-route="openai/gpt-test-b"]').count(),0)
 await page.evaluate(()=>{snapshot={...snapshot,current:{provider:'deepseek-official',model:'deepseek-v4-pro'}};listeners.forEach(fn=>fn())})
 await page.getByRole('button',{name:'充值后恢复',exact:true}).click()
 assert.equal(await page.locator('[data-route^="openai/"]').count(),2)
 assert.deepEqual(errors,[])
 console.log('PASS: real React render, quota ordering, exhausted fold, native badge, two selection payloads, recovery sort, light/dark/mobile, no page errors')
} finally {await browser.close()}
