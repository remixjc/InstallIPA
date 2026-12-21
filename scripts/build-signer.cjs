const {execFileSync} = require('node:child_process')
const {copyFileSync, cpSync, mkdirSync, readFileSync} = require('node:fs')
const path = require('node:path')
const arch = process.argv[2] || process.arch
const platform = {darwin:'apple-darwin',linux:'unknown-linux-gnu',win32:'pc-windows-msvc'}[process.platform]
const target = {arm64:'aarch64',x64:'x86_64'}[arch]+'-'+platform
const binary = 'installipa-signer'+(process.platform==='win32'?'.exe':'')
const cwd = path.resolve('signer')

// Patch only a build-local copy of the locked crate, never the Cargo cache.
const metadata = JSON.parse(execFileSync('cargo',['metadata','--locked','--format-version','1','--filter-platform',target],
  {cwd,maxBuffer:32*1024*1024}))
const crate = metadata.packages.find(p=>p.name==='isideload' && p.version==='0.6.3')
if (!crate) throw Error('升级 isideload 后请重新检查双重认证补丁。')
const patched = path.join(metadata.target_directory,'installipa-isideload')
const source = path.dirname(crate.manifest_path)
cpSync(path.join(source,'src'),path.join(patched,'src'),{recursive:true})
copyFileSync(crate.manifest_path,path.join(patched,'Cargo.toml'))
execFileSync('git',['apply','--no-index','--whitespace=nowarn','-'],
  {cwd:patched,input:readFileSync(path.join(cwd,'isideload-0.6.3.patch'),'utf8').replace(/\r\n/g,'\n')})
const flags = ['--config','paths='+JSON.stringify([patched]),'--release','--locked','--target',target]
const testFlags = arch === process.arch ? [] : ['--no-run']
execFileSync('cargo',['test',...testFlags,...flags],{stdio:'inherit',cwd})
execFileSync('cargo',['build',...flags],{stdio:'inherit',cwd})
mkdirSync('native',{recursive:true})
copyFileSync(path.join(metadata.target_directory,target,'release',binary),path.join('native',binary))
