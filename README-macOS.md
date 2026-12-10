# win-hakimi — macOS ARM64 构建说明（历史）

> 当前主要目标是 **Windows x64 原生客户端**，见 [README.md](README.md)。本文档保留 macOS ARM64 构建机与收尾脚本说明。

面向 **Windows 构建机** 的 Antigravity 增强客户端构建工具：产出可在 **macOS Apple Silicon (ARM64)** 上安装的独立 `哈基米.app`，而不是在 Windows 上运行 Antigravity。

> 上游参考项目：[cli117/antigravity-hakimi](https://github.com/cli117/antigravity-hakimi)（MIT）。本仓库复用其经过审计的 ASAR 注入载荷与地区解锁核心，重新实现了 Windows 侧 ZIP/ASAR 打包流程，并增加了 macOS 端的安装收尾脚本。

---

## 1. 它做什么

```text
Windows                                    macOS (Apple Silicon)
┌─────────────────────────────┐            ┌──────────────────────────────┐
│ 官方更新源 / 本地 zip / .app │            │  finalize.command            │
│        │                    │            │   1. 校验 zip SHA-256         │
│        ▼                    │            │   2. ditto 解包到临时目录      │
│ 校验 Google SHA-512          │            │   3. 读取原签名 entitlements   │
│        │                    │            │   4. 签名 language_server      │
│        ▼                    │  复制      │   5. 签名外层 哈基米.app       │
│ 只改 3 个 ZIP 条目：          │ ─────────▶ │   6. 零残留原子替换            │
│  app.asar / LS / Info.plist │            │   7. 校验官方包未被触碰        │
│        │                    │            │   8. 打开 /Applications/哈基米.app│
│        ▼                    │            └──────────────────────────────┘
│ 哈基米-<ver>-arm64.zip       │
└─────────────────────────────┘
```

- **不预先安装原版**：默认从官方更新清单拉取最新 ARM64 官方包，校验 `SHA-512` 后构建。
- **可离线**：`--from <官方.zip>` 完全离线；`--from-app <Antigravity.app>` 在 macOS 上会用 `ditto` 只读打包后构建。
- **官方客户端只读**：`/Applications/Antigravity.app` 与 `.orig` 永远不被写入、替换、重签名或删除；安装前后会对它们做 `stat` 快照，并对 `Info.plist`、主可执行文件、`app.asar`、`language_server` 做 SHA-256 比对。
- **身份复用**：保留官方 `CFBundleIdentifier`（`com.google.antigravity`）、`CFBundleName`（`Antigravity`）与主可执行文件名 `Antigravity`，因此 Electron 解析出的应用名、用户数据目录与钥匙串服务保持一致，共享历史会话与设置；只把 `CFBundleDisplayName` 改为 `哈基米`，应用二进制完全独立。
- **登录态共享的边界**：Chrome/Electron 的 Cookie 加密密钥存放在 macOS 钥匙串（`Antigravity Safe Storage`）。由于哈基米使用本地证书或 ad-hoc 签名，首次读取时系统可能弹一次“允许访问钥匙串”，允许后即可复用官方登录态；这不是静默共享。
- **独立签名**：产物用本机证书重新签名（或显式 `--adhoc`），不依赖官方签名校验。

---

## 2. 核心功能

| 功能 | 说明 |
| --- | --- |
| 官方源构建 | 读取 `latest-arm64-mac.yml`，校验 Google `SHA-512` 与文件大小 |
| 离线构建 | 支持官方 zip；macOS 上可直接只读使用本地 `Antigravity.app` |
| 地区解锁 | 自适应 Mach-O / Go `.gopclntab`，修补 `language_server` 的 free-tier 分支 |
| Context Meter | 顶栏上下文胶囊、模型额度、Token 热力图、设置面板等上游增强 UI |
| 简体中文 | 仅作用于本地 Electron DOM 的运行时汉化，可切回英文 |
| Markdown 修复 | `remark-gfm` 单波浪线修复，避免 `~` 被误渲染为删除线 |
| 禁用上游更新器 | 用本地 idle 桩替换 `dist/updater.js`，避免 Squirrel.Mac 验签冲突 |
| 共享数据 | 与官方客户端共享登录态、会话历史、设置；不复制用户数据 |
| 安全安装 | 原子替换、旧版本备份、运行中进程检测、官方包只读快照校验 |

### 明确不做

- 不修改任何提示词（System Prompt、子代理提示词、工具定义、标题提示词）。
- 不挂接 `fetch` / `WebSocket` / `XMLHttpRequest` 外发请求拦截器。
- 不统计金额、汇率、订阅费用；只保留纯 Token 用量。
- 不自动杀掉正在运行的 `哈基米.app`；安装脚本发现进程会直接拒绝。
- 不把 `哈基米` 的更新器指向 GitHub 上游；本项目自身不自动更新。

---

## 3. 环境要求

### Windows 构建机

- Windows 10/11 x64
- **Node.js >= 22.4.0**（`npm test` / `build-mac.cmd` 都会检查）
- `curl.exe`（Windows 10 1803+ 自带）
- 约 1.5 GB 空闲磁盘（官方 zip 209 MB + 解包/重打包临时空间）

未安装 Node 时：

```powershell
winget install OpenJS.NodeJS.LTS
# 或从 https://nodejs.org/en/download 安装 Node 22 LTS
```

也可以设置 `WIN_HAKIMI_NODE` 指向 `node.exe`，或把 `node.exe` 放到 `runtime\node.exe`。

### macOS 安装机

- macOS 13+，Apple Silicon（M1/M2/M3/M4）
- Xcode Command Line Tools：`xcode-select --install`
- 不需要 Node.js；`finalize.command` 只用系统自带的 `ditto` / `codesign` / `shasum` / `PlistBuddy`

---

## 4. 快速开始

### 4.1 从官方更新源构建

```bat
cd D:\win-hakimi
build-mac.cmd
```

> `build-mac.cmd` 会自己寻找 `node.exe`（`WIN_HAKIMI_NODE`、`runtime\node.exe`、PATH、常见安装目录），不需要修改 PowerShell 执行策略。
>
> 如果你更习惯 PowerShell，且系统允许本地脚本：
>
> ```powershell
> powershell -NoProfile -ExecutionPolicy Bypass -File .\build-mac.ps1
> ```

首次会下载约 209 MB 官方包到 `cache\`，然后：

1. 校验 `SHA-512` 与大小；
2. 解出 `app.asar`、`language_server`、`Info.plist`；
3. 对 `language_server` 做地区解锁；
4. 注入 Context Meter / 中文 / Markdown 修复 / 禁用更新器；
5. 更新 `Info.plist` 的 `ElectronAsarIntegrity` 与显示名；
6. **只替换 zip 中这 3 个条目**，其余字节原样复制；
7. 输出：

```text
dist/
  哈基米-2.39.0-arm64.zip
  build-info.json
  build-info.json.sha256
  finalize.command
```

### 4.2 复制到 macOS 安装

把整个 `dist` 目录复制到 Mac，然后：

```bash
cd /path/to/dist
bash ./finalize.command
```

脚本会：

- 校验 zip 的 SHA-256；
- 拒绝在 `哈基米.app` 或 `language_server` 运行时安装；
- 解包到 `/Applications/.hakimi-stage.XXXX`（与目标同卷，保证原子替换）；
- 从官方二进制读取原始 entitlements 与签名 identifier；
- 仅对 `language_server` 使用 `--options runtime`；
- 外层 App 签名**绝不**使用 `--deep` 或 `--options runtime`；
- 签名前刷新主可执行文件 inode，规避 Apple Silicon 签名缓存；
- 备份旧版本到 `~/Library/Application Support/哈基米/backups/`；
- 安装后校验 `/Applications/Antigravity.app` / `.orig` 的路径/inode/大小与关键文件 SHA-256 均未变化；
- 默认打开新应用。

常用参数：

```bash
bash ./finalize.command --zip ./哈基米-2.39.0-arm64.zip
bash ./finalize.command --identity "Apple Development: you@example.com (TEAMID)"
bash ./finalize.command --adhoc
bash ./finalize.command --no-open
```

### 4.3 离线：使用已下载的官方 zip

```powershell
build-mac.cmd --from D:\downloads\Antigravity-2.39.0-arm64.zip
```

不会访问网络；仍会校验并重写三个条目。

### 4.4 离线：使用本地只读 `/Applications/Antigravity.app`

**在 macOS 上**（需要 Node 22+）直接：

```bash
node src/builder.js --from-app /Applications/Antigravity.app --out ./dist
```

构建器会用 `ditto` 把官方 App 打包到临时 zip，读取 `app.asar` / `language_server` / `Info.plist`，原包保持只读。

**在 Windows 上**无法无损复制 `.app` 的符号链接/可执行位，推荐先在 Mac 上生成官方 zip（同样只读）：

```bash
ditto -c -k --sequesterRsrc --keepParent /Applications/Antigravity.app /tmp/Antigravity-local.zip
```

把 `/tmp/Antigravity-local.zip` 复制到 Windows，再：

```powershell
build-mac.cmd --from D:\downloads\Antigravity-local.zip
```

> 直接 `--from-app` 在 Windows 上只会生成三件套暂存目录，不会伪造一个可能损坏的 `.app`。

---

## 5. 构建产物与校验

`build-info.json` 记录：

- `officialVersion` / `officialBuild`
- `officialZipSha512`
- `officialAsarSha256`（官方头哈希）
- `asarHeaderSha256`（构建后头哈希）
- `outputZipSha256`
- `regionUnlock`（函数名、分支偏移、原始/补丁字节）
- `patched` 列表

手工校验：

```bash
shasum -a 256 哈基米-2.39.0-arm64.zip
cat build-info.json
```

`finalize.command` 会把 `build-info.json` 写入
`哈基米.app/Contents/Resources/hakimi-build-meta.json`，便于诊断。

### 本次 2.39.0 构建实测

```text
官方缓存:  cache/Antigravity-2.39.0-arm64.zip
输出:      dist/哈基米-2.39.0-arm64.zip
大小:      228,042,916 bytes
SHA-256:   32c47ec3e7b96d25dad445de6bd8de9f6deecc20478d18e565afc76f4ade9614
ASAR 头:   e96e7b227cb045dce8d7f23fb3150211a843de2d73bbcdd5996f749aee74603c
LS 补丁:   文件偏移 45472096，单条 32-bit 指令
```

结构校验结果：两个 zip 均为 1,018 个条目；除 `app.asar` / `language_server` / `Info.plist` 外的
1,015 个条目压缩字节完全一致，14 个符号链接条目保留；`bsdtar -tf` 正常；ASAR 头哈希与
`Info.plist` 的 `ElectronAsarIntegrity` 一致；`language_server` 只有 1 条指令字发生变化。

---

## 6. 签名策略

`finalize.command` 的默认顺序：

1. `--identity` 显式指定；
2. 复用现有 `/Applications/哈基米.app` 的签名身份；
3. `security find-identity -v -p codesigning` 中第一个可用身份；
4. 都没有 → **ad-hoc**（`--adhoc`）。

ad-hoc 适合本地自用，但 macOS TCC（屏幕录制、辅助功能等）可能在应用升级后重新询问。需要稳定权限时，建议用本机 `Apple Development` 或自签名证书：

```bash
security find-identity -v -p codesigning
bash ./finalize.command --identity "你的身份名称"
```

绝不要用 `--deep` 重签整个包；Electron 的嵌套框架必须保留 Google 原签名，外层只签自己的资源边界。

---

## 7. 安全红线

1. **官方包只读**
   - 所有写入目标都经过 `assertSafeOutput()` / `assert_not_official()` 守卫。
   - `finalize.command` 在安装前后比较官方 `.app` / `.orig` 的 inode、mtime、大小；一旦变化立即中止。
2. **不碰提示词与外发请求**
   - 只注入本地 UI/ASAR 载荷；不改任何 Prompt 字符串，不挂网络拦截器。
3. **不自动重启**
   - 发现 `哈基米.app` 或 `language_server` 正在运行就拒绝安装，避免杀掉宿主会话。
4. **原子安装**
   - 临时目录与 `/Applications` 同卷，`mv` 原子替换；失败自动回滚旧版本。
5. **签名顺序**
   - 先写 `hakimi-build-meta.json`，再签名；签名后不再新增/修改 Resources。
6. **ASAR 完整性**
   - 重打包后同步更新 `Info.plist` 的 `ElectronAsarIntegrity['Resources/app.asar'].hash`，否则 Electron 启动会崩溃。

---

## 8. 诊断与测试

```powershell
# 只读诊断：Node、curl、载荷、finalizer、官方源、磁盘
build-mac.cmd --help
node src\doctor.js
node src\doctor.js --json

# 单元测试
node --test test\*.test.js
# 或
npm test
```

测试覆盖：

- 官方清单全量/极简格式、URL 白名单；
- `Info.plist` 的 ASAR 完整性读写与显示名；
- ZIP 中央目录、符号链接模式、未修改条目原字节保留；
- ASAR 注入管线（Context Meter、中文、Markdown、禁用更新器）；
- macOS finalizer 的静态安全约束（不写官方路径、外层不加 runtime/deep）。

---

## 9. 目录结构

```text
win-hakimi/
├─ build-mac.cmd                  # Windows 入口，定位 Node 并透传参数
├─ src/
│  ├─ builder.js              # 主构建流程
│  ├─ manifest.js             # 官方清单 + SHA-512
│  ├─ downloader.js           # 多连接 range 下载
│  ├─ zip.js                  # 纯 Node ZIP 重写器
│  ├─ asar-repack.js          # 无损 ASAR 重打包（保留 link/unpacked）
│  ├─ plist.js                # Info.plist 最小编辑
│  └─ doctor.js               # 只读诊断
├─ mac/
│  └─ finalize.command        # macOS 安装/签名/原子替换
├─ vendor/hakimi/payload/dist # 上游审计过的注入载荷
├─ upstream/                  # 上游源码（参考/审计，不参与运行）
├─ test/
├─ cache/                     # 官方 zip 缓存（git 忽略）
└─ dist/                      # 构建产物（git 忽略）
```

---

## 10. 已知限制

- **Windows 不能直接生成完整 `.app`**：`.app` 依赖符号链接、可执行位、扩展属性；本工具在 Windows 上只重写官方 zip 中的三个文件，其余原样保留，因此不会损坏 bundle。
- **Windows 无法验证 macOS 签名**：`codesign --verify` 只能在 macOS 上执行；Windows 侧只做结构/哈希校验。本仓库的 2.39.0 产物已完成 Windows 侧构建与结构校验，但**尚未在真实 Mac 上执行 finalize / 启动验证**；首次在 Mac 上使用请先看终端输出并保留备份。
- **地区解锁依赖二进制形态**：上游按控制流代际适配；若官方大版本改变 `checkFreeTierEligibility` / `ValidateAndOnboardAccount` 形态，解锁可能失败。构建会默认中止，可用 `--allow-unpatched` 继续但会失去该功能。
- **更新方式**：为确保增强层不被官方 Squirrel 更新覆盖，产物禁用了内置更新器；官方发新版后重新运行 `build-mac.cmd` 生成新 zip，再执行 finalize 覆盖安装（旧版本自动备份）。
- **PowerShell 5.1 编码**：`build-info.json` 是无 BOM 的 UTF-8；`Get-Content build-info.json` 可能显示乱码，请用 `Get-Content -Encoding UTF8 build-info.json` 或直接用 Node 读取。
- **共享数据是“共享目录”而非同步**：因为复用 Bundle ID 与可执行文件名，官方与哈基米读写同一用户数据目录；不要同时运行两个客户端。
- **ad-hoc 签名**：本地自用可行；如需稳定 TCC 权限，请指定本机证书。
- **安装目录权限**：finalizer 要在 `/Applications` 下创建临时目录并移动 `.app`；受限的 Standard 账户可能失败。请改用有写权限的管理员账户运行，不要用 `sudo`（`sudo` 会改变 `$HOME`，备份与钥匙串上下文会落到 root 下）。

---

## 11. 许可证与致谢

- 本项目：MIT。
- 上游：[cli117/antigravity-hakimi](https://github.com/cli117/antigravity-hakimi)，MIT。
- Antigravity 是 Google 的产品；本项目不附带、不修改官方签名，只对用户本机合法获取的官方包做本地增强。请遵守官方服务条款。