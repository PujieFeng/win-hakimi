#!/bin/bash
# 哈基米 macOS finalizer
#
# 在 macOS Apple Silicon 上运行。输入是 Windows 端生成的
#   哈基米-<version>-arm64.zip
#   build-info.json
# 输出是 /Applications/哈基米.app。
#
# 本脚本只读取官方 /Applications/Antigravity.app（如果存在），
# 绝不写入、替换、重签名或删除它及其 .orig。

set -euo pipefail
export LC_ALL=en_US.UTF-8
export LANG=en_US.UTF-8

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP="/Applications/哈基米.app"
OFFICIAL_APP="/Applications/Antigravity.app"
OFFICIAL_ORIG="/Applications/Antigravity.app.orig"
ZIP=""
IDENTITY=""
ADHOC=0
KEEP_STAGE=0
NO_OPEN=0
ALLOW_UNSIGNED=0
STAGE=""
BACKUP=""
INSTALLED=0

usage() {
  cat <<'EOF'
用法: bash ./finalize.command [选项]

  --zip <path>        指定构建 zip（默认在脚本目录查找 哈基米-*-arm64.zip）
  --identity <name>   指定 codesign 身份（默认复用现有哈基米签名，否则 ad-hoc）
  --adhoc             强制 ad-hoc 签名
  --allow-unsigned    仅用于开发机：签名失败也继续（不推荐）
  --keep-stage        保留 /Applications 下的临时目录
  --no-open           安装后不自动打开
  -h, --help          显示帮助

安全约束:
  * 永远不会写入 /Applications/Antigravity.app 或 .orig。
  * 安装前要求 哈基米.app 与 language_server 均已退出。
  * 仅替换 /Applications/哈基米.app，官方客户端保持只读。
EOF
}

die() {
  echo "错误: $*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --zip) ZIP="${2:-}"; shift 2 ;;
    --identity) IDENTITY="${2:-}"; shift 2 ;;
    --adhoc) ADHOC=1; shift ;;
    --allow-unsigned) ALLOW_UNSIGNED=1; shift ;;
    --keep-stage) KEEP_STAGE=1; shift ;;
    --no-open) NO_OPEN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数: $1" ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  die "本脚本只能在 macOS 上运行"
fi
if [[ "$(uname -m)" != "arm64" ]]; then
  die "需要 Apple Silicon (arm64)，当前: $(uname -m)"
fi
command -v ditto >/dev/null 2>&1 || die "缺少 ditto"
command -v codesign >/dev/null 2>&1 || die "缺少 codesign（请安装 Xcode Command Line Tools）"
command -v shasum >/dev/null 2>&1 || die "缺少 shasum"

