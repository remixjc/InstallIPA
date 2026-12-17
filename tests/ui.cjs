// Run with node tests/ui.cjs after installing Playwright Chromium or Chrome.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
async function test() {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'})
  try {
    const page = await browser.newPage({viewport:{width:560,height:520},deviceScaleFactor:2})
    page.setDefaultTimeout(5000)
    await page.addInitScript(()=>{
      window.devices = [{id:'sampleABC123',name:'我的 iPhone',version:'18.5',ready:true}]
      window.calls = []
      window.ipa = {
        platform:'darwin',devices:async()=>window.devices,
        choose:async file=>({name:file?.name || 'Demo.ipa'}),
        progress:f=>window.report=f,
        install:async id=>{
          window.calls.push(id)
          window.report('正在安装',67)
          return await new Promise(resolve=>window.finish=resolve)
        }
      }
    })
    await page.goto(pathToFileURL(path.resolve('src/index.html')).href)
    await page.waitForSelector('.ready')
    if (process.argv.includes('--preview')) await page.screenshot({path:'site/preview.png'})
    await page.evaluate(()=>window.devices.push({id:'tablet987654',name:'测试设备'.repeat(30),ready:true}))
    await page.click('#refresh')
    assert.equal(await page.inputValue('#target'),'')
    await page.click('#action')
    assert.equal(await page.isDisabled('#action'),true)
    await page.selectOption('#target','tablet987654')
    await page.click('#action')
    await page.waitForSelector('progress')
    assert.equal(await page.isDisabled('#target'),true)
    await page.evaluate(()=>window.finish({error:'签名无效'}))
    await page.waitForSelector('#message.error')
    await page.selectOption('#target','sampleABC123')
    await page.evaluate(()=>{
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['mock'],'拖放示例.ipa'))
      window.dispatchEvent(new DragEvent('drop',{dataTransfer}))
    })
    await page.waitForSelector('progress')
    assert.equal(await page.innerText('h1'),'拖放示例.ipa')
    await page.evaluate(()=>window.finish({ok:true}))
    await page.waitForSelector('#message.success')
    assert.deepEqual(await page.evaluate(()=>window.calls),['tablet987654','sampleABC123'])
    console.log('UI passed')
  } finally {await browser.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1})
