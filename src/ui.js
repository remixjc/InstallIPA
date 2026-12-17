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
let explicit = '', file, busy = false, scanning = false, feedback = '', kind = '', hint = '', count = 0
function render() {
  heading.textContent = file?.name || '将 IPA 文件拖到这里'
  heading.title = heading.textContent
  message.textContent = feedback || hint || (file ? '已就绪，请确认目标设备' : '选择后将自动安装到当前设备')
  message.className = kind
  action.textContent = file ? '安装到设备' : '选择 IPA 文件'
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
    const result = await window.ipa.install(id)
    if (!result?.ok) throw Error(result?.error || '安装未完成，请重试。')
    feedback = file.name + ' 安装成功'
    file = null
    kind = 'success'
  } catch (error) { fail(error) }
  finally { busy = false; render(); scan() }
}
window.ipa.progress((stage,percent) => {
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
