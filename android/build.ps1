# 喜鹊酒馆 安卓版构建脚本（Windows，用 Android SDK 命令行工具，不依赖 Gradle）
# 用法：在 PowerShell 里执行  .\build.ps1
$ErrorActionPreference = 'Stop'
$proj = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $proj
$jdk = if ($env:JAVA_HOME) { $env:JAVA_HOME } else { 'R:\openjdk 17.0.13' }
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { 'R:\android-sdk' }
$bt  = Join-Path $sdk 'build-tools\34.0.0'
$jar = Join-Path $sdk 'platforms\android-34\android.jar'
$env:JAVA_HOME = $jdk
$env:Path = "$jdk\bin;$bt;" + $env:Path

# 把 01-程序\public 下的网页同步进 assets\www（示例卡用英文名，aapt2 不认中文文件名）
$pub = Join-Path (Split-Path -Parent $proj) '01-程序\public'
if (-not (Test-Path $pub)) { throw "找不到前端目录：$pub" }
New-Item -ItemType Directory -Path 'assets\www' -Force | Out-Null
Copy-Item (Join-Path $pub 'index.html') 'assets\www' -Force
Copy-Item (Join-Path $pub 'app.js') 'assets\www' -Force
Copy-Item (Join-Path $pub 'style.css') 'assets\www' -Force
if (Test-Path 'assets\www\lib') { Remove-Item 'assets\www\lib' -Recurse -Force }
Copy-Item (Join-Path $pub 'lib') 'assets\www' -Recurse -Force
if (Test-Path 'assets\www\samples') { Remove-Item 'assets\www\samples' -Recurse -Force }
New-Item -ItemType Directory -Path 'assets\www\samples' -Force | Out-Null
Copy-Item (Join-Path $pub 'samples\灰港守夜人.png') 'assets\www\samples\sample-card.png' -Force
Copy-Item (Join-Path $pub 'samples\灰港世界书.json') 'assets\www\samples\sample-worldbook.json' -Force
$js = [IO.File]::ReadAllText((Join-Path $pub 'app.js'))
$js = $js.Replace("fetch('./samples/' + encodeURIComponent('灰港守夜人.png'))", "fetch('./samples/sample-card.png')")
[IO.File]::WriteAllText((Join-Path $proj 'assets\www\app.js'), $js, (New-Object System.Text.UTF8Encoding($false)))

New-Item -ItemType Directory -Path 'build\gen','build\classes','build\dex' -Force | Out-Null
if (Test-Path 'build\res.zip') { Remove-Item 'build\res.zip' -Force }
if (Test-Path 'build\base.apk') { Remove-Item 'build\base.apk' -Force }

& "$bt\aapt2.exe" compile --dir res -o build\res.zip
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile 失败' }
& "$bt\aapt2.exe" link -o build\base.apk -I $jar --manifest AndroidManifest.xml --java build\gen build\res.zip
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link 失败' }

$files = @(Get-ChildItem 'src' -Recurse -Filter '*.java' | ForEach-Object { $_.FullName })
$files += (Resolve-Path 'build\gen\com\ravenssk\xique\R.java').Path
& javac -encoding UTF-8 -source 8 -target 8 -bootclasspath $jar -classpath $jar -d build\classes @files
if ($LASTEXITCODE -ne 0) { throw 'javac 失败' }

$classes = Get-ChildItem 'build\classes' -Recurse -Filter '*.class' | ForEach-Object { $_.FullName }
& "$bt\d8.bat" --lib $jar --min-api 26 --output build\dex @classes
if ($LASTEXITCODE -ne 0) { throw 'd8 失败' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$apk = (Resolve-Path 'build\base.apk').Path
$zip = [System.IO.Compression.ZipFile]::Open($apk, 'Update')
if ($zip.GetEntry('classes.dex')) { $zip.GetEntry('classes.dex').Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Resolve-Path 'build\dex\classes.dex').Path, 'classes.dex') | Out-Null
# 把 assets 用正斜杠的路径加进 APK（aapt2 在 Windows 上 -A 会把路径写成反斜杠，安卓读不到）
$assetsRoot = (Resolve-Path 'assets').Path
Get-ChildItem 'assets' -Recurse -File | ForEach-Object {
  $rel = $_.FullName.Substring($assetsRoot.Length + 1).Replace('\', '/')
  $entryName = 'assets/' + $rel
  if ($zip.GetEntry($entryName)) { $zip.GetEntry($entryName).Delete() }
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName) | Out-Null
}
$zip.Dispose()

$ver = (Select-String -Path 'AndroidManifest.xml' -Pattern 'versionName="([^"]+)"').Matches[0].Groups[1].Value
& "$bt\zipalign.exe" -f 4 build\base.apk build\aligned.apk
if ($LASTEXITCODE -ne 0) { throw 'zipalign 失败' }

$ks = 'keystore\xique.jks'
if (-not (Test-Path $ks)) {
  New-Item -ItemType Directory -Path 'keystore' -Force | Out-Null
  & keytool -genkeypair -keystore $ks -storepass 'xique-tavern-2026' -keypass 'xique-tavern-2026' -alias xique -keyalg RSA -keysize 2048 -validity 10950 -dname 'CN=Ravens-SK, OU=xique, O=xique, C=CN'
  if ($LASTEXITCODE -ne 0) { throw 'keytool 失败' }
}
$out = "build\xique-tavern-android-$ver.apk"
& "$bt\apksigner.bat" sign --ks $ks --ks-pass 'pass:xique-tavern-2026' --key-pass 'pass:xique-tavern-2026' --out $out build\aligned.apk
if ($LASTEXITCODE -ne 0) { throw 'apksigner 失败' }
& "$bt\apksigner.bat" verify --print-certs $out | Select-Object -First 3
$kb = [math]::Round((Get-Item $out).Length / 1KB, 1)
"APK: $out ($kb KB)"
