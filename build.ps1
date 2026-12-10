<#
.SYNOPSIS
  win-hakimi Windows 构建入口。

.DESCRIPTION
  定位 Node.js >= 22.4，调用 src/win-builder.js。所有参数原样透传。

.EXAMPLE
  .\build.ps1
  .\build.ps1 --from-app "$env:LOCALAPPDATA\Programs\Antigravity"
  .\build.ps1 --from-exe D:\downloads\Antigravity-x64.exe --keep-work
#>
[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$BuilderArgs
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

function Find-Node {
  if ($env:WIN_HAKIMI_NODE -and (Test-Path $env:WIN_HAKIMI_NODE)) {
    return (Resolve-Path $env:WIN_HAKIMI_NODE).Path
  }
  $local = Join-Path $root 'runtime\node.exe'
  if (Test-Path $local) { return $local }
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $candidates = @(
    'C:\Program Files\nodejs\node.exe',
    'C:\Program Files (x86)\nodejs\node.exe',
    "$env:LOCALAPPDATA\Programs\nodejs\node.exe",
    'D:\DSH\resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
  )
  foreach ($c in $candidates) {
    if (Test-Path $c) { return $c }
  }
  return $null
}

$node = Find-Node
if (-not $node) {
  Write-Host '未找到 Node.js >= 22.4。' -ForegroundColor Red
  Write-Host '请安装 Node 22 LTS: https://nodejs.org/en/download' -ForegroundColor Yellow
  Write-Host '或设置环境变量 WIN_HAKIMI_NODE 指向 node.exe，或把 node.exe 放到 runtime\\node.exe。'
  exit 1
}

$version = & $node -e "process.stdout.write(process.versions.node)"
$major = [int]($version.Split('.')[0])
$minor = [int]($version.Split('.')[1])
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 4)) {
  Write-Host "Node.js 版本过低: $version（需要 >= 22.4.0）" -ForegroundColor Red
  exit 1
}

Write-Host "win-hakimi | Node $version" -ForegroundColor Cyan
& $node (Join-Path $root 'src\win-builder.js') @BuilderArgs
exit $LASTEXITCODE