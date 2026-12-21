const byId = id => document.getElementById(id)
const target = byId('target'), drop = byId('drop'), action = byId('action')
const refresh = byId('refresh'), change = byId('change'), statusLabel = byId('status')
const heading = byId('heading'), message = byId('message'), progressBar = document.querySelector('progress')
const driver = {
  win32:'安装并打开 Apple 设备应用，选择设备并点击“信任”。',
  darwin:'在访达的侧边栏选择设备，点击“信任”。',
  linux:'安装并启动 usbmuxd，使用 libimobiledevice 的 idevicepair pair 完成配对。'
}[window.ipa.platform]
byId('driver').textContent = driver
byId('help').onclick = () => document.querySelector('dialog').showModal()
const signer = byId('signer'), login = byId('login'), challenge = byId('challenge')
const code = byId('code'), team = byId('team'), working = byId('working')
const method = byId('method'), confirmChallenge = byId('confirmChallenge')
const lookup = byId('lookup'), backup = byId('backup'), source = byId('source')
const exportButton = byId('export'), format = byId('format')
const passphrase = byId('passphrase'), repeat = byId('repeat')
let exporting = false
function problem(id,text='') {
  byId(id).textContent = text
  byId(id).hidden = !text
}
function updateSource() {
  const local = source.value === 'local'
  byId('onlinePolicy').hidden = byId('onlinePassword').hidden = local
  byId('lookupConsent').disabled = byId('applePassword').disabled = local
  byId('lookupConsent').checked = false
  byId('applePassword').value = ''
  byId('offlineHint').hidden = !local
  byId('findCertificate').textContent = local?'查找证书':'登录并查询'
  problem('lookupError')
}
source.onchange = updateSource
const profile = byId('profile'), deviceList = byId('deviceList'), saveButton = byId('save')
let files, protecting = false, onlineAgain = false
const hasProfile = ()=>['zip','mobileprovision'].includes(format.value)
const selectedProfile = ()=>files.profiles.find(p=>profile.value==='local:'+p.app)
function dateLabel(seconds) {
  const date = new Date(seconds*1000)
  return date.toLocaleDateString('zh-CN')+(date<=new Date()?'（已过期）':'')
}
function updateFormat() {
  const kit = format.value==='zip'
  const needsPassword = format.value==='p12' || protecting
  const selected = selectedProfile()
  const choose = hasProfile() && !protecting
  const remote = profile.value.startsWith('remote:')
  byId('back').hidden = !protecting
  byId('formatLabel').hidden = protecting
  byId('profileLabel').hidden = !choose || !profile.options.length
  byId('profileSummary').hidden = !choose || !selected
  byId('passLabel').hidden = byId('repeatLabel').hidden = !needsPassword
  passphrase.disabled = repeat.disabled = !needsPassword
  passphrase.value = repeat.value = ''
  saveButton.disabled = false
  saveButton.textContent = '选择保存位置…'
  problem('saveError')
  signView(backup,protecting?'设置 Feather 导出密码':'导出签名文件',
    protecting?'解压 ZIP 后，将 .p12 和 .mobileprovision 一起导入 Feather。':'已匹配本机私钥，请核对团队与有效期。')
  let hint = needsPassword?'请保管好签名私钥和导出密码。':'仅含公开证书，无法单独用于签名。'
  if (protecting) hint = 'ZIP 内的 .p12 受密码保护。描述文件包含设备标识，密码不会写入 ZIP。'
  if (choose) {
    if (selected) {
      byId('profileId').textContent = selected.app
      byId('profileDate').textContent = '描述文件到期 '+dateLabel(selected.expires)
      byId('viewDevices').textContent = '查看设备（'+selected.devices.length+'）'
      hint = kit?'ZIP 包含加密的 .p12 和当前描述文件。':'描述文件包含注册设备的 UDID，请妥善保管。'
      if (selected.app.endsWith('*')) hint+=' 通配符不支持部分权限。'
      if (target.value && !selected.devices.includes(target.value)) hint+=' 当前设备不在授权列表中。'
      if (kit) saveButton.textContent='下一步'
      if (Math.min(files.expires,selected.expires)*1000<=Date.now()) {
        saveButton.disabled=true
        hint='证书或描述文件已过期，请从 Apple 重新获取。'
      }
    } else if (remote) {
      const id=profile.value.slice(7)
      const create = id==='*' && !files.apps.includes('*')
      hint = create?'确认后会在当前团队注册 * 标识并申请描述文件。部分权限要求专用 App ID。':'为 '+id+' 请求开发描述文件。Apple 可能创建或更新该描述文件。'
      saveButton.textContent = create?'申请通配符…':'获取描述文件'
    } else {
      saveButton.textContent='从 Apple 查询'
      hint=files.online?'未能列出应用标识，请重新登录并检查团队权限。':'本机暂无匹配的描述文件。可从 Apple 获取原应用的描述文件，或申请通配符。'
    }
  }
  byId('backupHint').textContent=hint
}
format.onchange = profile.onchange = updateFormat
byId('back').onclick=()=>{ protecting=false;updateFormat();format.focus() }
byId('viewDevices').onclick=()=>{
  const p=selectedProfile()
  byId('appIdentifier').textContent='应用标识　'+p.app+'　·　到期 '+dateLabel(p.expires)
  byId('profileDevices').replaceChildren(...p.devices.map(id=>{
    const li=document.createElement('li')
    li.classList.toggle('current',id===target.value)
    li.textContent=id+(id===target.value?'（当前设备）':'')
    return li
  }))
  signView(deviceList,'已授权设备（'+p.devices.length+'）','以下 UDID 来自所选描述文件。')
  byId('returnToFiles').focus()
}
byId('returnToFiles').onclick=()=>{updateFormat();byId('viewDevices').focus()}
function showLookup() {
  signView(lookup,'导出签名文件','使用本机已有的开发证书，不会申请或撤销证书。')
  updateSource()
}
function openExport() {
  if (busy || document.querySelector('dialog[open]')) return
  exporting = true
  showLookup()
  signer.showModal()
  byId('account').focus()
}
exportButton.onclick = openExport
lookup.onsubmit = async event=>{
  event.preventDefault()
  if (busy) return
  const email = byId('account').value.trim()
  if (!email) return problem('lookupError','请填写签名时使用的 Apple ID。')
  busy = true
  exportButton.disabled = true
  const online = source.value==='online'
  const credentials = {email,online}
  if (online) {
    credentials.password = byId('applePassword').value
    credentials.consent = byId('lookupConsent').checked
  }
  byId('applePassword').value = ''
  byId('lookupConsent').checked = false
  signView(working,'正在查找证书','正在检查本机签名记录。')
  const task = window.ipa.exportCertificate(credentials)
  credentials.password = ''
  const result = await task.catch(()=>({error:'导出未完成，请重试。'}))
  busy = false
  exportButton.disabled = false
  if (onlineAgain) {
    onlineAgain=cancelling=false
    source.value='online'
    showLookup()
    byId('applePassword').focus()
    return
  }
  if (result?.error) {
    if (result.lookup) source.value='online'
    backup.reset()
    showLookup()
    problem('lookupError',result.error)
    return
  }
  closeSigner()
  if (result?.ok) {
    kind='success'
    feedback='签名文件已导出。'
  }
  render()
  scan()
}
function showCertificate(msg) {
  const first = msg.type==='certificate'
  files={profiles:[],apps:null,...msg}
  if (first) {
    backup.reset()
    protecting=false
    format.value=files.profiles.length || files.online?'zip':'p12'
  }
  byId('details').textContent = '团队 '+msg.team+'　证书到期 '+dateLabel(msg.expires)+'\n序列号 '+msg.serial
  const previous=profile.value
  profile.replaceChildren()
  function group(label,choices) {
    if (!choices.length) return
    const g=document.createElement('optgroup')
    g.label=label
    g.append(...choices)
    profile.append(g)
  }
  group('本机已匹配',files.profiles.map(p=>new Option(p.app,'local:'+p.app)))
  if (files.apps) {
    const choices=[...files.apps].sort().map(id=>new Option(id.endsWith('*')?'通配符 · '+id:id,'remote:'+id))
    if (!files.apps.includes('*')) choices.push(new Option('申请通配符标识（*）','remote:*'))
    group('从 Apple 获取',choices)
  }
  if (!first && msg.error && previous && [...profile.options].some(o=>o.value===previous)) profile.value=previous
  updateFormat()
  if (msg.error) problem('saveError',msg.error)
  format.focus()
}
backup.onsubmit = async event=>{
  event.preventDefault()
  if (saveButton.disabled || backup.hidden || cancelling) return
  const selected=selectedProfile()
  if (hasProfile() && !selected) {
    if (!profile.value) {
      onlineAgain=true
      return cancelSigning(event)
    }
    const id=profile.value.slice(7)
    signView(working,'正在获取描述文件','所选应用标识为 '+id)
    const result=await window.ipa.fetchProfile(id).catch(()=>({error:'无法获取描述文件。'}))
    if (!result.ok && exporting && !cancelling && busy) {
      updateFormat()
      problem('saveError',result.error)
    }
    return
  }
  if (format.value==='zip' && !protecting) {
    protecting=true
    updateFormat()
    passphrase.focus()
    return
  }
  if (!passphrase.disabled) {
    if ([...passphrase.value.trim()].length<8) return problem('saveError','请设置至少 8 个字符的导出密码。')
    if (passphrase.value!==repeat.value) return problem('saveError','两次输入的导出密码不一致。')
  }
  problem('saveError')
  saveButton.disabled = true
  const result = await window.ipa.saveCertificate(format.value,passphrase.value,hasProfile()?selected.app:undefined).catch(()=>({error:'无法选择保存位置。'}))
  saveButton.disabled = false
  if (!exporting || backup.hidden || cancelling) return
  if (result.error) return problem('saveError',result.error)
  if (result.ok) {
    backup.reset()
    signView(working,'正在导出签名文件','正在保存所选文件。')
  }
}
let authorize, cancelling = false
function signView(panel,title,reason) {
  byId('signTitle').textContent = title
  byId('reason').textContent = reason
  byId('working').querySelector('button').textContent = exporting?'取消导出':'取消签名'
  for (const form of [login,challenge,working,lookup,backup,deviceList]) form.hidden = form !== panel
}
function closeSigner() {
  authorize = null
  cancelling = false
  exporting = false
  backup.reset()
  lookup.reset()
  files=null
  profile.replaceChildren()
  byId('profileDevices').replaceChildren()
  for (const id of ['details','appIdentifier','profileId','profileDate','backupHint']) byId(id).textContent=''
  login.reset()
  challenge.reset()
  team.replaceChildren()
  method.replaceChildren()
  signer.close()
}
function requestLogin(rejected) {
  const why = rejected ? '设备拒绝了原签名' : '此 IPA 缺少签名或描述文件'
  signView(login,'使用 Apple ID 签名',why+'。签名后安装到 '+target.selectedOptions[0].textContent+'。')
  signer.showModal()
  byId('email').focus()
  return new Promise(resolve=>{ authorize = resolve })
}
login.onsubmit = event => {
  event.preventDefault()
  const email = byId('email').value.trim()
  if (!email || !authorize) return
  authorize({email,password:byId('password').value,consent:byId('consent').checked})
  authorize = null
  login.reset()
  signView(working,'正在准备签名','请保持设备解锁并连接。')
}
function cancelSigning(event) {
  event.preventDefault()
  if (exporting && !deviceList.hidden) return byId('returnToFiles').click()
  if (exporting && !busy) return closeSigner()
  if (authorize) { authorize(null); closeSigner() }
  else if (!cancelling) {
    cancelling = true
    signView(working,'正在取消','请稍候…')
    window.ipa.cancel()
  }
}
signer.oncancel = cancelSigning
signer.querySelectorAll('.cancel').forEach(button=>button.onclick=cancelSigning)
window.ipa.signEvent(msg=>{
  if (!signer.open || cancelling) return
  if (exporting && ['certificate','profiles'].includes(msg.type)) return showCertificate(msg)
  const field = {code,team,method}[msg.type]
  if (!field) return signView(working,msg.stage,exporting?'正在查询开发证书和应用标识。':'请保持设备解锁并连接。')
  for (const input of [code,team,method]) input.hidden = input.disabled = input !== field
  code.required = field === code
  code.value = ''
  confirmChallenge.textContent = field === method ? '发送验证码' : '继续'
  if (field === code) {
    const source = msg.sms ? '短信中' : '受信任设备上'
    signView(challenge,'双重认证',(msg.retry?'请核对验证码来源。':'')+'请输入'+source+'收到的六位验证码。')
  } else if (field === method) {
    method.replaceChildren(...msg.choices.map(option=>new Option(option.name,option.id)))
    signView(challenge,'选择验证方式',msg.retry?'上次发送未完成，请换一种验证方式。':'选择接收 Apple 六位验证码的方式。')
  } else {
    team.replaceChildren(...msg.choices.map(t=>new Option((t.name||'开发团队')+' · '+t.id,t.id)))
    signView(challenge,'选择开发团队',exporting?'仅查询所选团队的开发证书。':'将使用所选团队注册设备、申请证书并签名。')
  }
  field.focus()
})
challenge.onsubmit = event=>{
  event.preventDefault()
  if (challenge.hidden || cancelling) return
  const answer = [code,method,team].find(input=>!input.disabled).value
  code.value = ''
  signView(working,method.disabled?'正在验证':'正在请求验证码',exporting?'正在查询开发证书和应用标识。':'请保持设备解锁并连接。')
  window.ipa.answer(answer)
}

