# InstallIPA · 安装IPA

通过 USB 将已签名的 IPA 文件安装到 iPhone 或 iPad。文件在本机与设备之间传输，无需在 InstallIPA 中登录 Apple 账户。软件不负责签名、续签或绕过 iOS 验证。

[网站与下载](https://remixjc.github.io/InstallIPA/) · [GitHub Releases](https://github.com/remixjc/InstallIPA/releases/latest)

## 使用

1. 选择适配电脑的安装包，核对 Release 中的 SHA256SUMS.txt。
2. 用 USB 数据线连接并解锁设备，在电脑和设备上确认信任。多台设备同时连接时选择目标，检查设备名称和标识末六位。
3. 将一个 IPA 拖进窗口，或点击「选择 IPA 文件」。已选中并连接设备时会直接安装。先选文件再连接时，点击「安装到设备」。传输和安装期间保持连接。

| 电脑 | 版本 | 首次连接 |
| --- | --- | --- |
| macOS 13+ | Apple 芯片 arm64 或 Intel x64，DMG | 在访达选择设备并确认信任 |
| Windows 10 / 11 | x64，EXE | 安装并打开 Apple 设备应用，确认能看到设备 |
| Linux 桌面 | x64，AppImage | 启用 usbmuxd，安装 libimobiledevice 工具，运行 `idevicepair pair` |

macOS 使用临时签名，未经 Apple 公证。Windows 没有发行者签名。系统可能拦截运行，请确认来源与校验和。Linux 请授予 AppImage 执行权限，部分发行版需要 FUSE 2。仅安装可信来源、签名有效且授权目标设备的 IPA。开发签名的应用可能需要在设备上打开开发者模式。

[Apple 信任设置](https://support.apple.com/zh-cn/109054) · [Appium 设备通信库](https://github.com/appium/appium-ios/tree/main/packages/remotexpc)

## 开发和发布

使用 Node.js 24 和 npm，在项目目录运行 `npm ci`、`npm test`、`npm start`。使用 `npm run pack` 打包当前系统。macOS 需要 Xcode 命令行工具。

- 设备扫描只列出 USB 设备，通过 AFC 流式传输至 PublicStaging，再调用 Installation Proxy 并尝试清理暂存文件。协议库固定版本，升级时需检查直接连接的 lockdown 会话接口。
- 更新 package.json 和锁文件版本，提交并推送 main 后推送对应的 vX.Y.Z 标签。Release 工作流分别测试构建，全部成功后生成 SHA-256 摘要并创建 GitHub Release。
- 下载页来自 site/，通过 Pages 工作流部署。下载链接指向最新稳定版中固定命名的资源。
- 单元测试使用模拟服务，实际发布验证仍需已配对设备与授权 IPA。请勿提交真实 IPA、设备标识或配对记录。
