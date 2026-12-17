const {app, BrowserWindow, dialog, ipcMain, Menu} = require('electron')
const path = require('node:path')
let win, ios, pending, busy = false, devices = []

function openWindow() {
  win = new BrowserWindow({
    width:560, height:520, minWidth:450, minHeight:480, useContentSize:true,
    title:'InstallIPA · 安装IPA', backgroundColor:'#ffffff',
    webPreferences:{preload:path.join(__dirname,'preload.cjs'), sandbox:true, contextIsolation:true, nodeIntegration:false}
  })
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}))
  win.webContents.on('will-navigate', e => e.preventDefault())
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
handle('install', async id => {
  const device = devices.find(d => d.id === id && d.ready)
  if (busy || !pending || !device) throw Error('请检查设备和 IPA 文件。')
  busy = true
  try {
    await ios.install(pending, device, (stage,percent) => win.webContents.send('progress',stage,percent))
    pending = null
    return {ok:true}
  } finally { busy = false }
})
app.whenReady().then(async () => {
  ios = await import('./device.mjs')
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  else Menu.setApplicationMenu(Menu.buildFromTemplate([{role:'appMenu'},{role:'editMenu'},{role:'windowMenu'}]))
  openWindow()
  app.on('activate', () => { if (!win) openWindow() })
}).catch(error => { console.error(error); app.exit(1) })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
