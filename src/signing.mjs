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
  bundle:'主应用的 Info.plist、标识或可执行文件无效。',
  special:'此应用需要专用签名流程，无法在此安全签名。',
  input:'请输入 Apple 账号和密码。',
  network:'无法连接 Apple 或 Anisette 服务，请检查网络后重试。',
  login:'Apple 登录未完成，请检查账号、密码、双重认证和网络。',
  developer:'无法访问 Apple 开发者服务，请在开发者网站检查账号及最新协议。',
  team:'未能取得开发团队，请检查 Apple 开发者账号。',
  device:'无法向 Apple 注册此设备，请检查设备配额和团队权限。',
  keyring:'无法使用系统钥匙串，请解锁凭据存储后重试。',
  certificate:'无法取得开发证书，请检查钥匙串及证书配额。未撤销已有证书。',
  sign:'签名失败，请检查证书、应用标识配额、扩展和所需权限。'
}
const stages = {login:'正在登录 Apple 账号',prepare:'正在获取开发团队',register:'正在注册设备',sign:'正在申请证书并签名'}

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
    let result = false, reason = '签名组件意外退出。'
    const timer = setTimeout(()=>{ reason='签名超时，请重试。'; child.kill() },600000)
    function send(value) { child.stdin.write(JSON.stringify(value)+'\n') }
    child.stdin.on('error',()=>{})
    child.on('error',()=>{reason='无法启动签名组件，请重新安装 InstallIPA。'})
    child.once('close',code=>{
      clearTimeout(timer)
      session.answer = null
      if (session.signal.aborted) reject(session.signal.reason)
      else if (!code && result) resolve()
      else reject(Error(reason))
    })
    lines.on('line',line=>{
      let msg
      try { msg=JSON.parse(line) } catch { return }
      if (msg.type === 'done') result = true
      else if (msg.type === 'error') reason = errors[msg.reason] || errors.sign
      else if (Object.hasOwn(stages,msg.type)) notify({stage:stages[msg.type]})
      else if (msg.type === 'code' || msg.type === 'team') {
        session.answer = value=>{
          if (msg.type === 'code' && /^\d{6}$/.test(value)) send({code:value})
          else if (msg.type === 'team' && msg.choices.some(t=>t.id===value)) send({team:value})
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

export async function signAndInstall({file,target,credentials,binary,notify,session,install,sign=invokeSigner}) {
  const dir = await mkdtemp(join(tmpdir(),'installipa-'))
  try {
    notify({stage:'正在准备 IPA'})
    const {path,modes} = await unpack(file,dir,session.signal)
    const request = {path,udid:target.id,email:credentials.email,password:credentials.password}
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
