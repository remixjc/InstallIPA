import {createUsbmux, Services} from 'appium-ios-remotexpc'
import {openPromise} from 'yauzl'
import {randomUUID} from 'node:crypto'
import {stat} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {extname, basename} from 'node:path'

// The pinned Appium version only exports a relay-based convenience helper.
// Use the same direct session as AFC to avoid opening a local listening port.
const {openLockdownSession} = await import(new URL('./lib/lockdown/index.js',
  import.meta.resolve('appium-ios-remotexpc')))

export async function usbDevices() {
  const mux = await createUsbmux({timeout: 3500})
  try {
    return (await mux.listDevices(3500))
      .filter(d => d.Properties.ConnectionType === 'USB')
      .map(d => ({id:d.Properties.SerialNumber, connection:d.DeviceID}))
  } finally { await mux.close() }
}

const cache = new Map()
export async function discover(list = usbDevices, session = openLockdownSession) {
  const devices = await list()
  for (const id of cache.keys()) if (!devices.some(d => d.id === id)) cache.delete(id)
  return (await Promise.all(devices.map(async ({id,connection}) => {
    const previous = cache.get(id)
    if (previous?.connection === connection) return previous
    let lockdown
    try {
      ;({lockdown} = await session(id))
      const info = await lockdown.getDeviceInfo(4000)
      if (!['iPhone','iPad','iPod'].includes(info.DeviceClass)) return null
      const d = {id, connection, name:info.DeviceName || info.DeviceClass, version:info.ProductVersion, ready:true}
      cache.set(id, d)
      return d
    } catch {
      return {id, connection, name:'请解锁设备并信任电脑', ready:false}
    } finally { lockdown?.close() }
  }))).filter(Boolean)
}

export async function inspect(file) {
  if (typeof file !== 'string' || extname(file).toLowerCase() !== '.ipa')
    throw Error('请选择一个扩展名为 .ipa 的文件。')
  const meta = await stat(file)
  if (!meta.isFile()) throw Error('请选择 IPA 文件。')
  const zip = await openPromise(file)
  try {
    // Presence is a hint only. The device is authoritative for signature validity.
    const files = new Set()
    let root
    for await (const entry of zip.eachEntry()) {
      const match = /^(Payload\/[^/]+\.app\/)(Info\.plist|embedded\.mobileprovision|_CodeSignature\/CodeResources)$/.exec(entry.fileName)
      if (!match || !entry.uncompressedSize) continue
      if (match[2] === 'Info.plist') {
        if (root) throw Error('IPA 中包含多个主应用。')
        root = match[1]
      }
      files.add(entry.fileName)
    }
    if (!root) throw Error('IPA 中缺少应用的 Info.plist。')
    const needsSigning = !files.has(root+'embedded.mobileprovision') || !files.has(root+'_CodeSignature/CodeResources')
    return {name:basename(file), size:meta.size, needsSigning}
  } finally { zip.close() }
}

export async function install(file, target, report, services = Services, list = usbDevices) {
  const {size} = await inspect(file)
  async function checkTarget() {
    if (!(await list()).some(d => d.id === target.id && d.connection === target.connection))
      throw Error('目标设备已断开，请重新连接后重试。')
  }
  await checkTarget()
  const opts = {transport:'usbmux'}
  const remote = 'PublicStaging/' + randomUUID() + '.ipa'
  const afc = await services.startAfcService(target.id, opts)
  let proxy
  try {
    if (!await afc.exists('PublicStaging')) await afc.mkdir('PublicStaging')
    let last = -1
    async function* chunks() {
      let total = 0
      for await (const data of createReadStream(file, {highWaterMark:256 * 1024})) {
        total += data.length
        const percent = Math.floor(total / size * 100)
        if (percent !== last) report('正在传输', last = percent)
        yield data
      }
    }
    const {Readable} = await import('node:stream')
    await afc.writeFromStream(remote, Readable.from(chunks(), {objectMode:false}))
    await checkTarget()
    report('正在安装', 0)
    proxy = await services.startInstallationProxyService(target.id, opts)
    await proxy.install(remote, {timeoutMs:600000}, percent => report('正在安装', percent))
  } finally {
    proxy?.close()
    try { await afc.rmSingle(remote, true) } catch { /* disconnected or consumed by iOS */ }
    afc.close()
  }
}

export function signatureError(error) {
  return /verification|signature|provision|0xe80080|entitlement|integrity/i.test(error.message || String(error))
}

export function explain(error) {
  const message = error.message || String(error)
  if (signatureError(error)) return '设备拒绝了应用签名，请检查证书、描述文件和设备授权。'
  if (/pair|lockdown|trust|password|locked/i.test(message)) return '请解锁设备，在电脑和设备上确认信任后重试。'
  if (/ENOENT|EACCES/.test(message)) return '无法读取文件，请检查文件位置和访问权限。'
  if (/zip|central directory|end of file/i.test(message)) return '无法读取 IPA，请确认文件完整。'
  if (/socket|disconnected|timed? ?out|ECONN|usbmux/i.test(message)) return '设备连接中断或超时，请重新连接后重试。'
  return message.slice(0,200)
}
