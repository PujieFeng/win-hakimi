# win-hakimi — Windows x64 版「哈基米」

在 **Windows x64** 上构建、运行基于官方 Antigravity 的增强客户端。产物是一个免安装目录 / ZIP，不改动官方安装目录，不运行官方安装器，也不需要管理员权限。

> 本仓库只发布源代码与可审计的注入载荷，**不包含** 250 MB 构建产物、官方安装包或 Google 闭源二进制。请按第 4 节在本机从官方客户端构建。

> 上游参考：[cli117/antigravity-hakimi](https://github.com/cli117/antigravity-hakimi)（MIT）。本项目复用其审计过的 ASAR 注入载荷、地区解锁分析与界面增强，重新实现了 Windows PE64 / NSIS 安装包处理与 Windows 侧构建、安装流程。
>
> 旧的 macOS ARM64 构建说明保留在 [README-macOS.md](README-macOS.md)。

---

## 致敬 / Credits

这个项目不是从零发明的。它站在两个开源项目的基础上，向原作者和贡献者致敬：

- **[cli117/antigravity-hakimi](https://github.com/cli117/antigravity-hakimi)** —— 直接上游，macOS ARM64 版「哈基米.app」的作者。本项目的 ASAR 注入载荷（Context Meter、中文运行时、Markdown 修复、更新器禁用）、地区解锁思路与大量界面增强来自该项目；`vendor/hakimi/payload/` 保留了其审计过的载荷。没有它，就没有 Windows 版。
- **[elviscjn-cjn/antigravity-context-viewer](https://github.com/elviscjn-cjn/antigravity-context-viewer)** —— Context Meter、额度面板与中文运行时的更早上游（v0.8.3）。cli117 的项目在当前 README 中明确感谢了它，本项目的致敬也应追溯到这一层。
- **[Google Antigravity](https://antigravity.google/)** —— 被增强的官方客户端。本项目与 Google 无关联，不分发 Google 的闭源代码，只处理用户本机合法安装的副本。

两个上游项目均以 MIT 许可发布；本项目同样使用 MIT，并在 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md) 中保留归属说明。如果你觉得这个项目有用，请先去给上游点 Star。

---

## 1. 它做什么

```text
官方 Antigravity-x64.exe（NSIS）
        │  7-Zip 只读解包（不运行安装器）
        ▼
resources/app.asar ── 注入 Context Meter / 中文 / Markdown 修复 / 禁用更新器
resources/bin/language_server.exe ── PE64 + Go pclntab 地区解锁
        │
        ▼
哈基米-<版本>-x64\
  哈基米.exe
  resources\app.asar
  resources\bin\language_server.exe
  install.cmd
        │
        ▼
哈基米-<版本>-x64.zip
```

- **只读官方安装**：默认从 `%LOCALAPPDATA%\Programs\Antigravity` 读取，或在 `--from-exe` 模式下用 7-Zip 解包官方安装器。所有修改都发生在 `work-win` / `dist-win` 的副本中。
- **身份复用**：保留内部 `productName` / 用户数据目录 `%APPDATA%\Antigravity`，与官方客户端共享登录态、历史会话和设置。入口 exe 改名为 `哈基米.exe`，但不改 Electron 的应用名，避免用户数据与单实例锁分叉。
- **便携产物**：解压即可运行；`install.cmd` 可选安装到 `%LOCALAPPDATA%\Programs\Hakimi` 并创建桌面快捷方式。
- **不签名**：构建产物没有代码签名，首次运行可能触发 SmartScreen；这是可预期的。

---

## 2. 功能

| 功能 | 说明 |
| --- | --- |
| 官方安装目录构建 | 默认读取 `%LOCALAPPDATA%\Programs\Antigravity`，只读 |
| 官方安装包构建 | `--from-exe` 用 7-Zip 解 NSIS 外壳与内层 `app-64.7z`，不执行安装器 |
| 地区解锁 | 解析 PE64 `.text` 与 Go `.gopclntab`，修补 `language_server.exe` 的免费档位分支 |
| agy CLI 地区解锁 | Windows PE64 x86-64：自动检测 `agy.exe`，备份后修补并刷新 PE checksum |
| VSCode 扩展地区解锁 | 修补扩展实际启动的 `%USERPROFILE%\.gemini\bin\agy.exe` 后端 |
| Context Meter | 顶栏上下文胶囊、模型额度、Token 热力图等上游增强 UI |
| 简体中文 | 仅作用于本地 Electron DOM 的运行时汉化，可切回英文 |
| Markdown 修复 | `remark-gfm` 单波浪线修复，避免 `~` 被误渲染为删除线 |
| 禁用上游更新器 | 用本地 idle 桩替换 `dist/updater.js`，避免与官方更新器冲突 |
| 网络代理 | 加载已保存的代理配置，仅作用于本机 Electron session |
| 共享数据 | 与官方客户端共享 `%APPDATA%\Antigravity`，不复制用户数据 |
| 免安装 | 产物是普通目录 + ZIP；安装脚本只做复制和快捷方式 |

### 明确不做

- 不修改任何提示词（System Prompt、子代理提示词、工具定义、标题提示词）。
- 不挂接 `fetch` / `WebSocket` / `XMLHttpRequest` 外发请求拦截器。
- 不统计金额、汇率、订阅费用；只保留纯 Token 用量。
- 不自动杀掉正在运行的官方 Antigravity 或哈基米。
- 不提供自动更新；官方升级后重新构建。
- 不支持 Windows ARM64；只支持 x64。

---

## 3. 环境要求

### 构建机

- Windows 10/11 x64
- **Node.js >= 22.4.0**
- `7-Zip`（仅 `--from-exe` 需要；`--from-app` 不需要）
- 约 2 GB 空闲磁盘（官方安装器 166 MiB + 解包/重打包临时空间）

Node 不在 PATH 时，可设置 `WIN_HAKIMI_NODE` 指向 `node.exe`，或把 `node.exe` 放到 `runtime\node.exe`。`build.cmd` 会自动查找常见安装位置。

### 运行机

- Windows 10/11 x64
- 不需要 Node.js、7-Zip 或管理员权限
- 与官方客户端共用用户数据目录，**不要同时运行两者**

---

## 4. 快速开始

### 4.1 从已安装的官方客户端构建

```bat
cd D:\win-hakimi
build.cmd
```

默认源：

```text
%LOCALAPPDATA%\Programs\Antigravity
```

也可以显式指定：

```bat
build.cmd --from-app "%LOCALAPPDATA%\Programs\Antigravity"
```

### 4.2 从官方安装包构建（不需要先安装）

```bat
build.cmd --from-exe D:\downloads\Antigravity-2.39.0-x64.exe
```

构建流程：

1. 校验源目录/安装包，拒绝已经注入过哈基米的目录；
2. 7-Zip 解包 NSIS 外壳与内层 `app-64.7z`；
3. 复制官方应用到 `dist-win\哈基米-<版本>-x64`；
4. 注入 Context Meter / 中文 / Markdown 修复 / 更新器桩；
5. 对 `language_server.exe` 做 PE64 地区解锁；
6. 写入 `resources\hakimi-build-meta.json`；
7. 生成 `install.cmd` / `install.ps1` / `README.txt`；
8. 用 7-Zip 压缩为 `哈基米-<版本>-x64.zip`，并写 `.sha256` 与 `build-info.json`。

输出：

```text
dist-win\
  哈基米-2.39.0-x64\
  哈基米-2.39.0-x64.zip
  哈基米-2.39.0-x64.zip.sha256
  build-info.json
```

`build.cmd` 只是 Node 启动器，不依赖 PowerShell 执行策略。若系统允许本地脚本，也可以：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\build.ps1 --from-exe D:\downloads\Antigravity-2.39.0-x64.exe
```

macOS 构建入口保留为 `build-mac.cmd` / `build-mac.ps1`，说明见 [README-macOS.md](README-macOS.md)。

### 4.3 运行或安装

解压 ZIP 后：

```text
直接运行：双击 哈基米.exe
可选安装：双击 install.cmd
```

`install.cmd` 会复制到 `%LOCALAPPDATA%\Programs\Hakimi`，创建桌面快捷方式「哈基米」，然后启动。卸载只需退出应用并删除该目录；用户数据仍在 `%APPDATA%\Antigravity`，需要彻底清除时再手动删除。

### 4.4 agy CLI 与 VSCode 扩展解锁

`agy.exe` 是 Google Antigravity 的命令行客户端二进制，**不在本项目仓库内**；上游 `cli117/antigravity-hakimi` 也只提供补丁器，不分发该二进制。Windows 上常见位置是 VSCode 扩展下载的：

```text
%USERPROFILE%\.gemini\bin\agy.exe
```

解锁工具也会检测 `%USERPROFILE%\.antigravity\...`、用户 `bin`、`AGY_CLI_BIN` 和 `PATH`。应用会先备份到 `%APPDATA%\AntigravityContextMeter\backups\cli-unlock`，再修补 PE `.text` 中的地区分支并刷新 PE checksum。执行前请退出所有 `agy.exe` 进程，否则 Windows 会拒绝覆盖正在使用的文件。

```bat
:: 只检查
node scripts\cli-unlock.js --analyze
node scripts\vscode-unlock.js --analyze

:: 指定路径并应用
node scripts\cli-unlock.js --apply --binary "C:\Users\<你>\.gemini\bin\agy.exe"
node scripts\vscode-unlock.js --apply

:: 或使用 npm 快捷方式（等价于 --apply）
npm run unlock:cli -- --binary "C:\Users\<你>\.gemini\bin\agy.exe"
npm run unlock:vscode
```

应用内的 Context Meter 设置页也保留了「⌨️ agy CLI 地区解锁」卡片；Windows 构建现在会走同一套 PE64 分析、备份和校验流程。

---

## 5. 本次 2.39.0 实测

| 项目 | 值 |
| --- | --- |
| 官方安装包 | `Antigravity-x64.exe`，174,387,528 bytes |
| 官方安装包 SHA-256 | `1ec24fc86139629d4a678bc8c0ceb9948c2f8e5591694b3b02abfbac8ac9eb39` |
| 官方应用版本 | 2.39.0 |
| 构建产物 | `哈基米-2.39.0-x64.zip` |
| 产物大小 | 250,052,666 bytes（238.5 MiB） |
| 产物 SHA-256 | `e8f4dd5e524c5447af5cb6cb13c9309a9e5bd946b99826e3ed8dab6c01e3a655` |
| ASAR Header SHA-256 | `395d7d99601bc1a1366ce2198fe3a356740fe200d03671e850a65a890c19c829` |
| ASAR SHA-256 | `a137e4d943c5ab987e20ccb021ae28b1b9e98427c358a305b5330d60c0d90bcf` |
| language_server SHA-256 | `a47a357a459e655897f24b0509baa867415f11c11c8418f4de511f59b2b41e1f` |

地区解锁：

```text
function  google3/third_party/jetski/language_server/auth_client/authclient.checkFreeTierEligibility
cmp       54989033 (0x34710e9)
branch    54989037 (0x34710ed)
target    54988804 (0x34710ec4)
before    0f 85 11 ff ff ff   jne target
after     90 e9 11 ff ff ff   nop; jmp target
```

构建完成后在同一台 Windows 机器上实测：

- `哈基米.exe` 正常启动，spawn 已修补的 `language_server.exe`；
- 登录页显示「欢迎使用 Antigravity！/ 通过 Google 继续」；
- 顶栏 Context Meter 宿主存在，Shadow DOM 渲染 15 个子节点，尺寸约 288×28；
- 没有 Electron ASAR 完整性报错；
- `7z t` 校验 ZIP 通过（34 个目录、459 个文件）。

---

## 6. 验证

构建后运行只读验证：

```bat
build.cmd --help
node scripts\verify-win-build.js dist-win\哈基米-2.39.0-x64
```

验证项：

- ASAR header / 文件 SHA-256 与元数据一致；
- `dist/updater.js` 已被 idle 桩接管，且没有 Squirrel 引用；
- preload 含 Context Meter 与简体中文注入；
- main 入口含 `hakimi-network`；
- ASAR 内 `icon.png` 存在；
- `language_server.exe` 的地区解锁分支字节已从 `0f85...` 变为 `90e9...`；
- 入口 `哈基米.exe` 存在。

测试：

```bat
npm test
```

当前 28 个测试全部通过，包括 Windows PE64 解析、真实官方 `language_server.exe` 未修补状态、已构建 2.39 的已修补状态、agy CLI 的 PE 路径检测、VSCode 后端路径解析、`--dry-run` JSON、以及原有 ASAR / ZIP / 清单测试。

ZIP 完整性：

```bat
"C:\Program Files\7-Zip\7z.exe" t dist-win\哈基米-2.39.0-x64.zip
```

---

## 7. 已知限制

- **未做代码签名**：Windows SmartScreen 可能拦截首次运行；不要通过“绕过”脚本分发，应由使用者自行确认。
- **仅 x64**：不支持 Windows ARM64；`language_server.exe` 与 `agy.exe` 的 PE 分析只走 x86-64 分支。
- **agy/VSCode 后端不随仓库分发**：`agy.exe` 由 Google 或 VSCode 扩展安装；扩展更新后可能替换该文件，需要重新运行 `unlock:vscode`。
- **补丁不绕过服务端校验**：`agy` 地区解锁同样只跳过客户端分支；Google 后端的账号验证、额度与地区策略仍会生效。
- **版本相关**：PE 分析器支持当前 `ValidateAndOnboardAccount` 与 `checkFreeTierEligibility` 两代形态；官方大版本改动后可能需要更新分析器并重新跑真实二进制测试。
- **不能与官方同时运行**：共享 `%APPDATA%\Antigravity` 与单实例锁；同时启动会抢同一个实例。
- **窗口标题仍是 Antigravity**：这是 Electron `productName`，保留它才能复用官方用户数据目录；开始菜单/桌面快捷方式名为「哈基米」。
- **不自动更新**：官方发布新版本后重新构建，不要用官方更新器覆盖产物。
- **服务端仍会校验 Google 账号**：地区解锁只跳过客户端免费档位分支，不绕过 Google 的账号身份/地区校验。实测登录后若服务端返回 403 `Verify your account to continue.`，界面会显示「错误 / 需要验证身份」和 Error ID；这是账号级要求，按提示完成 Google 账号验证，或改用符合 Antigravity 条件的账号。Error ID 只是产品支持用的追踪码，不是本地故障码。
- **未验证登录后的完整额度行为**：地区解锁分支字节、进程启动、登录页与主界面 DOM 已验证；登录后服务端仍可能按账号状态拒绝请求（见上一条）。
- **agy/VSCode 补丁尚未在真实 agy.exe 上实测**：本机未安装 `agy` 或 VSCode 扩展；PE 路径、备份、checksum 与地区分支逻辑是用官方 `language_server.exe` 验证的。首次使用请先 `--analyze`，并保留自动备份。
- **未在无 Node 的干净 Windows 上做端到端安装测试**：当前验证覆盖构建、解包、启动、DOM 与 ZIP 完整性；`install.cmd` 只做目录复制和快捷方式，逻辑简单但没有在全新用户配置上跑过。

---

## 8. 目录

```text
src/
  win-builder.js        Windows x64 构建入口
  pe-region-unlock.js   PE64 地区解锁的兼容转发（实现随 payload 打包）
  asar-repack.js        ASAR 重打包（保留 unpacked 元数据）
  builder.js            macOS ARM64 构建入口（保留）
  manifest.js           官方更新清单解析（macOS 流程使用）
scripts/
  verify-win-build.js   Windows 产物只读验证
  cli-unlock.js         agy CLI 地区解锁命令行入口
  vscode-unlock.js      VSCode 扩展后端 agy.exe 解锁入口
  cdp-eval.js           CDP DOM 冒烟测试辅助
vendor/hakimi/payload/  上游注入载荷（含 pe-region-unlock.js）
test/                   Node 测试
mac/                    macOS 收尾脚本（保留）
dist-win/               Windows 产物
work-win/               临时构建目录（仅在 --keep-work 时保留）
```

---

## 9. 许可证

MIT。上游 `antigravity-hakimi` 亦为 MIT；本项目保留其版权与许可声明。Antigravity 本身归 Google 所有，本项目与 Google 无关联。