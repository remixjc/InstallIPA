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
let authorize, cancelling = false
function signView(panel,title,reason) {
  byId('signTitle').textContent = title
  byId('reason').textContent = reason
  for (const form of [login,challenge,working]) form.hidden = form !== panel
}
function closeSigner() {
  authorize = null
  cancelling = false
  login.reset()
  challenge.reset()
  team.replaceChildren()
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
  if (msg.type === 'code' || msg.type === 'team') {
    const verify = msg.type === 'code'
    code.hidden = code.disabled = !verify
    team.hidden = team.disabled = verify
    code.required = verify
    code.value = ''
    if (verify) {
      signView(challenge,'双重认证',(msg.retry?'请重新输入。':'')+(msg.sms?'请输入短信中的六位验证码。':'请输入你在受信任设备上收到的六位验证码。'))
      code.focus()
    } else {
      team.replaceChildren(...msg.choices.map(t=>new Option((t.name||'开发团队')+' · '+t.id,t.id)))
      signView(challenge,'选择开发团队','将使用所选团队注册设备、申请证书并签名。')
      team.focus()
    }
  } else signView(working,msg.stage,'请保持设备解锁并连接。')
})
challenge.onsubmit = event=>{
  event.preventDefault()
  const answer = code.disabled ? team.value : code.value
  code.value = ''
  signView(working,'正在验证','请保持设备解锁并连接。')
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
  action.hidden = busy
  change.hidden = !file || busy
  target.disabled = busy || !count
  refresh.disabled = busy || scanning
  drop.classList.toggle('busy',busy)
  progressBar.hidden = !busy
}
async function scan() {
  if (busy || scanning) return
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
  if (busy) return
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
scan()
setInterval(scan,3000)
