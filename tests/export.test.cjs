const {test}=require('node:test')
const assert=require('node:assert/strict')
const {fetchProfile,saveFiles}=require('../src/export.cjs')
test('wildcard registration requires confirmation and never registers an arbitrary App ID',async()=>{
  const sent=[]
  const session={signal:new AbortController().signal,apps:['com.example'],save:msg=>sent.push(msg)}
  const reject={showMessageBox:async()=>({response:0})}
  await fetchProfile(reject,null,session,'*')
  await fetchProfile({},null,session,'other')
  assert.equal(sent.length,0)
  await fetchProfile({showMessageBox:async()=>({response:1})},null,session,'*')
  session.apps.push('*')
  await fetchProfile({},null,session,'*')
  assert.deepEqual(sent.map(m=>m.create),[true,false])
})
test('Feather export requires a password and a matching unexpired profile',async()=>{
  const sent=[]
  const expires=Date.now()/1000+600
  const session={signal:new AbortController().signal,profiles:[{app:'*',expires}],expires,save:msg=>sent.push(msg)}
  const dialog={showSaveDialog:async(_,options)=>({filePath:options.defaultPath})}
  await saveFiles(dialog,null,session,'zip','','*')
  await saveFiles(dialog,null,session,'zip','test-pass','unmatched')
  assert.equal(sent.length,0)
  await saveFiles(dialog,null,session,'zip','test-pass','*')
  await saveFiles(dialog,null,session,'mobileprovision','ignored','*')
  session.profiles[0].expires=1
  await saveFiles(dialog,null,session,'zip','test-pass','*')
  assert.deepEqual(sent.map(m=>m.destination),['InstallIPA-Feather.zip','InstallIPA.mobileprovision'])
  assert.equal(sent[1].passphrase,'')
})
