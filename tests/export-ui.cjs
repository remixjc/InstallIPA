// A synthetic account exercises both menu commands without Apple or a device.
const {chromium} = require('playwright')
const assert = require('node:assert/strict')
const {pathToFileURL} = require('node:url')
const path = require('node:path')

async function test() {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome'})
  try {
    const page = await browser.newPage({deviceScaleFactor:process.argv.includes('--preview') ? 2 : 1})
    page.setDefaultTimeout(4000)
    await page.addInitScript(()=>{
      const certificate = {type:'certificate',team:'DEMO123456',serial:'12AB34CD56EF78AB90CD12EF34AB56FF',expires:1900000000}
      window.ipa = {
        platform:'darwin', devices:async()=>[], progress:()=>{},
        signEvent:cb=>window.emitSign=cb,menuCommand:cb=>window.command=cb,
        choose:async()=>({name:'待安装.ipa',needsSigning:true}),
        exportCertificate:async credentials=>{
          if (!credentials.online && !window.cached)
            return {error:'本机没有证书副本，可登录 Apple 查询。',lookup:true}
          if (credentials.online && (!credentials.consent || !credentials.password)) throw Error('missing consent')
          if (window.kit) {
            window.emitSign({...certificate, online:true, apps:['com.test.app'],profiles:[]})
            return new Promise(resolve=>window.done=resolve)
          }
          window.emitSign(credentials.online?{type:'code',sms:true}:certificate)
          return new Promise(resolve=>window.done=resolve)
        },
        fetchProfile:async app=>{
          window.emitSign({...certificate,type:'profiles',online:true,apps:[app],profiles:[
            {app,devices:['00000000-0000000000000001','2'.repeat(40)],expires:1900000000},
            {app:'com.expired',devices:['demo'],expires:10}
          ]})
          return {ok:true}
        },
        answer:()=>window.emitSign(certificate),
        saveCertificate:async(format,passphrase)=>{
          if (window.cancelSave) {window.cancelSave=false;return {cancelled:true}}
          window.saved={format,hasPassword:!!passphrase}
          window.cached=true
          window.done({ok:true})
          return {ok:true}
        },
        cancel:()=>window.done({cancelled:true})
      }
    })
    for (const [width,height] of [[560,520],[450,480],[390,844],[1440,900]]) {
      await page.setViewportSize({width,height})
      await page.goto(pathToFileURL(path.resolve('src/index.html')).href)
      const check=async step=>{
        const overflow=await page.evaluate(()=>[document.documentElement,document.body,...document.querySelectorAll('dialog[open],header,main')].filter(e=>e.scrollWidth>e.clientWidth+1 || e.scrollHeight>e.clientHeight+1).map(e=>e.id||e.tagName))
        if(process.argv.includes('--shots')) await page.screenshot({path:'.tmp/cert-'+width+'-'+step+'.png'})
        assert.deepEqual(overflow,[],width+' '+step+' '+overflow)
      }
      await page.waitForSelector('#target[data-key]')
      await check('main')
      await page.evaluate(()=>window.command('install'))
      await page.waitForSelector('#change')
      await page.evaluate(()=>window.command('export'))
      assert.equal(await page.isVisible('#applePassword'),false)
      await check('local')
      await page.fill('#account','sample@example.invalid')
      await page.click('#findCertificate')
      await page.waitForSelector('#lookupError')
      assert.equal(await page.inputValue('#source'),'online')
      await check('online')
      await page.fill('#applePassword','mock')
      await page.check('#lookupConsent')
      await page.click('#findCertificate')
      await page.fill('#code','000123')
      await page.click('#confirmChallenge')
      await page.waitForSelector('#backup')
      assert.equal(await page.inputValue('#applePassword'),'')
      await check('p12')
      await page.fill('#passphrase','example-password')
      await page.fill('#repeat','mismatch')
      await page.click('#save')
      await page.waitForSelector('#saveError')
      await check('invalid')
      await page.fill('#repeat','example-password')
      await page.evaluate(()=>window.cancelSave=true)
      await page.click('#save')
      assert.equal(await page.isVisible('#backup'),true)
      await page.click('#save')
      await page.waitForSelector('#message.success')
      assert.deepEqual(await page.evaluate(()=>window.saved),{format:'p12',hasPassword:true})
      assert.equal(await page.inputValue('#passphrase'),'')
      for (const cancel of [true,false]) {
        await page.click('#export')
        await page.fill('#account','sample@example.invalid')
        await page.click('#findCertificate')
        await page.fill('#passphrase','example-password')
        await page.selectOption('#format','cer')
        assert.equal(await page.inputValue('#passphrase'),'')
        assert.equal(await page.isVisible('#passphrase'),false)
        assert.equal(await page.isVisible('#repeat'),false)
        await check('cer')
        if (cancel) await page.press('#save','Escape')
        else await page.click('#save')
        await page.waitForSelector('#signer',{state:'hidden'})
      }
      assert.deepEqual(await page.evaluate(()=>window.saved),{format:'cer',hasPassword:false})
      assert.equal(await page.innerText('#heading'),'待安装.ipa')
      await page.evaluate(()=>window.kit=true)
      for(const f of ['zip','mobileprovision']){
        await page.click('#export')
        await page.fill('#account','sample@example.invalid')
        await page.click('#findCertificate')
        await page.selectOption('#format',f)
        await page.selectOption('#profile','remote:*')
        await check('wildcard')
        await page.click('#save')
        await page.waitForSelector('#viewDevices')
        await check(f)
        if (width===560 && f==='zip' && process.argv.includes('--preview'))
          await page.screenshot({path:'site/feather.png'})
        await page.click('#viewDevices')
        assert.equal(await page.locator('#profileDevices li').count(),2)
        await check('devices')
        await page.click('#returnToFiles')
        await page.selectOption('#profile','local:com.expired')
        assert.equal(await page.isDisabled('#save'),true)
        await page.selectOption('#profile','local:*')
        if(f==='zip'){
          await page.click('#save')
          await check('protect')
          await page.click('#back')
          await page.click('#save')
          await page.fill('#passphrase','test-password')
          await page.fill('#repeat','test-password')
        }
        await page.click('#save')
        await page.waitForSelector('#signer',{state:'hidden'})
        assert.deepEqual(await page.evaluate(()=>window.saved),{format:f,hasPassword:f==='zip'})
      }
      console.log('Export UI passed',width)
    }
  } finally {await browser.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1})
