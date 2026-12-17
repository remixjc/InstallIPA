# InstallIPA · 安装IPA

通过 USB 将 IPA 安装到 iPhone 或 iPad。已签名且获设备授权的应用可直接安装。缺少签名或被设备拒绝时，使用自己的 Apple ID 签名并安装，无需 Xcode。

[网站与下载](https://remixjc.github.io/InstallIPA/) · [GitHub Releases](https://github.com/remixjc/InstallIPA/releases/latest)

## 使用

1. 选择适配电脑的安装包，核对 Release 中的 SHA256SUMS.txt。
2. 用 USB 数据线连接并解锁设备，在电脑和设备上确认信任。多台设备同时连接时选择目标，检查设备名称和标识末六位。
3. 将一个 IPA 拖进窗口，或点击「选择 IPA 文件」。已选中并连接设备时会直接安装。先选文件再连接时，点击「安装到设备」。传输和安装期间保持连接。
4. 如果出现「使用 Apple ID 签名」，核对设备、阅读服务说明并确认授权，输入 Apple 账号和密码，按提示完成双重认证及开发团队选择。也可取消并更换文件。

| 电脑 | 版本 | 首次连接 |
| --- | --- | --- |
| macOS 13+ | Apple 芯片 arm64 或 Intel x64，DMG | 在访达选择设备并确认信任 |
| Windows 10 / 11 | x64，EXE | 安装并打开 Apple 设备应用，确认能看到设备 |
| Linux 桌面 | x64，AppImage | 启用 usbmuxd，安装 libimobiledevice 工具，运行 `idevicepair pair` |

macOS 使用临时签名，未经 Apple 公证。Windows 没有发行者签名。系统可能拦截运行，请确认来源与校验和。Linux 请授予 AppImage 执行权限，部分发行版需要 FUSE 2。仅安装可信来源、有权使用的 IPA。开发签名的应用可能需要在设备上打开开发者模式。

[Apple 信任设置](https://support.apple.com/zh-cn/109054) · [Appium 设备通信库](https://github.com/appium/appium-ios/tree/main/packages/remotexpc)

## Apple ID 签名（实验性）

- [isideload](https://github.com/nab138/isideload) 使用非官方 Apple 接口，可能因 Apple 服务变化、账号状态、地区、证书配额等原因失败。仅在了解并接受风险时使用。无需向维护者提供密码、验证码、证书或设备信息。
- 登录由本机独立签名进程处理，依赖第三方 ani.iloader.app 生成 Anisette 认证辅助数据。第三方会接收网络请求与生成认证数据所需的信息。密码和验证码通过本机管道传递，不保存、不写入命令行或日志。签名私钥和 Anisette 状态保存在系统凭据库。Linux 需要可用的 Secret Service 与 D-Bus。
- Apple 可能收到设备标识、应用与扩展标识等注册信息。签名可能申请开发证书、注册设备、应用标识与应用组并占用配额，不会自动撤销已有证书。取消不能撤回已提交的注册。IPA 在临时目录中处理，原文件不变。签名可能更改应用标识，应用数据与部分特殊权限可能无法沿用。暂不支持加密应用、需要注入证书的特殊工具或含符号链接的包。
- 签名有效期以 Apple 下发的描述文件为准。到期需重新签名，未提供自动续期。登录及真机安装尚未完成端到端验证。

## 开发和发布

使用 Node.js 24、npm 和 Rust stable，在项目目录运行 `npm ci`、`npm run signer`、`npm test`、`npm start`。Linux 编译需要 libdbus-1-dev 和 pkg-config。使用 `npm run pack` 打包当前系统。macOS 需要 Xcode 命令行工具。

- 设备扫描只列出 USB 设备，通过 AFC 流式传输至 PublicStaging，再调用 Installation Proxy 并尝试清理暂存文件。协议库固定版本，升级时需检查直接连接的 lockdown 会话接口。
- 更新 package.json 和锁文件版本，提交并推送 main 后推送对应的 vX.Y.Z 标签。Release 工作流分别测试构建，全部成功后生成 SHA-256 摘要并创建 GitHub Release。
- 下载页来自 site/，通过 Pages 工作流部署。下载链接指向最新稳定版中固定命名的资源。
- 单元测试使用模拟服务，实际发布验证仍需已配对设备与授权 IPA。请勿提交真实 IPA、设备标识或配对记录。
