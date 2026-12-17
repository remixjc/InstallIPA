const {test,before,after} = require('node:test')
const assert = require('node:assert/strict')
const {ZipFile} = require('yazl')
const fs = require('node:fs')
const {pipeline} = require('node:stream/promises')
const path = require('node:path')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'installipa-'))
const file = path.join(dir,'示例 App.IPA')
const target = {id:'test-usb',connection:32}
let ios
async function archive(name, entry) {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from('test'),entry)
  zip.end()
  await pipeline(zip.outputStream,fs.createWriteStream(name))
}
before(async()=>{
  ios = await import('../src/device.mjs')
  await archive(file,'Payload/Sample.app/Info.plist')
})
after(()=>fs.rmSync(dir,{recursive:true,force:true}))

test('validate file type and IPA layout before transfer',async()=>{
  assert.equal((await ios.inspect(file)).name,path.basename(file))
  await assert.rejects(ios.inspect('test.txt'),/ipa/)
  const broken = path.join(dir,'broken.ipa')
  fs.writeFileSync(broken,'broken')
  await assert.rejects(ios.inspect(broken))
  await archive(broken,'Wrong/Info.plist')
  await assert.rejects(ios.inspect(broken),/Info.plist/)
})
test('keep an unpaired device separate from a ready iPad',async()=>{
  const result = await ios.discover(async()=>[target,{id:'other',connection:33}],async id=>{
    if(id==='other') throw Error('not paired')
    return {lockdown:{getDeviceInfo:async()=>({DeviceName:'Sample',DeviceClass:'iPad'}),close(){}}}
  })
  assert.deepEqual(result.map(d=>d.ready),[true,false])
  assert.equal(result[0].name,'Sample')
})
for(const scenario of ['ok','unplugged','rejected']) {
  test('stream IPA and remove temporary file: '+scenario,async()=>{
    let staged, cleaned, called = false, scans = 0
    const services = {
      async startAfcService(id,options){
        assert.equal(id,target.id)
        assert.equal(options.transport,'usbmux')
        return {exists:async()=>true,async writeFromStream(remote,stream){
          staged = remote
          const chunks = []
          for await (const chunk of stream) chunks.push(chunk)
          assert.deepEqual(Buffer.concat(chunks),fs.readFileSync(file))
        },async rmSingle(remote){cleaned=remote},close(){}}
      },
      async startInstallationProxyService(id){
        assert.equal(id,target.id)
        return {async install(remote){
          assert.equal(remote,staged)
          called=true
          if(scenario==='rejected') throw Error('ApplicationVerificationFailed')
        },close(){}}
      }
    }
    const run = ios.install(file,target,()=>{},services,async()=>{
      if(++scans===2 && scenario==='unplugged') return [{...target,connection:34}]
      return [target]
    })
    if (scenario==='ok') await run
    else await assert.rejects(run,scenario==='rejected'?/Verification/:/断开/)
    assert.equal(called,scenario!=='unplugged')
    assert.match(staged,/^PublicStaging\/.+\.ipa$/)
    assert.equal(cleaned,staged)
  })
}

test('check the main bundle for profile and signature, independent of filename',async()=>{
  for (const complete of [true,false]) {
    const name = path.join(dir,complete?'unsigned.ipa':'signed.ipa')
    const zip = new ZipFile()
    for(const item of ['Info.plist','_CodeSignature/CodeResources',
      complete?'embedded.mobileprovision':'PlugIns/Test.appex/embedded.mobileprovision']) {
      zip.addBuffer(Buffer.from('test'),'Payload/Example.app/'+item)
    }
    zip.end()
    await pipeline(zip.outputStream,fs.createWriteStream(name))
    assert.equal((await ios.inspect(name)).needsSigning,!complete)
  }
  const e = Error('ApplicationVerificationFailed: Failed to verify code signature of /private/...')
  assert.equal(ios.signatureError(e),true)
  assert.doesNotMatch(ios.explain(e),/private/)
})

test('repackage a temporary signed copy and clean up on error',async()=>{
  const {signAndInstall} = await import('../src/signing.mjs')
  const original = fs.readFileSync(file)
  const session = new AbortController()
  const credentials = {email:'test@example.invalid',password:'mock'}
  let temp
  await assert.rejects(signAndInstall({file,target,credentials,session,notify:()=>{},
    async sign(_,request){
      assert.equal(request.udid,target.id)
      assert.equal(credentials.password,undefined)
      temp = request.path
      fs.mkdirSync(path.join(temp,'_CodeSignature'))
      fs.writeFileSync(path.join(temp,'_CodeSignature','CodeResources'),'mock')
      fs.writeFileSync(path.join(temp,'embedded.mobileprovision'),'mock')
    },
    async install(copy){
      assert.notEqual(copy,file)
      assert.equal((await ios.inspect(copy)).needsSigning,false)
      throw Error('disconnected')
    }
  }),/disconnected/)
  assert.equal(fs.existsSync(temp),false)
  assert.deepEqual(fs.readFileSync(file),original)
})
test('refuse IPA symlinks before starting the signer',async()=>{
  const {unpack} = await import('../src/signing.mjs')
  const name = path.join(dir,'link.ipa')
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from('test'),'Payload/Example.app/Info.plist',{mode:0o120777})
  zip.end()
  await pipeline(zip.outputStream,fs.createWriteStream(name))
  await assert.rejects(unpack(name,dir,new AbortController().signal),/符号链接/)
})