let explicit = '', file, busy = false, scanning = false, feedback = '', kind = '', hint = '', count = 0
function render() {
  heading.textContent = file?.name || '将 IPA 文件拖到这里'
  heading.title = heading.textContent
  message.textContent = feedback || hint || (file ? '已就绪，请确认目标设备' : '选择后将自动安装到当前设备')
  message.className = kind
  action.textContent = !file ? '选择 IPA 文件' : file.needsSigning ? '签名并安装' : '安装到设备'
  action.disabled = !!file && !target.value
  exportButton.disabled = busy
  action.hidden = busy
  change.hidden = !file || busy
  target.disabled = busy || !count
  refresh.disabled = busy || scanning
  drop.classList.toggle('busy',busy)
  progressBar.hidden = !busy
}
async function scan() {
  if (busy || scanning || document.hidden) return
  scanning = refresh.disabled = true
  const devices = await window.ipa.devices().catch(() => ({error:true}))
  scanning = false
  if (busy) return
  const list = Array.isArray(devices) ? devices : []
  count = list.length
  const options = list.map(d => {
    const option = new Option(d.name + (d.version ? ' · '+d.version : '') + ' · '+d.id.slice(-6),d.id)
    option.disabled = !d.ready
    return option
  })
  if (count === 1 && !list[0].ready) options.length = 0
  if (count !== 1 || !list[0].ready)
    options.unshift(new Option(count > 1 ? '请选择目标设备' : count ? list[0].name : '等待连接设备', ''))
  const key = JSON.stringify(devices)
  if (target.dataset.key !== key) {
    target.replaceChildren(...options)
    target.dataset.key = key
    if (!list.some(d => d.ready && d.id === explicit)) explicit = ''
    target.value = explicit || (count === 1 && list[0].ready ? list[0].id : '')
  }
  hint = devices.error ? driver : !count ? '请用 USB 连接 iPhone 或 iPad，并解锁设备' :
    target.value ? '' : list.some(d=>d.ready) ? '请选择要安装到的设备' : driver
  statusLabel.textContent = target.value ? '已连接' : count ? '待确认' : '未连接'
  statusLabel.classList.toggle('ready',!!target.value)
  render()
}
function fail(error) {
  feedback = error.message || String(error)
  kind = 'error'
}
async function run(input, replace = false) {
  if (busy || document.querySelector('dialog[open]')) return
  const id = target.value
  busy = true
  kind = ''
  feedback = '正在检查文件…'
  progressBar.removeAttribute('value')
  render()
  try {
    if (!file || replace) {
      const result = await window.ipa.choose(input)
      if (!result) { feedback = ''; return }
      if (result.error) { file = null; throw Error(result.error) }
      file = result
      render()
    }
    if (!id) { feedback = ''; return }
    feedback = '正在连接设备…'
    render()
    let result = file.needsSigning ? {needsSigning:true} : await window.ipa.install(id)
    if (result?.needsSigning) {
      file.needsSigning = true
      const credentials = await requestLogin(result.rejected)
      if (credentials) {
        const task = window.ipa.install(id,credentials)
        credentials.password = ''
        result = await task
      }
      if (!credentials || result?.cancelled) {
        feedback = '已取消签名，文件已保留。'
        return
      }
    }
    if (!result?.ok) throw Error(result?.error || '安装未完成，请重试。')
    feedback = file.name + ' 安装成功'
    file = null
    kind = 'success'
  } catch (error) { fail(error) }
  finally { closeSigner(); busy = false; render(); scan() }
}
window.ipa.progress((stage,percent) => {
  if (signer.open) closeSigner()
  progressBar.value = percent
  message.textContent = stage+' · '+percent+'%'
})
target.onchange = () => { explicit = target.value; feedback = kind = ''; scan() }
refresh.onclick = () => { feedback = kind = ''; scan() }
drop.onclick = event => {
  if (event.target.closest('button')) return
  run(undefined,true)
}
action.onclick = () => run()
change.onclick = () => run(undefined,true)
window.ondragover = event => { event.preventDefault(); if (!busy) drop.classList.add('drag') }
window.ondragleave = event => { if (!event.relatedTarget) drop.classList.remove('drag') }
window.ondrop = event => {
  event.preventDefault()
  drop.classList.remove('drag')
  if (busy) return
  if (event.dataTransfer.files.length !== 1) {
    fail('一次请拖入一个 IPA 文件。')
    render()
    return
  }
  run(event.dataTransfer.files[0],true)
}
window.ipa.menuCommand?.(action=>{
  if (busy || signer.open) return
  document.querySelector('dialog[open]')?.close()
  if (action==='export') openExport()
  else if (action==='install') run(undefined,true)
})
document.addEventListener('visibilitychange',()=>{
  if (!document.hidden) scan()
  else if (!busy && signer.open) closeSigner()
})
scan()
setInterval(scan,3000)
