const {spawnSync} = require('node:child_process')
const {copyFileSync, mkdirSync} = require('node:fs')
const path = require('node:path')
const arch = process.argv[2] || process.arch
const platform = {darwin:'apple-darwin',linux:'unknown-linux-gnu',win32:'pc-windows-msvc'}[process.platform]
const target = {arm64:'aarch64',x64:'x86_64'}[arch]+'-'+platform
const binary = 'installipa-signer'+(process.platform==='win32'?'.exe':'')
const build = spawnSync('cargo',['build','--release','--locked','--target',target],{stdio:'inherit',cwd:'signer'})
if (build.status !== 0) throw build.error || Error('Failed to build signer')
mkdirSync('native',{recursive:true})
copyFileSync(path.join('signer','target',target,'release',binary),path.join('native',binary))
