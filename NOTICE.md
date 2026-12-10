# NOTICE / 归属说明

`win-hakimi` 是一个独立的 Windows x64 构建、打包与安装工具，不是 Google 官方产品，也不代表上游项目官方发布。

## 上游项目

### cli117/antigravity-hakimi

- 仓库：https://github.com/cli117/antigravity-hakimi
- 作用：macOS ARM64 版「哈基米.app」；本项目直接复用其 ASAR 注入载荷、地区解锁思路与界面增强，`vendor/hakimi/payload/` 保留其载荷文件。
- 许可：上游 `package.json` 声明 MIT。

### elviscjn-cjn/antigravity-context-viewer

- 仓库：https://github.com/elviscjn-cjn/antigravity-context-viewer
- 作用：Context Meter、额度面板与中文运行时基础（v0.8.3）；它是 cli117/antigravity-hakimi 当前 README 中明确致谢的更早上游。
- 许可：MIT。

### Google Antigravity

- 官网：https://antigravity.google/
- Antigravity 本身归 Google 所有。本项目不包含、也不重新分发 Antigravity 的闭源安装包；构建时必须由使用者从官方渠道获取本机副本。

## 本项目

除非另有说明，本项目源代码以 MIT 许可发布，版权归 `win-hakimi` 贡献者所有。完整文本见 [LICENSE](LICENSE)。

如果你重新分发本项目的产物，请保留本 NOTICE、LICENSE 以及上游项目的归属说明。