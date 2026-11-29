param(
    [Parameter(Mandatory = $true)][string]$CodePath,
    [Parameter(Mandatory = $true)][string]$ExtensionPath,
    [string]$RunDirectory
)

$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$extension = [IO.Path]::GetFullPath($ExtensionPath)
$code = [IO.Path]::GetFullPath($CodePath)
if (-not (Test-Path -LiteralPath (Join-Path $extension 'package.json') -PathType Leaf)) { throw '扩展目录缺少 package.json' }
if (-not (Test-Path -LiteralPath $code -PathType Leaf)) { throw '找不到编辑器可执行文件' }
$version = (Get-Content -LiteralPath (Join-Path $extension 'package.json') -Raw | ConvertFrom-Json).version
$runRoot = if ($RunDirectory) { [IO.Path]::GetFullPath($RunDirectory) } else { Join-Path $repoRoot ('bin/v43-host/' + [guid]::NewGuid().ToString('N')) }

$previousNode = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = $null
    foreach ($case in @(
        @{ name = 'design-notes'; file = 'test/vscode_design_notes_host.js' },
        @{ name = 'release'; file = 'test/vscode_release_host.js' }
    )) {
        $root = Join-Path $runRoot $case.name
        $workspace = Join-Path $root 'workspace'
        $profile = Join-Path $root 'profile'
        $extensions = Join-Path $root 'extensions'
        New-Item -ItemType Directory -Path $workspace,$extensions,(Join-Path $profile 'User') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $profile 'User/settings.json') -Encoding utf8 -Value '{"update.mode":"none","extensions.autoUpdate":false,"telemetry.telemetryLevel":"off","workbench.startupEditor":"none","svtools.iverilog.lintOnOpen":false,"svtools.iverilog.lintOnSave":false}'
        $testFile = Join-Path $repoRoot $case.file
        $arguments = @('--new-window','--disable-extensions','--disable-workspace-trust','--skip-welcome','--skip-release-notes',
            ('--user-data-dir="' + $profile + '"'),('--extensions-dir="' + $extensions + '"'),
            ('--extensionDevelopmentPath="' + $extension + '"'),('--extensionTestsPath="' + $testFile + '"'),('"' + $workspace + '"'))
        $process = Start-Process -FilePath $code -ArgumentList $arguments -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $root 'stdout.log') -RedirectStandardError (Join-Path $root 'stderr.log')
        if (-not $process.WaitForExit(180000)) {
            Stop-Process -Id $process.Id -Force
            throw "宿主验收超时：$($case.name)，日志 $root"
        }
        if ($process.ExitCode -ne 0) {
            Get-Content -LiteralPath (Join-Path $root 'stdout.log') -Tail 30
            Get-Content -LiteralPath (Join-Path $root 'stderr.log') -Tail 15
            throw "宿主验收失败：$($case.name)，退出码 $($process.ExitCode)，日志 $root"
        }
        $report = Join-Path $root 'host-report.json'
        if (-not (Test-Path -LiteralPath $report -PathType Leaf)) { throw "宿主未生成报告：$root" }
        $result = Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
        if ($case.name -eq 'design-notes' -and $result.passed -ne $true) { throw "设计笔记宿主报告未通过：$report" }
        if ($case.name -eq 'release' -and $result.extensionVersion -ne $version) { throw "发布宿主加载了错误版本：$report" }
        Write-Output ("{0}: {1}" -f $case.name, $report)
    }
} finally {
    $env:ELECTRON_RUN_AS_NODE = $previousNode
}
