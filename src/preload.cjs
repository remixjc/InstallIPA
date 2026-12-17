const {contextBridge,ipcRenderer,webUtils} = require('electron')
contextBridge.exposeInMainWorld('ipa',{
  devices:()=>ipcRenderer.invoke('devices'),
  choose:file=>ipcRenderer.invoke('choose', file && webUtils.getPathForFile(file)),
  install:(id,credentials)=>ipcRenderer.invoke('install',id,credentials),
  signEvent:callback=>ipcRenderer.on('sign-event',(_,message)=>callback(message)),
  answer:value=>ipcRenderer.invoke('sign-answer',value),
  cancel:()=>ipcRenderer.invoke('sign-cancel'),
  progress:callback=>ipcRenderer.on('progress',(_,stage,percent)=>callback(stage,percent)),
  platform:process.platform
})
