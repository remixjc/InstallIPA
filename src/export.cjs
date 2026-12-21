const path = require('node:path')

const formats = {
  cer: '公开证书', p12: '加密证书与私钥',
  mobileprovision: '开发描述文件', zip: 'Feather 签名套件'
}

async function fetchProfile(dialog,win,session,app) {
  if (!session?.save || session.saving || !Array.isArray(session.apps) || typeof app!=='string')
    return {error:'请先登录 Apple 查询应用标识。'}
  const create = !session.apps.includes(app)
  if (create && app!=='*') return {error:'请选择当前团队已有的应用标识。'}
  session.saving = true
  try {
    if (create) {
      const {response} = await dialog.showMessageBox(win,{
        type:'question',buttons:['取消','注册并获取'],defaultId:0,cancelId:0,
        message:'为团队 '+session.team+' 注册通配符 App ID（*）？',
        detail:'这会在 Apple 开发者账号中新增标识，可能占用配额，并请求开发描述文件。不会申请证书或注册设备。取消后续导出不会撤销注册。'
      })
      if (response!==1) return {cancelled:true}
    }
    if (!session.save || session.signal.aborted) return {cancelled:true}
    session.save({action:'fetch',app,create})
    return {ok:true}
  } finally {session.saving=false}
}

async function saveFiles(dialog,win,session,format,passphrase,profile) {
  if (!session?.save || session.saving || typeof format!=='string' || !Object.hasOwn(formats,format))
    return {error:'请重新查询签名文件。'}
  const protect = format==='p12' || format==='zip'
  if (protect && (typeof passphrase!=='string' || [...passphrase.trim()].length<8 || passphrase.length>128))
    return {error:'请设置至少 8 个字符的导出密码。'}
  if (format==='zip' || format==='mobileprovision') {
    const selected=session.profiles.find(p=>p.app===profile)
    if (!selected) return {error:'请选择与证书匹配的描述文件。'}
    if (Math.min(selected.expires,session.expires)*1000<=Date.now()) return {error:'证书或描述文件已过期。'}
  }
  session.saving = true
  try {
    const {filePath,canceled} = await dialog.showSaveDialog(win,{
      title:'导出签名文件',buttonLabel:'导出',defaultPath:format==='zip'?'InstallIPA-Feather.zip':'InstallIPA.'+format,
      filters:[{name:formats[format],extensions:[format]}]
    })
    if (canceled || !filePath || !session.save || session.signal.aborted) return {cancelled:true}
    if (path.extname(filePath).toLowerCase()!=='.'+format) return {error:'请使用 .'+format+' 扩展名。'}
    session.save({format,profile,passphrase:protect?passphrase:'',destination:filePath})
    return {ok:true}
  } finally {session.saving=false}
}

module.exports = {fetchProfile,saveFiles}
