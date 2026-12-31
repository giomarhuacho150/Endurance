param([Parameter(Mandatory)][string]$Application)
$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path $Application).Path

# Read the PE import directory. A byte/string search would flag the legitimate
# runtime probe and its localized diagnostic strings.
$llvm = Join-Path $env:ProgramFiles 'LLVM\bin\llvm-readobj.exe'
if (Test-Path $llvm) {
  $imports = & $llvm --coff-imports $exe
} else {
  $vswhere = Join-Path ([Environment]::GetFolderPath("ProgramFilesX86")) 'Microsoft Visual Studio\Installer\vswhere.exe'
  $dumpbin = & $vswhere -latest -products '*' -find 'VC\Tools\MSVC\**\bin\Hostx64\x64\dumpbin.exe' | Select-Object -First 1
  if (!$dumpbin) { throw 'No PE import inspector available' }
  $imports = & $dumpbin /nologo /imports $exe
}
if ($LASTEXITCODE -ne 0 -or !($imports -match 'kernel32\.dll')) { throw 'PE import inspection failed' }
if ($imports -match '^\s*(Name:\s*)?(wpcap|packet)\.dll\s*$') { throw 'Unexpected capture DLL import' }
Write-Host 'No wpcap.dll or Packet.dll imports.'

if (!(Test-Path "$env:SystemRoot\System32\Npcap\wpcap.dll")) {
  $probe = Start-Process $exe -ArgumentList '--debug-capture' -PassThru
  try {
    if (!$probe.WaitForExit(15000) -or $probe.ExitCode -ne 1) {
      throw 'Expected a controlled missing-driver response'
    }
  } finally {
    if (!$probe.HasExited) { $probe.Kill() }
  }
  $app = Start-Process $exe -PassThru
  try {
    for ($i = 0; $i -lt 80; $i++) {
      if ($app.WaitForExit(250)) { throw "Startup failed ($($app.ExitCode))" }
      $app.Refresh()
      if ($app.MainWindowHandle -ne 0 -and $app.MainWindowTitle -eq 'Endurance') { break }
    }
    if ($app.MainWindowTitle -ne 'Endurance' -or $app.WaitForExit(4500)) {
      throw 'Endurance did not keep its window open without Npcap'
    }
    Write-Host 'Endurance opened without Npcap.'
  } finally {
    if (!$app.HasExited) {
      $null = $app.CloseMainWindow()
      if (!$app.WaitForExit(5000)) { $app.Kill() }
    }
  }
}
exit 0
