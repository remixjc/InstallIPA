const {contextBridge,ipcRenderer,webUtils} = require('electron')
contextBridge.exposeInMainWorld('ipa',{
  devices:()=>ipcRenderer.invoke('devices'),
  choose:file=>ipcRenderer.invoke('choose', file && webUtils.getPathForFile(file)),
  install:id=>ipcRenderer.invoke('install',id),
  progress:callback=>ipcRenderer.on('progress',(_,stage,percent)=>callback(stage,percent)),
  platform:process.platform
})
