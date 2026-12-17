const {app, BrowserWindow, dialog, ipcMain, Menu} = require('electron')
const path = require('node:path')
let win, ios, pending, signing, busy = false, devices = []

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
      dialog.showMessageBox(win,{message:'请等待安装完成后再关闭窗口。'})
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
      const binary = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname,'..','native'),
        process.platform === 'win32' ? 'installipa-signer.exe' : 'installipa-signer')
      const {signAndInstall} = await import('./signing.mjs')
      signing = new AbortController()
      await signAndInstall({file,target:device,binary,credentials,session:signing,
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
app.whenReady().then(async () => {
  ios = await import('./device.mjs')
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  else Menu.setApplicationMenu(Menu.buildFromTemplate([{role:'appMenu'},{role:'editMenu'},{role:'windowMenu'}]))
  openWindow()
  app.on('activate', () => { if (!win) openWindow() })
}).catch(error => { console.error(error); app.exit(1) })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
