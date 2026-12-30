# CI Pacer standalone launcher. No administrator privileges or permanent PATH changes.
# Node hashes come from the signed SHASUMS256.txt.asc for this release.
& {
    $ErrorActionPreference = 'Stop'
    function Get-CIPacerDigest([string] $fileName) {
        $algorithm = [Security.Cryptography.SHA256]::Create()
        $source = [IO.File]::OpenRead($fileName)
        try { [BitConverter]::ToString($algorithm.ComputeHash($source)).Replace('-', '') }
        finally { $source.Dispose(); $algorithm.Dispose() }
    }
    $startPath = $env:Path
    $root = [IO.Path]::GetFullPath((Get-Location).Path).TrimEnd('\') + '\'
    $parent = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if ($parent.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Choose TEMP outside the checkout.'
    }
    $leaf = 'ci-pacer-' + [Guid]::NewGuid().ToString('N')
    $scratch = Join-Path $parent $leaf
    $null = New-Item -ItemType Directory -Path $scratch
    try {
        $file = Join-Path $scratch 'ci-pacer.mjs'
        $archive = @'
__PACER_ARCHIVE__
'@
        $buffer = [IO.MemoryStream]::new([Convert]::FromBase64String($archive))
        $reader = [IO.Compression.GZipStream]::new($buffer, [IO.Compression.CompressionMode]::Decompress)
        $writer = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try { $reader.CopyTo($writer) } finally {
            $writer.Dispose()
            $reader.Dispose()
            $buffer.Dispose()
        }
        if ((Get-CIPacerDigest $file) -ne '__PACER_DIGEST__') {
            throw 'Bundle integrity check failed.'
        }
        $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        if ($node -and $node.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { $node = $null }
        if ($node) {
            try {
                $installed = [version]((& $node --version).TrimStart('v'))
                if ($installed -lt [version]'22.14.0' -or !(Test-Path -LiteralPath (Join-Path (Split-Path $node) 'npm.cmd'))) {
                    $node = $null
                }
            } catch { $node = $null }
        }
        if (!$node) {
            $version = 'v24.24.0'
            $arch = $env:PROCESSOR_ARCHITECTURE
            if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
            switch ($arch) {
                'AMD64' { $platform = 'win-x64'; $sha = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' }
                'ARM64' { $platform = 'win-arm64'; $sha = 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f' }
                default { throw 'Use Node.js 22.14 or later and npm on this platform.' }
            }
            $name = "node-$version-$platform.zip"
            $zip = Join-Path $scratch $name
            $base = @($env:CI_PACER_CACHE_DIR, $env:RUNNER_TEMP, $env:LOCALAPPDATA, $scratch) | Where-Object { $_ } | Select-Object -First 1
            $cache = [IO.Path]::GetFullPath((Join-Path $base 'ci-pacer\node-v1'))
            if (($cache + '\').StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { $cache = Join-Path $scratch 'cache' }
            $cached = Join-Path $cache $name
            if (Test-Path -LiteralPath $cached -PathType Leaf) {
                [IO.File]::Copy($cached, $zip, $false)
            } else {
                if ($env:CI_PACER_OFFLINE -eq '1') { throw 'Node.js archive is unavailable offline.' }
                $ProgressPreference = 'SilentlyContinue'
                for ($attempt = 1; $attempt -le 3; $attempt++) {
                    try {
                        Invoke-WebRequest -Uri "https://nodejs.org/dist/$version/$name" -OutFile $zip -UseBasicParsing -TimeoutSec 150
                        break
                    } catch {
                        $failure = $_.Exception
                        $transient = $failure.Status -in @('NameResolutionFailure', 'ProxyNameResolutionFailure', 'ConnectFailure', 'ConnectionClosed', 'ReceiveFailure') -or
                            $failure.HttpRequestError -in @('NameResolutionError', 'ConnectionError') -or
                            $failure.InnerException -is [Net.Sockets.SocketException]
                        if (!$transient -or $attempt -ge 3) { throw }
                        Start-Sleep -Seconds (2 * $attempt)
                    }
                }
            }
            if ((Get-CIPacerDigest $zip) -ne $sha) {
                throw 'Node.js archive integrity check failed.'
            }
            if (!(Test-Path -LiteralPath $cached)) {
                try {
                    $null = [IO.Directory]::CreateDirectory($cache)
                    $stage = Join-Path $cache $leaf
                    [IO.File]::Copy($zip, $stage, $false)
                    try { [IO.File]::Move($stage, $cached) } finally { [IO.File]::Delete($stage) }
                } catch { Write-Verbose 'Could not save the archive for reuse.' }
            }
            $tar = Join-Path ([Environment]::SystemDirectory) 'tar.exe'
            if (Test-Path -LiteralPath $tar) {
                & $tar -xf $zip -C $scratch
                if ($LASTEXITCODE -ne 0) { throw 'Node.js extraction failed.' }
            } else {
                Add-Type -AssemblyName System.IO.Compression.FileSystem
                [IO.Compression.ZipFile]::ExtractToDirectory($zip, $scratch)
            }
            $bin = Join-Path $scratch "node-$version-$platform"
            $env:Path = $bin + ';' + $env:Path
            $node = Join-Path $bin 'node.exe'
        }
        $commands = @($args)
        if (!$commands.Count -or $commands[0] -in @('--dry-run','--dir','--pinned','--observe-only')) {
            $commands = @('setup') + $commands
        }
        & $node $file @commands
        $status = $LASTEXITCODE
    } finally {
        $env:Path = $startPath
        $item = Get-Item -LiteralPath $scratch -Force
        if ($item.FullName -eq ($parent + $leaf) -and $leaf -match '^ci-pacer-[a-f0-9]{32}$' -and
            !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Remove-Item -LiteralPath $item.FullName -Recurse -Force
        }
    }
    if ($status -ne 0) { throw "CI Pacer exited with code $status." }
} @args
