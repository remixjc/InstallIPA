import {openPromise} from 'yauzl'
import yazl from 'yazl'
import {createWriteStream} from 'node:fs'
import {mkdtemp, mkdir, readdir, rm} from 'node:fs/promises'
import {join, dirname, resolve, sep} from 'node:path'
import {tmpdir} from 'node:os'
import {pipeline} from 'node:stream/promises'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

const errors = {
  noCache:'本机没有证书副本，可登录 Apple 查询。',
  missingKey:'未找到本机签名私钥，请核对签名时输入的 Apple ID 和所用电脑。',
  lookup:'无法读取开发证书，请检查网络和团队权限。',
  unmatched:'未找到匹配本机私钥的 InstallIPA 开发证书，请核对账号和团队。',
  appList:'无法读取团队应用标识，请重新登录并检查权限。',
  wildcard:'Apple 未能注册通配符标识，请核对团队权限和配额。',
  profileDownload:'未能获取描述文件，请核对团队权限和已注册设备。',
  profileInvalid:'无法读取描述文件，请重新从 Apple 获取。',
  profileMismatch:'描述文件与当前证书、团队或应用标识不匹配。',
  profileDevices:'描述文件中没有可用的设备，请先在 Apple 注册测试设备。',
  notDevelopment:'该文件不是包含开发调试权限的描述文件。',
  expired:'证书或描述文件不在有效期内，请重新获取。',
  cacheFailed:'描述文件可导出，但未能在本机保留副本。',
  exportPath:'无法写入签名文件，请检查文件扩展名及保存位置。',
  encode:'无法生成证书文件，请检查导出密码或重新查询证书。',
  exportPassword:'请设置至少 8 个字符的导出密码。',
  bundle:'主应用的 Info.plist、标识或可执行文件无效。',
  special:'此应用需要专用签名流程，无法在此安全签名。',
  input:'请输入 Apple 账号和密码。',
  network:'无法连接 Apple 或 Anisette 服务，请检查网络后重试。',
  login:'Apple 未完成登录，请检查账号和密码，或在 Apple 账号网站确认账号状态。',
  repeated:'提交验证码后，Apple 再次要求认证。已停止发码，稍后可换一种方式登录。',
  afterCode:'验证码已提交，但 Apple 未完成后续登录。请稍后重试或更换验证方式。',
  limited:'验证请求过于频繁。已停止请求，请稍后再试。',
  unavailable:'认证服务暂时不可用，请稍后再试。',
  anisette:'认证辅助数据获取或同步失败，请检查网络和 ani.iloader.app 的可用性。',
  extraStep:'Apple 要求额外验证，请先在 account.apple.com 检查账号提示。',
  smsSend:'短信验证请求失败，请稍后重试或选择受信任设备。',
  deviceSend:'无法向受信任设备发送验证码，请稍后重试或选择短信。',
  verify:'无法完成验证码校验，请稍后重试或更换验证方式。',
  invalidCode:'Apple 未接受此验证码，请确认验证码来源和有效期。',
  attempts:'已停止反复验证，请稍后再试。',
  developer:'无法访问 Apple 开发者服务，请在开发者网站检查账号及最新协议。',
  team:'未能取得开发团队，请检查 Apple 开发者账号。',
  device:'无法向 Apple 注册此设备，请检查设备配额和团队权限。',
  keyring:'无法使用系统钥匙串，请解锁凭据存储后重试。',
  certificate:'无法取得开发证书，请检查钥匙串及证书配额。未撤销已有证书。',
  sign:'签名失败，请检查证书、应用标识配额、扩展和所需权限。'
}
const stages = {lookup:'正在查找开发证书',login:'正在登录 Apple 账号',prepare:'正在获取开发团队',register:'正在注册设备',sign:'正在申请证书并签名'}

// Extract only the app into a private, throwaway directory. Never let archive
// paths or symlinks point outside it, including on Windows.
export async function unpack(file, dir, signal) {
  const zip = await openPromise(file,{strictFileNames:true})
  let root, bytes = 0
  const modes = new Map()
  try {
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const name = entry.fileName
      const match = /^Payload\/([^/]+\.app)\//.exec(name)
      if (!match) continue
      if (root && root !== match[1]) throw Error('IPA 中包含多个主应用。')
      root = match[1]
      if (name.split('/').some(p => /[:\\\0]|[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)) ||
        ((entry.externalFileAttributes>>>16)&0o170000) === 0o120000) throw Error('IPA 包含不支持的路径或符号链接。')
      if (name.endsWith('/')) continue
      const dest = resolve(dir, name)
      if (!dest.startsWith(dir+sep)) throw Error('IPA 路径无效。')
      bytes += entry.uncompressedSize
      if (bytes > 16*1024**3 || modes.size >= 150000) throw Error('IPA 解压后过大。')
      modes.set(name,entry.externalFileAttributes>>>16)
      await mkdir(dirname(dest),{recursive:true})
      await pipeline(await zip.openReadStreamPromise(entry),createWriteStream(dest,{flags:'wx',mode:0o600}),{signal})
    }
    if (!root || !modes.has('Payload/'+root+'/Info.plist')) throw Error(errors.bundle)
    return {path:join(dir,'Payload',root),modes}
  } finally { zip.close() }
}