if [[ -z "$ZIP" ]]; then
  shopt -s nullglob
  candidates=("$SCRIPT_DIR"/哈基米-*-arm64.zip)
  shopt -u nullglob
  [[ ${#candidates[@]} -eq 1 ]] || die "在 $SCRIPT_DIR 找到 ${#candidates[@]} 个构建 zip，请用 --zip 指定"
  ZIP="${candidates[0]}"
fi
[[ -f "$ZIP" ]] || die "找不到 zip: $ZIP"
INFO="$SCRIPT_DIR/build-info.json"
[[ -f "$INFO" ]] || die "找不到 build-info.json（应与 zip 放在同一目录）"

assert_not_official() {
  local p="$1"
  case "$p" in
    "$OFFICIAL_APP"|"$OFFICIAL_APP"/*|"$OFFICIAL_ORIG"|"$OFFICIAL_ORIG"/*)
      die "拒绝写入官方路径: $p" ;;
  esac
  [[ "$(basename "$p")" != "Antigravity.app" ]] || die "拒绝写入名为 Antigravity.app 的包: $p"
}

json_value() {
  # 极简 JSON 字符串取值，避免依赖 python/node。
  local key="$1"
  /usr/bin/plutil -extract "$key" raw -o - "$INFO" 2>/dev/null && return 0
  sed -n "s/.*\"$key\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$INFO" | head -n 1
}

EXPECTED_SHA="$(json_value outputZipSha256 || true)"
if [[ -n "$EXPECTED_SHA" ]]; then
  ACTUAL_SHA="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
  [[ "$ACTUAL_SHA" == "$EXPECTED_SHA" ]] || die "zip SHA-256 校验失败（文件损坏或被替换）"
  echo "  SHA-256: OK"
else
  echo "  [警告] build-info.json 没有 outputZipSha256，跳过 zip 哈希校验"
fi

echo "  校验 zip 结构…"
ZIPTEST="$(mktemp -d /tmp/hakimi-ziptest.XXXXXX)"
ditto -x -k "$ZIP" "$ZIPTEST" >/dev/null 2>&1 || { rm -rf "$ZIPTEST"; die "zip 解压校验失败"; }
rm -rf "$ZIPTEST"

assert_not_official "$APP"
if [[ -e "$APP" ]]; then
  if pgrep -f "$APP/Contents/MacOS/Antigravity" >/dev/null 2>&1; then
    die "哈基米.app 正在运行，请先完全退出后再执行"
  fi
  if pgrep -f "$APP/Contents/Resources/bin/language_server" >/dev/null 2>&1; then
    die "哈基米.app 的 language_server 仍在运行，请先完全退出"
  fi
fi

snapshot_official() {
  # stat 只能发现路径/大小变化；关键文件再做 SHA-256，确保官方包内容只读不变。
  local root f
  for root in "$OFFICIAL_APP" "$OFFICIAL_ORIG"; do
    [[ -e "$root" ]] || continue
    stat -f '%N|%i|%m|%z' "$root"
    for f in \
      "$root/Contents/Info.plist" \
      "$root/Contents/MacOS/Antigravity" \
      "$root/Contents/Resources/app.asar" \
      "$root/Contents/Resources/bin/language_server"; do
      [[ -f "$f" ]] || continue
      printf '%s|' "$f"
      shasum -a 256 "$f" | awk '{print $1}'
    done
  done
}
OFFICIAL_BEFORE="$(snapshot_official || true)"

echo "  解包到 /Applications 临时目录（同卷原子替换）…"
STAGE="$(mktemp -d "/Applications/.hakimi-stage.XXXXXX")"
cleanup() {
  local code=$?
  if [[ $code -ne 0 && $INSTALLED -eq 0 && -n "$BACKUP" && -e "$BACKUP" && ! -e "$APP" ]]; then
    mv "$BACKUP" "$APP" 2>/dev/null || true
  fi
  if [[ $KEEP_STAGE -eq 0 && -n "$STAGE" && -d "$STAGE" ]]; then
    rm -rf "$STAGE" 2>/dev/null || true
  fi
  exit $code
}
trap cleanup EXIT

ditto -x -k "$ZIP" "$STAGE"
BUNDLE="$STAGE/Antigravity.app"
[[ -d "$BUNDLE" ]] || die "zip 内没有 Antigravity.app"
LS="$BUNDLE/Contents/Resources/bin/language_server"
[[ -f "$LS" ]] || die "zip 内缺少 language_server"
[[ -f "$BUNDLE/Contents/Info.plist" ]] || die "zip 内缺少 Info.plist"

# 显示名（Windows 端已写入；这里兜底，不触碰 Bundle ID / 可执行文件名）。
DISPLAY_NAME="$(json_value displayName || true)"
if [[ -n "$DISPLAY_NAME" && "$DISPLAY_NAME" != "null" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $DISPLAY_NAME" "$BUNDLE/Contents/Info.plist" 2>/dev/null \
    || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $DISPLAY_NAME" "$BUNDLE/Contents/Info.plist" 2>/dev/null || true
fi

# 移除浏览器下载隔离属性；不触碰官方包。
xattr -dr com.apple.quarantine "$BUNDLE" 2>/dev/null || true

ENT_DIR="$STAGE/entitlements"
mkdir -p "$ENT_DIR"
LS_ENT="$ENT_DIR/language_server.xml"
APP_ENT="$ENT_DIR/app.xml"

# 优先从官方原版 LS 读取 entitlements/identifier：构建 zip 里的 LS 已被改过指令，
# 其签名失效，直接读可能取不到完整授权。官方路径只读，绝不写入。
LS_ENT_SRC="$LS"
if [[ -f "$OFFICIAL_APP/Contents/Resources/bin/language_server" ]]; then
  LS_ENT_SRC="$OFFICIAL_APP/Contents/Resources/bin/language_server"
fi
APP_ENT_SRC="$BUNDLE"
if [[ -d "$OFFICIAL_APP" ]]; then
  APP_ENT_SRC="$OFFICIAL_APP"
fi
codesign -d --entitlements - --xml "$LS_ENT_SRC" >"$LS_ENT" 2>/dev/null || true
codesign -d --entitlements - --xml "$APP_ENT_SRC" >"$APP_ENT" 2>/dev/null || true
if ! grep -q '<plist' "$LS_ENT" 2>/dev/null; then
  cat >"$LS_ENT" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>
PLIST
fi
if ! grep -q '<plist' "$APP_ENT" 2>/dev/null; then
  cat >"$APP_ENT" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict/></plist>
PLIST
fi

LS_SIGN_ID="$(codesign -dv "$LS_ENT_SRC" 2>&1 | sed -n 's/^Identifier=//p' | head -n 1 | sed -E 's/-[0-9a-fA-F]{40}$//' || true)"
[[ -n "$LS_SIGN_ID" ]] || LS_SIGN_ID="language_server"

if [[ -z "$IDENTITY" && $ADHOC -eq 0 && -e "$APP" ]]; then
  IDENTITY="$(codesign -dv "$APP" 2>&1 | sed -n 's/^Authority=//p' | head -n 1 || true)"
fi
if [[ -z "$IDENTITY" && $ADHOC -eq 0 ]]; then
  IDENTITY="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(.*\)"/\1/p' | grep -v '^Apple Development:' | head -n 1 || true)"
fi
if [[ -z "$IDENTITY" ]]; then
  ADHOC=1
fi
if [[ $ADHOC -eq 1 ]]; then
  IDENTITY="-"
  echo "  [提示] 使用 ad-hoc 签名；如需稳定 TCC 权限，请用 --identity 指定本机证书。"
fi

# 修改过的主可执行文件/二进制先刷新 inode，避免 Apple Silicon 签名缓存。
refresh_inode() {
  local f="$1"
  [[ -f "$f" ]] || return 0
  cp -p "$f" "$f.inode.$$"
  mv -f "$f.inode.$$" "$f"
}
refresh_inode "$BUNDLE/Contents/MacOS/Antigravity"
refresh_inode "$LS"

sign_ls() {
  local args=(--force --sign "$IDENTITY" --timestamp=none --options runtime --entitlements "$LS_ENT")
  [[ -n "$LS_SIGN_ID" ]] && args+=(--identifier "$LS_SIGN_ID")
  [[ "$IDENTITY" == "-" ]] && args=(--force --sign - --options runtime --entitlements "$LS_ENT")
  [[ -n "$LS_SIGN_ID" && "$IDENTITY" == "-" ]] && args+=(--identifier "$LS_SIGN_ID")
  codesign "${args[@]}" "$LS"
}
sign_app() {
  if [[ "$IDENTITY" == "-" ]]; then
    codesign --force --sign - --entitlements "$APP_ENT" "$BUNDLE"
  else
    codesign --force --sign "$IDENTITY" --timestamp=none --entitlements "$APP_ENT" "$BUNDLE"
  fi
}

# 构建回执必须在签名前写入；签名会封存 Resources，事后新增文件会使签名失效。
if [[ -f "$INFO" ]]; then
  cp "$INFO" "$BUNDLE/Contents/Resources/hakimi-build-meta.json"
fi

echo "  签名 language_server 与外层 App（外层不递归签名、不启用 hardened runtime）…"
if ! sign_ls || ! sign_app; then
  if [[ $ALLOW_UNSIGNED -eq 1 ]]; then
    echo "  [警告] 签名失败，按 --allow-unsigned 继续"
  else
    die "codesign 失败（可用 --adhoc 重试；若仍失败请检查证书）"
  fi
fi

if [[ $ALLOW_UNSIGNED -eq 0 ]]; then
  codesign --verify --strict "$LS" || die "language_server 签名校验失败"
  codesign --verify --strict "$BUNDLE" || die "外层 App 签名校验失败"
  echo "  codesign --verify --strict: OK"
fi

# 官方包只读校验：安装前后快照必须完全一致。
OFFICIAL_AFTER="$(snapshot_official || true)"
if [[ "$OFFICIAL_BEFORE" != "$OFFICIAL_AFTER" ]]; then
  die "检测到官方 Antigravity.app/.orig 发生变化，已中止安装（本工具不应触碰它们）"
fi

echo "  安装到 $APP …"
mkdir -p "$HOME/Library/Application Support/哈基米/backups"
if [[ -e "$APP" ]]; then
  BACKUP="$HOME/Library/Application Support/哈基米/backups/哈基米-$(date +%Y%m%d-%H%M%S).app"
  mv "$APP" "$BACKUP"
  echo "  旧版本已备份: $BACKUP"
fi
if ! mv "$BUNDLE" "$APP"; then
  [[ -n "$BACKUP" && -e "$BACKUP" ]] && mv "$BACKUP" "$APP"
  die "安装失败，已尝试回滚"
fi
INSTALLED=1
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
# 清理 make 的可执行位（zip 已保留，这里只兜底）
chmod 755 "$APP/Contents/MacOS/Antigravity" 2>/dev/null || true
chmod 755 "$APP/Contents/Resources/bin/language_server" 2>/dev/null || true

echo "  完成: $APP"
if [[ $NO_OPEN -eq 0 ]]; then
  open -n "$APP"
fi