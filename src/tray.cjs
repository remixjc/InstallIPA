const path = require('node:path')

function createTray({Menu,Tray,nativeImage,app}, show, command) {
  const actions = () => [
    {id:'install-ipa',label:'安装 IPA…',click:()=>command('install')},
    {id:'export-certificate',label:'导出签名文件…',click:()=>command('export')}
  ]
  const mac = process.platform === 'darwin'
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    {role:'appMenu'}, {label:'文件',submenu:actions()}, {role:'editMenu'}, {role:'windowMenu'}
  ]) : null)
  const icon = nativeImage.createFromPath(path.join(__dirname,mac?'statusTemplate.png':'status.png'))
  if (mac) icon.setTemplateImage(true)
  const tray = new Tray(icon)
  tray.setToolTip('InstallIPA · 安装IPA')
  tray.setContextMenu(Menu.buildFromTemplate([
    ...actions(), {type:'separator'},
    {label:'显示主窗口',click:show},
    {label:'退出 InstallIPA',click:()=>app.quit()}
  ]))
  if (!mac) tray.on('click',show)
  return tray
}
module.exports = {createTray}
