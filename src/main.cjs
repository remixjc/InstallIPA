const electron = require('electron')
const {app, BrowserWindow, dialog, ipcMain} = electron
const {fetchProfile,saveFiles} = require('./export.cjs')
const {createTray} = require('./tray.cjs')
const path = require('node:path')
let win, ios, pending, signing, busy = false, devices = []

let tray, quitting = false
const profilesDir = path.join(app.getPath('userData'),'profiles')
const binary = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname,'..','native'),
  process.platform === 'win32' ? 'installipa-signer.exe' : 'installipa-signer')

function showWindow() {
  if (!win) openWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
function command(action) {
  showWindow()
  if (busy) return
  const send = ()=>win?.webContents.send('menu-command',action)
  if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load',send)
  else send()
}

function openWindow() {
  win = new BrowserWindow({
    width:560, height:520, minWidth:450, minHeight:480, useContentSize:true,
    title:'InstallIPA · 安装IPA', backgroundColor:'#ffffff',
    webPreferences:{preload:path.join(__dirname,'preload.cjs'), sandbox:true, contextIsolation:true, nodeIntegration:false, devTools:!app.isPackaged, spellcheck:false}
  })
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.on('render-process-gone', () => signing?.abort())
  win.on('close', e => {
    if (busy) {
      e.preventDefault()
      quitting = false
      showWindow()
      dialog.showMessageBox(win,{message:'请先取消当前操作或等待完成。'})
    } else if (tray && !quitting) {
      e.preventDefault()
      win.hide()
    }
  })
  win.on('closed', () => { win = null; pending = null })
  win.loadFile(path.join(__dirname,'index.html'))
}

const handle = (channel, fn) => ipcMain.handle(channel, async (event,...args) => {
  if (event.senderFrame !== win?.webContents.mainFrame) return
  try { return await fn(...args) } catch (error) { return {error:ios.explain(error)} }
})
handle('devices', async () => {
  if (!busy) devices = await ios.discover()
  return devices
})
handle('choose', async file => {
  if (busy) return
  if (file === undefined) {
    const {canceled,filePaths} = await dialog.showOpenDialog(win,{
      properties:['openFile'],filters:[{name:'IPA',extensions:['ipa']}]
    })
    if (canceled) return
    file = filePaths[0]
  }
  pending = null
  const info = await ios.inspect(file)
  pending = file
  return info
})
handle('sign-answer',value=>typeof value === 'string' && signing?.answer?.(value))
handle('sign-cancel',()=>{ signing?.abort() })
handle('export-certificate',async credentials=>{
  if (busy || typeof credentials?.email !== 'string' || !credentials.email.trim()) return {error:'请先填写 Apple ID。'}
  const request = {operation:'export',profilesDir,email:credentials.email.trim()}
  if (credentials.online) {
    if (!credentials.consent || typeof credentials.password !== 'string' || !credentials.password)
      return {error:'请确认登录并查询证书。'}
    request.password = credentials.password
    delete credentials.password
  }
  busy = true
  signing = new AbortController()
  try {
    const {invokeSigner} = await import('./signing.mjs')
    await invokeSigner(binary,request,msg=>win.webContents.send('sign-event',msg),signing)
    return {ok:true}
  } catch(error) {
    if (signing.signal.aborted) return {cancelled:true}
    return {error:error.reason ? error.message : '导出未完成，请重试。',lookup:error.reason==='noCache'}
  } finally {
    busy = false
    signing = null
  }
})
handle('fetch-profile',id=>fetchProfile(dialog,win,signing,id))
handle('save-certificate',(format,passphrase,profile)=>saveFiles(dialog,win,signing,format,passphrase,profile))
handle('install', async (id,credentials) => {
  const device = devices.find(d => d.id === id && d.ready)
  if (busy || !pending || !device) throw Error('请检查设备和 IPA 文件。')
  busy = true
  const file = pending
  const progress = (stage,percent) => win.webContents.send('progress',stage,percent)
  try {
    const info = await ios.inspect(file)
    if (!credentials && info.needsSigning) return {needsSigning:true}
    if (credentials) {
      if (credentials.consent !== true || typeof credentials.email !== 'string' ||
          !credentials.email.trim() || typeof credentials.password !== 'string' || !credentials.password)
        throw Error('请确认登录与签名授权。')
      if (!(await ios.usbDevices()).some(d=>d.id===device.id && d.connection===device.connection))
        throw Error('设备已断开，请重新连接。')
      const {signAndInstall} = await import('./signing.mjs')
      signing = new AbortController()
      await signAndInstall({file,profilesDir,target:device,binary,credentials,session:signing,
        notify:msg=>win.webContents.send('sign-event',msg),
        install:async signed=>{
          if ((await ios.inspect(signed)).needsSigning) throw Error('签名结果缺少描述文件或签名资源。')
          signing = null
          progress('正在连接设备',0)
          await ios.install(signed,device,progress)
        }
      })
    } else {
      await ios.install(file, device, progress)
    }
    pending = null
    return {ok:true}
  } catch(error) {
    if (signing?.signal.aborted) return {cancelled:true}
    if (!credentials && ios.signatureError(error)) return {needsSigning:true,rejected:true}
    if (credentials && signing) return {error:error.message.length < 90 && /[一-龥]/.test(error.message) ? error.message : '签名失败，请检查文件、网络和凭据存储。'}
    throw error
  } finally { busy = false; signing = null }
})
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance',()=>{ if (ios) showWindow() })
  app.on('before-quit',()=>{ quitting = true })
  app.on('will-quit',()=>tray?.destroy())
  app.whenReady().then(async () => {
    ios = await import('./device.mjs')
    openWindow()
    try { tray = createTray(electron,showWindow,command) }
    catch { console.warn('系统托盘不可用，仍可从主窗口操作。') }
    app.on('activate',showWindow)
  }).catch(error => { console.error(error); app.exit(1) })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
}