async function repack(dir, modes, signal) {
  const zip = new yazl.ZipFile()
  async function add(relative) {
    for (const entry of await readdir(join(dir,relative),{withFileTypes:true})) {
      signal.throwIfAborted()
      const name = relative+'/'+entry.name
      if (entry.isDirectory()) await add(name)
      else if (entry.isFile()) {
        const mode = modes.get(name)
        zip.addFile(join(dir,name),name,{compress:false,mode:!mode || (mode&0o111) || !entry.name.includes('.') ? 0o100755 : 0o100644})
      } else throw Error('签名结果包含不支持的文件。')
    }
  }
  const output = join(dir,'signed.ipa')
  const writing = pipeline(zip.outputStream,createWriteStream(output,{flags:'wx'}),{signal})
  zip.on('error',err=>zip.outputStream.destroy(err))
  await Promise.all([writing,add('Payload').then(()=>zip.end()).catch(err=>zip.outputStream.destroy(err))])
  return output
}

export function invokeSigner(binary,request,notify,session) {
  return new Promise((resolve,reject)=>{
    const child = spawn(binary,[],{stdio:['pipe','pipe','ignore'],windowsHide:true,signal:session.signal})
    const lines = createInterface({input:child.stdout})
    let result = false, failure, reason = '签名组件意外退出。'
    const timer = setTimeout(()=>{ reason='签名超时，请重试。'; child.kill() },600000)
    function send(value) { child.stdin.write(JSON.stringify(value)+'\n') }
    child.stdin.on('error',()=>{})
    child.on('error',()=>{reason='无法启动签名组件，请重新安装 InstallIPA。'})
    child.once('close',code=>{
      clearTimeout(timer)
      session.answer = null
      session.save = null
      if (session.signal.aborted) reject(session.signal.reason)
      else if (!code && result) resolve()
      else reject(Object.assign(Error(reason),{reason:failure}))
    })
    lines.on('line',line=>{
      let msg
      try { msg=JSON.parse(line) } catch { return }
      if (msg.type === 'done') result = true
      else if (msg.type === 'error') {
        failure = msg.reason
        reason = errors[failure] || errors.sign
      } else if (['certificate','profiles'].includes(msg.type) && request.operation === 'export') {
        const {type,team,serial,expires,profiles=[],apps,online} = msg
        Object.assign(session,{team,expires,profiles,apps})
        session.save = value=>{
          session.save = null
          send(value)
        }
        notify({type,team,serial,expires,profiles,apps,online,error:msg.error && errors[msg.error]})
      }
      else if (Object.hasOwn(stages,msg.type)) notify({stage:stages[msg.type]})
      else if (['code','team','method'].includes(msg.type)) {
        session.answer = value=>{
          if (msg.type === 'code' && /^\d{6}$/.test(value)) send({code:value})
          else if (msg.type !== 'code' && msg.choices.some(t=>t.id===value)) send({[msg.type]:value})
          else return false
          session.answer = null
          return true
        }
        notify(msg)
      }
    })
    send(request)
    delete request.password
  })
}

export async function signAndInstall({file,profilesDir,target,credentials,binary,notify,session,install,sign=invokeSigner}) {
  const dir = await mkdtemp(join(tmpdir(),'installipa-'))
  try {
    notify({stage:'正在准备 IPA'})
    const {path,modes} = await unpack(file,dir,session.signal)
    const request = {path,profilesDir,udid:target.id,email:credentials.email,password:credentials.password}
    delete credentials.password
    await sign(binary,request,notify,session)
    session.signal.throwIfAborted()
    notify({stage:'正在打包已签名的应用'})
    const signed = await repack(dir,modes,session.signal)
    session.signal.throwIfAborted()
    await install(signed)
  } finally {
    delete credentials.password
    await rm(dir,{recursive:true,force:true,maxRetries:3})
  }
}
