const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createTray} = require('../src/tray.cjs')

test('tray routes install, export, show and quit to independent commands',()=>{
  const calls = []
  class Tray {
    setToolTip() {}
    setContextMenu(menu) {this.menu=menu}
    on() {}
  }
  const electron = {
    Tray,Menu:{buildFromTemplate:items=>items,setApplicationMenu(){}},
    nativeImage:{createFromPath:()=>({setTemplateImage(){}})},app:{quit:()=>calls.push('quit')}
  }
  const tray = createTray(electron,()=>calls.push('show'),action=>calls.push(action))
  const items = tray.menu.filter(item=>item.click)
  assert.deepEqual(items.map(item=>item.label),['安装 IPA…','导出签名文件…','显示主窗口','退出 InstallIPA'])
  for (const item of items) item.click()
  assert.deepEqual(calls,['install','export','show','quit'])
})
