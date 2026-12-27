# Tests for install.ps1 (task windows-support, design.md D1/D2/D11).
#
# Plain PowerShell, no Pester (design.md D11: a new dependency for one
# file). Runs only on the windows-latest CI job (.github/workflows/ci.yml) --
# every other job lacks a Windows PowerShell/Git for Windows to exercise.
# Each scenario is one function named Test-*, run through Invoke-JigTest,
# which prints `ok <name>` / `FAIL <name>` / `skip <name> (<reason>)` and
# tallies a final `N passed, M failed, K skipped` line, the same wording
# tests/run.sh's bash runner uses. Exits non-zero iff anything failed.
#
# No network: the "remote" install.sh installs jig from is a local bare
# repository built from *this* checkout, tagged v<scripts/VERSION>
# -- the same no-network fixture pattern
# tests/install.t.sh's inst_build_remote uses for install.sh itself, handed
# to install.ps1 via -Repository/-InstallSh so the jig-install step never
# reaches GitHub. Git for Windows' own install codepath (winget / a
# downloaded installer) is deliberately not exercised: the runner already
# has git, so every scenario below takes the "Git found" branch except
# Test-MissingGitFails, which forces the "not found" branch without ever
# attempting to install anything.
#
# HOME/USERPROFILE point at one throwaway temp directory for the whole run:
# install.ps1 (through install.sh) defaults to $HOME/.local/share/jig and
# $HOME/.local/bin, and Git Bash's own $HOME follows USERPROFILE/HOME, so
# both env vars have to move together or the PowerShell and bash sides of
# one run would land in different "home" directories. The *real* per-user
# PATH registry value is genuinely mutated by install.ps1 (SetEnvironmentVariable
# 'User' is real, even for a HOME that points at a temp directory), so it is
# saved up front and restored in a `finally` around the whole run,
# independent of whether any individual test failed.

$ErrorActionPreference = 'Stop'

$script:TestsRun = 0
$script:TestsFailed = 0
$script:TestsSkipped = 0

$script:RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$script:InstallPs1 = Join-Path $script:RepoRoot 'install.ps1'
$script:PowerShellExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'

# --- load install.ps1's functions without running the installer -------------
#
# Dot-sourced at this file's own top level, not inside a function: PowerShell
# imports a dot-sourced file's functions into the caller's scope, and a
# helper function's scope would vanish the moment it returned, taking every
# imported function with it.
#
# install.ps1 guards its own trailing `Install-Jig @JigForwardedArgs` call
# behind $env:JIG_INSTALL_NO_MAIN -- mirroring install.sh's own guard of the
# same name -- specifically so a caller can dot-source it and exercise its
# functions (including calling Install-Jig directly, with pieces of it
# overridden, per Test-MissingGitFails below) without that dot-source itself
# running the installer. The guard is set only for the duration of this one
# dot-source and restored immediately afterwards: Invoke-JigInstaller spawns
# separate `powershell.exe -File install.ps1 ...` child processes for every
# other scenario below, those processes inherit this process's environment,
# and leaving the guard set here would make every one of them silently do
# nothing instead of actually installing anything.
$script:PrevNoMain = $env:JIG_INSTALL_NO_MAIN
$env:JIG_INSTALL_NO_MAIN = '1'
try {
    . $script:InstallPs1
}
finally {
    if ($null -eq $script:PrevNoMain) {
        Remove-Item Env:\JIG_INSTALL_NO_MAIN -ErrorAction SilentlyContinue
    }
    else {
        $env:JIG_INSTALL_NO_MAIN = $script:PrevNoMain
    }
}

# --- test harness -------------------------------------------------------------

function Skip-JigTest {
    param([string]$Reason)
    throw "SKIP:$Reason"
}

function Invoke-JigTest {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][scriptblock]$Body
    )
    $script:TestsRun++
    try {
        & $Body
        Write-Host "ok $Name"
    }
    catch {
        $msg = $_.Exception.Message
        if ($msg.StartsWith('SKIP:')) {
            $script:TestsSkipped++
            Write-Host "skip $Name ($($msg.Substring(5)))"
        }
        else {
            $script:TestsFailed++
            Write-Host "FAIL $Name"
            Write-Host "  $msg"
        }
    }
}

function Assert-JigEqual {
    param($Expected, $Actual, [string]$Message)
    if ($Expected -ne $Actual) {
        throw "$Message (expected [$Expected], got [$Actual])"
    }
}

function Assert-JigTrue {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw $Message
    }
}

function Assert-JigContains {
    param([string]$Haystack, [string]$Needle, [string]$Message)
    if ($Haystack -notlike "*$Needle*") {
        throw "$Message (did not find '$Needle')"
    }
}

function New-JigTempDir {
    param([string]$Prefix = 'jig-t')
    $dir = Join-Path $script:TestTmp "$Prefix-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    return $dir
}

# --- fixtures ------------------------------------------------------------------

# Get-JigVersion -- the version scripts/VERSION declares: its first line that
# is not blank, trimmed, as the bundle and CI read it. Not version.sh: its
# comments quote a JIG_VERSION="X.Y.Z" line, which an unanchored match takes
# for the version.
function Get-JigVersion {
    $path = Join-Path $script:RepoRoot 'scripts\VERSION'
    $line = Get-Content -LiteralPath $path | Where-Object { $_.Trim() -ne '' } | Select-Object -First 1
    if ($null -eq $line -or $line.Trim() -notmatch '^[0-9]+\.[0-9]+\.[0-9]+') {
        throw 'could not read the version from scripts/VERSION'
    }
    return $line.Trim()
}

# New-JigFixtureSourceTree <dir> <version> -- a framework source tree built
# from this checkout's real framework directories, with scripts/VERSION and
# scripts/lib/version.sh rewritten to <version>. Unlike inst_fixture_source_tree in
# tests/install.t.sh, whose install.sh never runs `jig init`, nothing here
# can be a placeholder.
function New-JigFixtureSourceTree {
    param([Parameter(Mandatory)][string]$Dir, [Parameter(Mandatory)][string]$Version, [switch]$WithBundle)
    New-Item -ItemType Directory -Path $Dir -Force | Out-Null
    # The installer runs a real `jig init` from this checkout, which reads
    # templates/, profiles/, adapters/ and skills/ -- placeholders would fail
    # there, not in the installer. .gitattributes comes along so the clone
    # gets LF scripts under core.autocrlf=true, as a clone of jig itself does.
    foreach ($name in 'scripts', 'skills', 'templates', 'profiles', 'adapters', 'hooks', 'schemas') {
        Copy-Item -Path (Join-Path $script:RepoRoot $name) -Destination (Join-Path $Dir $name) -Recurse -Force
    }
    Copy-Item -Path (Join-Path $script:RepoRoot '.gitattributes') -Destination (Join-Path $Dir '.gitattributes') -Force
    # LF, no BOM: written with File.WriteAllText + a plain ASCII encoding
    # rather than Set-Content, which defaults to CRLF and a UTF-8 BOM on
    # Windows PowerShell 5.1 -- either would still parse under
    # jig_declared_version's sed pattern, but there is no reason to depend
    # on that when a plain byte-exact write is just as easy.
    $content = "JIG_VERSION=""$Version""`nexport JIG_VERSION`n"
    [System.IO.File]::WriteAllText((Join-Path $Dir 'scripts\lib\version.sh'), $content, [System.Text.Encoding]::ASCII)
    [System.IO.File]::WriteAllText((Join-Path $Dir 'scripts\VERSION'), "$Version`n", [System.Text.Encoding]::ASCII)
    # A release's bundle, for a fixture whose installed jig runs for real (jig init, jig doctor).
    if ($WithBundle) { Copy-Item -LiteralPath (Get-JigBundle) -Destination (Join-Path $Dir 'scripts\jig.mjs') }
}

# Get-JigBundle -- the port's bundle, jig.mjs, built once per run from this
# checkout into a folder of the run's own; $null when it was not asked for. A
# release carries it as scripts/jig.mjs (adr-20261209-a-release-carries-the-
# bundle-on-a-commit-of-its-own), and without it the installed jig cannot start
# at all now that the bash Jig is gone (adr-20261211-the-bash-jig-is-deleted).
# Built with the runner's real Node and npm, before the fake node.cmd goes
# first on PATH: next/ts's dependencies are installed when missing.
function Get-JigBundle {
    if ($script:JigBundle) { return $script:JigBundle }
    $ts = Join-Path $script:RepoRoot 'next\ts'
    if (-not (Test-Path -LiteralPath (Join-Path $ts 'node_modules\esbuild\package.json'))) {
        Push-Location -LiteralPath $ts
        try {
            & npm ci --ignore-scripts --no-audit --no-fund | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "npm ci failed in $ts" }
        }
        finally {
            Pop-Location
        }
    }
    $out = New-JigTempDir -Prefix 'bundle'
    $builder = Join-Path $out 'build.mjs'
    $tool = ([System.Uri](Join-Path $ts 'tools\bundle.ts')).AbsoluteUri
    [System.IO.File]::WriteAllText($builder, "import { bundle } from '$tool';`nawait bundle(process.argv[2]);`n", [System.Text.Encoding]::ASCII)
    & node.exe $builder $out
    if ($LASTEXITCODE -ne 0) { throw "the port's bundle was not built in $out" }
    $file = Join-Path $out 'jig.mjs'
    if (-not (Test-Path -LiteralPath $file)) { throw "the port's bundle was not written: $file" }
    $script:JigBundle = $file
    return $file
}

# New-JigTestRemote <bare-dir> <tag> -- a bare repository reachable only on
# the local filesystem (no network, ever), one commit tagged <tag> with
# scripts/lib/version.sh matching it, on branch main -- the same shape
# tests/install.t.sh's inst_build_remote builds for install.sh.
function New-JigTestRemote {
    param([Parameter(Mandatory)][string]$BareDir, [Parameter(Mandatory)][string]$Tag, [switch]$WithBundle)
    & git init -q --bare $BareDir
    if ($LASTEXITCODE -ne 0) { throw "git init --bare failed for $BareDir" }
    & git -C $BareDir symbolic-ref HEAD refs/heads/main

    $work = New-JigTempDir -Prefix 'remote-src'
    $version = $Tag.TrimStart('v')
    New-JigFixtureSourceTree -Dir $work -Version $version -WithBundle:$WithBundle
    Push-Location -LiteralPath $work
    try {
        # HOME is a fresh temp directory here, so there is no git identity:
        # the commit and the annotated tag both carry one explicitly, and every
        # step is checked, because a missing tag would otherwise surface much
        # later as "no release" rather than here.
        $identity = @('-c', 'user.name=jig', '-c', 'user.email=jig@example.com')
        $steps = @(
            @('init', '-q', '.'),
            @('symbolic-ref', 'HEAD', 'refs/heads/main'),
            @('remote', 'add', 'origin', $BareDir),
            @('add', '-A'),
            ($identity + @('commit', '-q', '-m', $Tag)),
            ($identity + @('tag', '-a', '-m', $Tag, $Tag)),
            @('push', '-q', 'origin', 'main', '--tags')
        )
        foreach ($step in $steps) {
            & git @step
            if ($LASTEXITCODE -ne 0) { throw "git $($step -join ' ') failed in $work" }
        }
    }
    finally {
        Pop-Location
    }
}

# New-JigTwoVersionRemote <bare-dir> <old-tag> <new-tag> -- a bare repository
# like New-JigTestRemote's, with two commits on main, the older one tagged
# <old-tag> and the newer <new-tag>, each with its own
# scripts/VERSION and scripts/lib/version.sh: what a person who rolled back and then updated
# installs from.
function New-JigTwoVersionRemote {
    param(
        [Parameter(Mandatory)][string]$BareDir,
        [Parameter(Mandatory)][string]$OldTag,
        [Parameter(Mandatory)][string]$NewTag
    )
    & git init -q --bare $BareDir
    if ($LASTEXITCODE -ne 0) { throw "git init --bare failed for $BareDir" }
    & git -C $BareDir symbolic-ref HEAD refs/heads/main

    $work = New-JigTempDir -Prefix 'remote-src'
    New-JigFixtureSourceTree -Dir $work -Version $OldTag.TrimStart('v')
    $identity = @('-c', 'user.name=jig', '-c', 'user.email=jig@example.com')
    $first = @(
        @('init', '-q', '.'),
        @('symbolic-ref', 'HEAD', 'refs/heads/main'),
        @('remote', 'add', 'origin', $BareDir),
        @('add', '-A'),
        ($identity + @('commit', '-q', '-m', $OldTag)),
        ($identity + @('tag', '-a', '-m', $OldTag, $OldTag))
    )
    $second = @(
        @('add', '-A'),
        ($identity + @('commit', '-q', '-m', $NewTag)),
        ($identity + @('tag', '-a', '-m', $NewTag, $NewTag)),
        @('push', '-q', 'origin', 'main', '--tags')
    )
    Push-Location -LiteralPath $work
    try {
        foreach ($step in $first) {
            & git @step
            if ($LASTEXITCODE -ne 0) { throw "git $($step -join ' ') failed in $work" }
        }
        $content = "JIG_VERSION=""$($NewTag.TrimStart('v'))""`nexport JIG_VERSION`n"
        [System.IO.File]::WriteAllText((Join-Path $work 'scripts\lib\version.sh'), $content, [System.Text.Encoding]::ASCII)
        [System.IO.File]::WriteAllText((Join-Path $work 'scripts\VERSION'), "$($NewTag.TrimStart('v'))`n", [System.Text.Encoding]::ASCII)
        foreach ($step in $second) {
            & git @step
            if ($LASTEXITCODE -ne 0) { throw "git $($step -join ' ') failed in $work" }
        }
    }
    finally {
        Pop-Location
    }
}

# --- invoking install.ps1 as a child process -----------------------------------

# Invoke-JigInstaller <args...> -- runs install.ps1 the way a real user's
# `-File` invocation does (tests/install.t.ps1's own subject under test),
# always through the fixed Windows PowerShell 5.1 path rather than whatever
# `powershell`/`pwsh` PATH happens to resolve, so a test that strips PATH
# (Test-MissingGitFails) cannot also break the harness's own ability to
# launch the child process.
#
# $ErrorActionPreference is forced to 'Continue' around the call for the
# same reason install.ps1's own Invoke-JigNative does it (see that
# function's comment): this file sets $ErrorActionPreference = 'Stop' at
# its own top level, and merging a *native* process's stderr via `2>&1` --
# which this is, powershell.exe being just another executable from this
# process's point of view -- turns every stderr line into a terminating
# ErrorRecord under 'Stop', misreporting a perfectly successful child run
# as a crash before its exit code is ever read.
function Invoke-JigInstaller {
    param([string[]]$InstallerArgs)
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & $script:PowerShellExe -NoProfile -NonInteractive -ExecutionPolicy Bypass `
            -File $script:InstallPs1 @InstallerArgs 2>&1
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }
    $text = ($out | ForEach-Object { "$_" }) -join "`n"
    return [PSCustomObject]@{ Output = $text; ExitCode = $exitCode }
}

# The scripts directory install.sh puts on PATH where links cannot be made: the
# one of the version just installed, under the install root's versions\.
function Get-JigDefaultScriptsDir {
    $versionDir = Join-Path (Join-Path $env:USERPROFILE '.local\share\jig\versions') (Get-JigVersion)
    Join-Path $versionDir 'scripts'
}

function Get-JigDefaultInstallDir {
    Join-Path $env:USERPROFILE '.local\share\jig'
}

# --- unit-style tests of pure helpers -----------------------------------------

# Regression coverage for the bug this function's ordering exists to avoid:
# with the default install directory name ("...\.local\share\jig"), the
# elsewhere-form line's payload happens to end in "/jig" too, so a
# no-symlink pattern that only checked for a "/jig (" suffix would also
# match it and misread the elsewhere line's *parent* directory as PathDir.
function Test-GetJigInstalledInfoParsesAllThreeForms {
    $linked = Get-JigInstalledInfo -Line 'jig installed: C:/Users/t/.local/bin/jig -> C:/Users/t/.local/share/jig (v0.2.0)'
    Assert-JigEqual 'symlink' $linked.Kind 'linked form should parse as symlink'
    Assert-JigEqual 'C:/Users/t/.local/bin' $linked.PathDir 'linked form PathDir should be the bin directory'
    Assert-JigEqual 'C:/Users/t/.local/share/jig/scripts/jig' $linked.JigScriptPath `
        'linked form should reconstruct scripts/jig from the install dir'
    Assert-JigEqual 'v0.2.0' $linked.Ref 'linked form ref'

    $noSymlink = Get-JigInstalledInfo -Line 'jig installed: C:/Users/t/.local/share/jig/scripts/jig (v0.2.0)'
    Assert-JigEqual 'no-symlink' $noSymlink.Kind 'no-symlink form should parse as no-symlink'
    Assert-JigEqual 'C:/Users/t/.local/share/jig/scripts' $noSymlink.PathDir `
        'no-symlink form PathDir should be the scripts directory, not its parent'
    Assert-JigEqual 'C:/Users/t/.local/share/jig/scripts/jig' $noSymlink.JigScriptPath 'no-symlink form JigScriptPath'
    Assert-JigEqual 'v0.2.0' $noSymlink.Ref 'no-symlink form ref'

    $elsewhere = Get-JigInstalledInfo -Line 'jig installed: C:/Users/t/.local/share/jig (v0.2.0)'
    Assert-JigEqual 'elsewhere' $elsewhere.Kind 'elsewhere form should parse as elsewhere'
    Assert-JigTrue ($null -eq $elsewhere.PathDir) 'elsewhere form must not add anything to PATH'
    Assert-JigEqual 'C:/Users/t/.local/share/jig/scripts/jig' $elsewhere.JigScriptPath `
        "elsewhere form should still know how to run this run's own jig"
    Assert-JigEqual 'v0.2.0' $elsewhere.Ref 'elsewhere form ref'
}

# Update-JigPathValue -- what the User PATH becomes when a version's scripts
# directory (or the bin directory) is made the entry that selects Jig. Pure.
function Test-UpdateJigPathValueReplacesTheOldEntryInPlace {
    $root = 'C:\Users\t\.local\share\jig'
    $new = "$root\versions\0.53.0\scripts"
    $old = "$root\versions\0.52.0\scripts"
    $result = Update-JigPathValue -PathValue "C:\a;$old;C:\b" -Entry $new -InstallDir @($root)
    Assert-JigEqual "C:\a;$new;C:\b" $result 'the old version entry must be replaced where it stood'

    $legacy = Update-JigPathValue -PathValue "C:\a;$root\scripts;C:\b" -Entry $new -InstallDir @($root)
    Assert-JigEqual "C:\a;$new;C:\b" $legacy 'the single checkout of older installers must be replaced where it stood'

    $same = Update-JigPathValue -PathValue "C:\a;$new;C:\b" -Entry $new -InstallDir @($root)
    Assert-JigEqual "C:\a;$new;C:\b" $same 'an entry already there must change nothing'
}

function Test-UpdateJigPathValueKeepsOneEntryAtTheFirstPlace {
    $root = 'C:\Users\t\.local\share\jig'
    $new = "$root\versions\0.53.0\scripts"
    $result = Update-JigPathValue `
        -PathValue "C:\a;$root\versions\0.51.2\scripts;C:\b;$root\scripts;$root\versions\0.52.0\scripts;C:\c" `
        -Entry $new -InstallDir @($root)
    Assert-JigEqual "C:\a;$new;C:\b;C:\c" $result `
        'two or more of Jig''s entries must become one, at the place of the first, and nothing else may move'
}

function Test-UpdateJigPathValueComparesLikeWindowsDoes {
    $root = 'C:\Users\t\.local\share\jig'
    $new = "$root\versions\0.53.0\scripts"
    $result = Update-JigPathValue -PathValue 'C:\a;c:/users/T/.LOCAL/share/jig/versions/0.52.0/scripts/;C:\b' `
        -Entry $new -InstallDir @($root)
    Assert-JigEqual "C:\a;$new;C:\b" $result 'case, a slash for a backslash and a trailing separator must not matter'

    $trailing = Update-JigPathValue -PathValue "C:\a;$new\;C:\b" -Entry $new -InstallDir @($root)
    Assert-JigEqual "C:\a;$new;C:\b" $trailing 'the entry with a trailing separator is the same entry'
}

function Test-UpdateJigPathValueAppendsWhenThereIsNone {
    $root = 'C:\Users\t\.local\share\jig'
    $new = "$root\versions\0.53.0\scripts"
    Assert-JigEqual "C:\a;C:\b;$new" (Update-JigPathValue -PathValue 'C:\a;C:\b' -Entry $new -InstallDir @($root)) `
        'with none of Jig''s entries the new one goes last'
    Assert-JigEqual $new (Update-JigPathValue -PathValue '' -Entry $new -InstallDir @($root)) `
        'an empty PATH is the entry alone, with no leading separator'
    Assert-JigEqual $new (Update-JigPathValue -PathValue $null -Entry $new -InstallDir @($root)) `
        'no PATH at all is the entry alone'
}

function Test-UpdateJigPathValueLeavesOthersAlone {
    $root = 'C:\Users\t\.local\share\jig'
    $other = 'C:\Users\u\.local\share\jig'
    $new = "$root\versions\0.53.0\scripts"
    $path = "C:\a;$other\versions\0.52.0\scripts;;$root\versions\0.52.0\bin;$root\versions\x\y\scripts;C:\b"
    $result = Update-JigPathValue -PathValue $path -Entry $new -InstallDir @($root)
    Assert-JigEqual "$path;$new" $result `
        'another root''s version, a directory that is not a scripts directory, a deeper one and an empty segment must stay as they were'

    $viaDerived = Update-JigPathValue -PathValue "C:\a;$other\versions\0.52.0\scripts" `
        -Entry "$other\versions\0.53.0\scripts" -InstallDir @($root, $other)
    Assert-JigEqual "C:\a;$other\versions\0.53.0\scripts" $viaDerived `
        'a root given besides the default one is replaced under too'
}

function Test-UpdateJigPathValueWithTheBinDirectory {
    $root = 'C:\Users\t\.local\share\jig'
    $bin = 'C:\Users\t\.local\bin'
    $result = Update-JigPathValue -PathValue "C:\a;$root\versions\0.52.0\scripts;C:\b;$root\scripts" `
        -Entry $bin -InstallDir @($root)
    Assert-JigEqual "C:\a;$bin;C:\b" $result `
        'with the link form the bin directory takes the place, and no version''s scripts directory may stay before it'
}

function Test-GetJigRootOfScriptsEntryReadsTheRoot {
    Assert-JigEqual 'c:\users\t\.local\share\jig' `
        (Get-JigRootOfScriptsEntry 'C:/Users/t/.local/share/jig/versions/0.53.0/scripts') `
        'the root is the directory above versions'
    Assert-JigTrue ($null -eq (Get-JigRootOfScriptsEntry 'C:\Users\t\.local\bin')) `
        'the bin directory names no root'
    Assert-JigTrue ($null -eq (Get-JigRootOfScriptsEntry 'C:\Users\t\.local\share\jig\scripts')) `
        'the single checkout''s scripts directory is not a version''s'
}

# --- the output blocks (adr-20261005-the-installer-speaks-one-form-in-two-shells)
#
# The whole run sets JIG_TERMINAL=0 (see the run section below), as
# tests/run.sh takes the overrides out of the bash suite: every scenario reads
# the plain form, the lines install.ps1 printed before it spoke in blocks,
# whether or not this file itself runs in a console. The tests here switch
# the terminal form on for themselves, without colour, so the captured lines
# are whole.

# Get-JigHostText <scriptblock> -- what the block wrote through Write-Host,
# one line per call, joined with LF.
function Get-JigHostText {
    param([Parameter(Mandatory)][scriptblock]$Block)
    $raw = & $Block *>&1
    $lines = foreach ($item in $raw) {
        if ($item -is [System.Management.Automation.InformationRecord]) { [string]$item.MessageData }
        else { "$item" }
    }
    return (@($lines) -join "`n")
}

# Set-JigTestTerminal <'0'|'1'> [-NoColor] -- the overrides one test reads.
function Set-JigTestTerminal {
    param([Parameter(Mandatory)][string]$Value, [switch]$NoColor)
    $env:JIG_TERMINAL = $Value
    if ($NoColor) { $env:NO_COLOR = '1' }
    else { Remove-Item Env:\NO_COLOR -ErrorAction SilentlyContinue }
}

function Test-BlockLinesLayOutTheForm {
    $lines = Get-JigBlockLines -Level ok -Text 'found: C:\Git\cmd\git.exe'
    Assert-JigEqual 1 $lines.Count 'one line of text is one line of block'
    Assert-JigEqual 'ok    found: C:\Git\cmd\git.exe' $lines[0] 'the level word is padded to six columns'

    $lines = Get-JigBlockLines -Level warn -Text "Refusing here: C:\Users\me`nMake a folder, for example:`n    mkdir C:\Users\me\p`n`nType a folder."
    Assert-JigEqual 5 $lines.Count 'every line of the text is a line of the block'
    Assert-JigEqual 'warn  Refusing here: C:\Users\me' $lines[0] 'the first line follows the level word'
    Assert-JigEqual '      Make a folder, for example:' $lines[1] 'a further line is indented six columns'
    Assert-JigEqual '          mkdir C:\Users\me\p' $lines[2] 'a further line keeps its own indentation'
    Assert-JigEqual '' $lines[3] 'an empty line stays empty'
    Assert-JigEqual '      Type a folder.' $lines[4] 'the line after an empty one is indented too'

    Assert-JigEqual 'fail  x' (Get-JigBlockLines -Level fail -Text 'x')[0] 'fail is padded like warn'
    Assert-JigEqual 'ask   Project folder' (Get-JigBlockLines -Level ask -Text 'Project folder')[0] 'ask is a level word too'
}

function Test-TerminalFormFollowsTheOverrides {
    $savedTerm = $env:TERM
    try {
        $env:TERM = 'xterm'
        Set-JigTestTerminal '1'
        Assert-JigTrue (Test-JigTerminal) 'JIG_TERMINAL=1 is a terminal'
        Assert-JigTrue (Test-JigColor) 'a terminal has colour'
        Set-JigTestTerminal '1' -NoColor
        Assert-JigTrue (Test-JigTerminal) 'NO_COLOR keeps the terminal form'
        Assert-JigTrue (-not (Test-JigColor)) 'NO_COLOR takes the colour away'
        Set-JigTestTerminal '1'
        $env:TERM = 'dumb'
        Assert-JigTrue (-not (Test-JigColor)) 'TERM=dumb takes the colour away'
        Set-JigTestTerminal '0'
        Assert-JigTrue (-not (Test-JigTerminal)) 'JIG_TERMINAL=0 is never a terminal'
        Assert-JigTrue (-not (Test-JigColor)) 'no colour off a terminal'
    }
    finally {
        Set-JigTestTerminal '0'
        [Environment]::SetEnvironmentVariable('TERM', $savedTerm, 'Process')
    }
}

function Test-ResultKeepsItsLineOffATerminal {
    try {
        Set-JigTestTerminal '0'
        Assert-JigEqual '    skipped: jig needs a git repository' `
            (Get-JigHostText { Write-JigResult -Level warn 'skipped: jig needs a git repository' }) `
            'off a terminal a result is the line it always was'
        Set-JigTestTerminal '1' -NoColor
        Assert-JigEqual 'warn  skipped: jig needs a git repository' `
            (Get-JigHostText { Write-JigResult -Level warn 'skipped: jig needs a git repository' }) `
            'at a terminal a result is a block of its level'
        Assert-JigEqual 'ok    found: x' (Get-JigHostText { Write-JigResult 'found: x' }) `
            'a result is ok unless said otherwise'
    }
    finally {
        Set-JigTestTerminal '0'
    }
}

# Doctor's colour is escape codes, which an old console prints as text: at a
# terminal Invoke-JigDoctorCheck asks for the grouped form without colour
# itself, whatever NO_COLOR the person has, and puts the environment back.
function Test-DoctorAtATerminalIsAskedForNoColour {
    $savedCommand = ${function:script:Invoke-JigCommand}
    $script:SeenDoctorEnv = $null
    try {
        ${function:script:Invoke-JigCommand} = {
            param([string]$BashExe, [string]$JigScriptPath, [string]$WorkingDirectory, [string[]]$JigArgs)
            $script:SeenDoctorEnv = "JIG_TERMINAL=$env:JIG_TERMINAL NO_COLOR=$env:NO_COLOR"
            return [PSCustomObject]@{ Output = @(); ExitCode = 0 }
        }
        Set-JigTestTerminal '1'
        Invoke-JigDoctorCheck -BashExe 'not-run' -JigScriptPath 'not-run' | Out-Null
        Assert-JigEqual 'JIG_TERMINAL=1 NO_COLOR=1' $script:SeenDoctorEnv 'doctor at a terminal runs grouped and without colour'
        Assert-JigTrue ([string]::IsNullOrEmpty($env:NO_COLOR)) 'NO_COLOR is put back the way it was'
        Set-JigTestTerminal '0'
        Invoke-JigDoctorCheck -BashExe 'not-run' -JigScriptPath 'not-run' | Out-Null
        Assert-JigEqual 'JIG_TERMINAL=0 NO_COLOR=' $script:SeenDoctorEnv 'off a terminal doctor gets the environment as it is'
    }
    finally {
        ${function:script:Invoke-JigCommand} = $savedCommand
        Set-JigTestTerminal '0'
    }
}

function Test-TerminalInstallSpeaksInBlocks {
    $projectDir = New-JigTempDir -Prefix 'blocks'
    try {
        Set-JigTestTerminal '1' -NoColor
        $result = Invoke-JigInstaller -InstallerArgs @(
            '-Yes', '-Project', $projectDir,
            '-GitName', 't', '-GitEmail', 't@example.com',
            '-InstallSh', $script:InstallShPath,
            '-Repository', $script:RemoteDir
        )
    }
    finally {
        Set-JigTestTerminal '0'
    }
    Assert-JigEqual 0 $result.ExitCode "a terminal-form install should succeed:`n$($result.Output)"
    Assert-JigContains $result.Output "`nok    found: " 'a step result is an ok block'
    Assert-JigContains $result.Output "`nok    jig installed: " 'the installed line is an ok block'
    Assert-JigTrue ($result.Output -notmatch '(?m)^jig installed: ') `
        "install.sh's own summary line is not repeated at a terminal:`n$($result.Output)"
    Assert-JigContains $result.Output ' passed: ' 'jig doctor is asked for its terminal form'
    Assert-JigTrue (-not $result.Output.Contains([string][char]27)) `
        'no escape code reaches the console: doctor runs without colour'
    Assert-JigTrue (Test-Path (Join-Path $projectDir '.ai\config.yaml')) 'the project is still set up'
}

function Test-TerminalRefusalIsAFailBlockWithItsCommands {
    try {
        Set-JigTestTerminal '1' -NoColor
        $result = Invoke-JigInstaller -InstallerArgs @(
            '-Yes', '-Project', $env:USERPROFILE,
            '-InstallSh', $script:InstallShPath,
            '-Repository', $script:RemoteDir
        )
    }
    finally {
        Set-JigTestTerminal '0'
    }
    Assert-JigEqual 1 $result.ExitCode "the profile must still be refused:`n$($result.Output)"
    Assert-JigContains $result.Output 'fail  jig install failed: Refusing to set up a project in your home folder' `
        'a refusal that ends the run is a fail block'
    Assert-JigContains $result.Output "`n      jig itself is installed and ready" `
        'the refusal goes on under its first line'
    Assert-JigContains $result.Output "`n          mkdir " `
        'the command to type stays set off under the sentence that introduces it'
    Assert-JigTrue (-not (Test-Path (Join-Path $env:USERPROFILE '.git'))) `
        'a refused run must not make the profile a git repository'
}

# --- scenarios -----------------------------------------------------------------

function Test-GitPresentFreshInstall {
    $projectDir = New-JigTempDir -Prefix 'project'
    $result = Invoke-JigInstaller -InstallerArgs @(
        '-Yes', '-Project', $projectDir,
        '-GitName', 't', '-GitEmail', 't@example.com',
        '-InstallSh', $script:InstallShPath,
        '-Repository', $script:RemoteDir
    )
    Assert-JigEqual 0 $result.ExitCode "install should succeed:`n$($result.Output)"

    Assert-JigTrue (Test-Path (Join-Path $projectDir '.ai\config.yaml')) '.ai\config.yaml should exist'
    Assert-JigTrue (Test-Path (Join-Path $projectDir '.claude\settings.json')) '.claude\settings.json should exist'

    $commitCount = (& git -C $projectDir rev-list --count HEAD).Trim()
    Assert-JigEqual '1' $commitCount 'exactly one commit should exist after the first install'

    $lsFiles = (& git -C $projectDir ls-files -s -- .ai/scripts/jig) -join "`n"
    Assert-JigTrue ($lsFiles -match '^100755') ".ai/scripts/jig should be mode 100755 in the index, got: $lsFiles"

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    Assert-JigTrue (Test-JigPathHasEntry -PathValue $userPath -Entry (Get-JigDefaultScriptsDir)) `
        'User PATH should contain the installed jig scripts directory'

    Assert-JigContains $result.Output 'doctor:' 'jig doctor output should be shown'
    Assert-JigContains $result.Output 'Claude Code session hook' 'the session hook should be disclosed before it is installed'

    $script:FreshProjectDir = $projectDir
}

function Test-RepeatRunIsIdempotent {
    if (-not $script:FreshProjectDir) {
        Skip-JigTest 'depends on Test-GitPresentFreshInstall having run first'
    }
    $commitsBefore = (& git -C $script:FreshProjectDir rev-list --count HEAD).Trim()

    $result = Invoke-JigInstaller -InstallerArgs @(
        '-Yes', '-Project', $script:FreshProjectDir,
        '-GitName', 't', '-GitEmail', 't@example.com',
        '-InstallSh', $script:InstallShPath,
        '-Repository', $script:RemoteDir
    )
    Assert-JigEqual 0 $result.ExitCode "repeat install should succeed:`n$($result.Output)"

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entry = (Get-JigDefaultScriptsDir).TrimEnd('\', '/')
    $occurrences = @($userPath -split ';' | Where-Object { $_.TrimEnd('\', '/') -ieq $entry })
    Assert-JigEqual 1 $occurrences.Count "the jig scripts directory should appear exactly once in User PATH, found $($occurrences.Count)"

    $commitsAfter = (& git -C $script:FreshProjectDir rev-list --count HEAD).Trim()
    Assert-JigEqual $commitsBefore $commitsAfter 'a repeat run must not add a second commit'
}

function Test-ExistingRepositoryGetsNoCommit {
    $projectDir = New-JigTempDir -Prefix 'existing-repo'
    & git -C $projectDir init -q -b main
    & git -C $projectDir config user.name existing
    & git -C $projectDir config user.email existing@example.com
    Set-Content -LiteralPath (Join-Path $projectDir 'README.md') -Value '# existing' -NoNewline
    & git -C $projectDir add README.md
    & git -C $projectDir commit -q -m 'pre-existing commit'
    $commitsBefore = (& git -C $projectDir rev-list --count HEAD).Trim()

    $result = Invoke-JigInstaller -InstallerArgs @(
        '-Yes', '-Project', $projectDir,
        '-InstallSh', $script:InstallShPath,
        '-Repository', $script:RemoteDir
    )
    Assert-JigEqual 0 $result.ExitCode "install into an existing repository should succeed:`n$($result.Output)"

    $commitsAfter = (& git -C $projectDir rev-list --count HEAD).Trim()
    Assert-JigEqual $commitsBefore $commitsAfter 'installing into an existing repository must not add a commit'
}

# The installer refuses a project folder it must not own (task
# installer-refuses-to-make-a-repo-of-your-home).
#
# This scenario is the default path through the installer, not an exotic one:
# `irm ... | iex` from a fresh PowerShell leaves the current directory in the
# user's profile, and both questions that followed defaulted to yes. -Yes is
# passed here on purpose -- it means "take every default answer", and it must
# not be able to turn the refusal off.
function Test-RefusesProfileAsProject {
    $result = Invoke-JigInstaller -InstallerArgs @(
        '-Yes', '-Project', $env:USERPROFILE,
        '-InstallSh', $script:InstallShPath,
        '-Repository', $script:RemoteDir
    )
    Assert-JigEqual 1 $result.ExitCode `
        "installing into the profile must be refused, not warned about:`n$($result.Output)"
    Assert-JigContains $result.Output 'Refusing to set up a project in your home folder' `
        'the refusal must say which folder it is about'
    Assert-JigContains $result.Output 'jig itself is installed and ready' `
        'the refusal must say that only the project step stopped'
    Assert-JigTrue (-not (Test-Path (Join-Path $env:USERPROFILE '.git'))) `
        'a refused run must not make the profile a git repository'
    Assert-JigTrue (-not (Test-Path (Join-Path $env:USERPROFILE '.ai'))) `
        'a refused run must not write .ai into the profile'
    Assert-JigTrue (-not (Test-Path (Join-Path $env:USERPROFILE 'AGENTS.md'))) `
        'a refused run must not write AGENTS.md into the profile'
}

# Both halves of the decision, side by side (conventions/detectors.md): the
# folders Get-JigProjectDirRefusal must refuse, and the folders it must stay
# silent about. A rule that refuses everything would pass the first half and
# fail the second, and an over-wide rule is as useless as a blind one --
# every other scenario in this file installs into a folder deep inside the
# profile, so they are the second half too.
function Test-ProjectDirRefusalTable {
    $gitExe = Find-JigGitCommand
    if (-not $gitExe) { Skip-JigTest 'git is not on PATH' }

    # --- refused ---------------------------------------------------------
    $homeRefusal = Get-JigProjectDirRefusal -Path $env:USERPROFILE -GitExe $gitExe
    Assert-JigTrue ($null -ne $homeRefusal) 'the home folder itself must be refused'
    Assert-JigContains $homeRefusal 'in your home folder' `
        'the home refusal must be branch 1 and not the ancestor branch, whose text also says "your home folder"'

    # A home folder that is itself a repository root (dotfiles, which is
    # ordinary) must stay refused: ADR 20260926 decided this explicitly, and
    # it is the one case a test that does not tell "home" apart from "drive
    # root that is a repository root" (below) cannot catch -- a test that
    # does not distinguish them is blind.
    & $gitExe -C $env:USERPROFILE init -q -b main
    if ($LASTEXITCODE -ne 0) { throw "git init failed in $($env:USERPROFILE)" }
    try {
        $homeRepoRefusal = Get-JigProjectDirRefusal -Path $env:USERPROFILE -GitExe $gitExe
        Assert-JigTrue ($null -ne $homeRepoRefusal) `
            'a home folder that is itself a repository root must still be refused'
        Assert-JigContains $homeRepoRefusal 'in your home folder' `
            "a home folder that is also a repository root must be refused as branch 1, not let through by branch 4's exception"
    }
    finally {
        Remove-Item -Recurse -Force -LiteralPath (Join-Path $env:USERPROFILE '.git') -ErrorAction SilentlyContinue
    }

    $aboveHome = Split-Path -Parent $env:USERPROFILE
    $aboveRefusal = Get-JigProjectDirRefusal -Path $aboveHome -GitExe $gitExe
    Assert-JigTrue ($null -ne $aboveRefusal) "a folder that contains the home folder must be refused: $aboveHome"
    Assert-JigContains $aboveRefusal 'contains your home folder' 'the ancestor refusal must say why'

    # A folder inside a repository whose root is somewhere else, and one that
    # does not exist yet inside the same repository: `jig init` writes at the
    # repository root (scripts/lib/common.sh, jig_require_repo), so this would
    # write .ai\ and AGENTS.md into a project the person did not name.
    $repo = New-JigTempDir -Prefix 'refusal-repo'
    & $gitExe -C $repo init -q -b main
    if ($LASTEXITCODE -ne 0) { throw "git init failed in $repo" }
    $sub = Join-Path $repo 'sub'
    New-Item -ItemType Directory -Path $sub -Force | Out-Null
    $subRefusal = Get-JigProjectDirRefusal -Path $sub -GitExe $gitExe
    Assert-JigTrue ($null -ne $subRefusal) 'a folder inside another repository must be refused'
    Assert-JigContains $subRefusal 'inside another git repository' 'the nested refusal must say why'
    $notYet = Join-Path $repo 'not-created-yet'
    Assert-JigTrue ($null -ne (Get-JigProjectDirRefusal -Path $notYet -GitExe $gitExe)) `
        'a folder that does not exist yet inside another repository must be refused too'

    # The root of a drive. The home folder is on the system drive, so C:\ is
    # already refused as an ancestor of it; pointing home at another drive for
    # the length of this one check is what leaves the drive-root branch as the
    # only one that can answer.
    $savedProfile = $env:USERPROFILE
    $savedHome = $env:HOME
    try {
        $env:USERPROFILE = 'Z:\somewhere\else'
        $env:HOME = 'Z:\somewhere\else'
        $systemRoot = [System.IO.Path]::GetPathRoot($savedProfile)
        $rootRefusal = Get-JigProjectDirRefusal -Path $systemRoot -GitExe $gitExe
        Assert-JigTrue ($null -ne $rootRefusal) "the root of a drive must be refused: $systemRoot"
        Assert-JigContains $rootRefusal 'the root of a drive' 'the drive-root refusal must say why'
        # ... and with home elsewhere, an ordinary folder on this drive is
        # still not refused: the ancestor rule must not widen to everything.
        $ordinary = New-JigTempDir -Prefix 'refusal-other-drive'
        Assert-JigTrue ($null -eq (Get-JigProjectDirRefusal -Path $ordinary -GitExe $gitExe)) `
            'an ordinary folder must not be refused because some other drive holds the home folder'
    }
    finally {
        $env:USERPROFILE = $savedProfile
        $env:HOME = $savedHome
    }

    # --- must stay silent ------------------------------------------------
    # A repository root is the everyday "add jig to the project I already
    # have" case; refusing it would break Test-ExistingRepositoryGetsNoCommit
    # and every real user in that position.
    Assert-JigTrue ($null -eq (Get-JigProjectDirRefusal -Path $repo -GitExe $gitExe)) `
        'a folder that is itself a repository root must be allowed'

    # A fresh folder, which here is also a folder deep inside the profile --
    # the way out of the refusal this whole table is about.
    $fresh = New-JigTempDir -Prefix 'refusal-fresh'
    Assert-JigTrue ($null -eq (Get-JigProjectDirRefusal -Path $fresh -GitExe $gitExe)) `
        'an ordinary folder inside the profile must be allowed'
    Assert-JigTrue ($null -eq (Get-JigProjectDirRefusal -Path (Join-Path $fresh 'deeper\still') -GitExe $gitExe)) `
        'a folder that does not exist yet outside any repository must be allowed'

    # The root of a drive that is *also* a repository root -- `subst P:
    # C:\work\app`, a dedicated volume kept for one project, a
    # `\\server\share` holding one -- must be allowed the same way, and this
    # is the regression #130 introduced: the drive/share-root refusal used to
    # fire before this exception was checked. `subst` is the cheapest way to
    # build one of these for a test and needs no elevation. Kept last in this
    # table: if no drive letter is free, only this one check is skipped, and
    # every assertion above it has already run.
    $substLetter = $null
    foreach ($candidateLetter in 'Y', 'X', 'W', 'V', 'U') {
        if (-not (Test-Path "${candidateLetter}:\")) { $substLetter = $candidateLetter; break }
    }
    if (-not $substLetter) {
        Skip-JigTest 'no free drive letter for a subst test'
    }
    $driveRepo = New-JigTempDir -Prefix 'refusal-drive-repo'
    & $gitExe -C $driveRepo init -q -b main
    if ($LASTEXITCODE -ne 0) { throw "git init failed in $driveRepo" }
    & subst "${substLetter}:" $driveRepo
    if ($LASTEXITCODE -ne 0) { throw "subst ${substLetter}: $driveRepo failed" }
    try {
        $driveRoot = "${substLetter}:\"
        $driveRepoRefusal = Get-JigProjectDirRefusal -Path $driveRoot -GitExe $gitExe
        Assert-JigTrue ($null -eq $driveRepoRefusal) `
            'a drive root that is itself a repository root must be allowed, as it was in 0.16.0'
    }
    finally {
        & subst "${substLetter}:" /d | Out-Null
    }
}

# The interactive path, which is the one a real user walks: `irm ... | iex`
# from a fresh PowerShell, current directory in the profile. Driven in-process
# with Read-JigValue overridden, the way Test-MissingGitFails overrides
# Find-JigGitCommand -- a child process cannot be used here, because
# Invoke-JigInstaller starts it -NonInteractive, where Read-Host throws.
#
# Nothing below the refusal is reached, so the mandatory -BashExe and
# -JigScriptPath are never used and are passed as placeholders: three refused
# answers must end the project step inside the loop.
function Test-InteractiveRefusalAsksAgainAndNeverAccepts {
    $gitExe = Find-JigGitCommand
    if (-not $gitExe) { Skip-JigTest 'git is not on PATH' }

    $script:AskedDefaults = New-Object System.Collections.ArrayList
    $savedRead = ${function:script:Read-JigValue}
    try {
        ${function:script:Read-JigValue} = {
            param([Parameter(Mandatory)][string]$Prompt, [string]$Default)
            [void]$script:AskedDefaults.Add($Default)
            # The one folder that can never be accepted.
            return $env:USERPROFILE
        }

        $caught = $null
        Push-Location -LiteralPath $env:USERPROFILE
        try {
            try {
                Initialize-JigProject -Yes $false -GitExe $gitExe `
                    -BashExe 'not-reached' -JigScriptPath 'not-reached' | Out-Null
            }
            catch {
                $caught = $_.Exception.Message
            }
        }
        finally {
            Pop-Location
        }

        Assert-JigTrue ($null -ne $caught) `
            'three refused answers must end the project step, not let it continue'
        Assert-JigContains $caught 'three folders in a row' `
            'the end of the retries must say why it stopped'
        Assert-JigEqual 3 $script:AskedDefaults.Count `
            'the question must be asked again after a refusal, three times in all'
        foreach ($offered in $script:AskedDefaults) {
            Assert-JigTrue ([string]::IsNullOrEmpty($offered)) `
                'a current directory that is itself refused must not be offered as the default'
        }
    }
    finally {
        ${function:script:Read-JigValue} = $savedRead
    }
}

function Test-NoSessionHookLeavesSessionHooksOut {
    $projectDir = New-JigTempDir -Prefix 'nohook'
    $result = Invoke-JigInstaller -InstallerArgs @(
        '-Yes', '-NoSessionHook', '-Project', $projectDir,
        '-GitName', 't', '-GitEmail', 't@example.com',
        '-InstallSh', $script:InstallShPath,
        '-Repository', $script:RemoteDir
    )
    Assert-JigEqual 0 $result.ExitCode "-NoSessionHook install should succeed:`n$($result.Output)"
    Assert-JigTrue (Test-Path (Join-Path $projectDir '.ai\config.yaml')) '.ai\config.yaml should exist'
    # jig init connects the check hook whatever the flag says; only the session hooks are left out.
    $settingsFile = Join-Path $projectDir '.claude\settings.json'
    Assert-JigTrue (Test-Path $settingsFile) '-NoSessionHook still connects the check hook in .claude\settings.json'
    $settings = Get-Content -Raw -LiteralPath $settingsFile
    Assert-JigContains $settings 'jig-check-hook' '.claude\settings.json should hold the check hook'
    Assert-JigTrue (-not $settings.Contains('jig-session-hook')) '-NoSessionHook must not add the session hook'
    $codexHooks = Join-Path $projectDir '.codex\hooks.json'
    Assert-JigTrue (Test-Path $codexHooks) '.codex\hooks.json should exist'
    Assert-JigContains (Get-Content -Raw -LiteralPath $codexHooks) 'jig-check-hook' '.codex\hooks.json should hold the check hook'
}

function Test-NoInitSkipsProject {
    $projectDir = New-JigTempDir -Prefix 'noinit'
    $result = Invoke-JigInstaller -InstallerArgs @(
        '-Yes', '-NoInit', '-Project', $projectDir,
        '-InstallSh', $script:InstallShPath,
        '-Repository', $script:RemoteDir
    )
    Assert-JigEqual 0 $result.ExitCode "-NoInit install should succeed:`n$($result.Output)"
    Assert-JigTrue (-not (Test-Path (Join-Path $projectDir '.ai'))) '-NoInit must not create .ai'
}

# Wait-JigFileFree <path> -- until no process runs or holds the file, for
# thirty seconds at most: Windows lets nobody remove or write over a program
# that still runs, and one the installer started may end after the installer.
function Wait-JigFileFree {
    param([Parameter(Mandatory)][string]$Path)
    $why = ''
    for ($i = 0; $i -lt 150; $i++) {
        try {
            $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
            $stream.Dispose()
            return
        }
        catch {
            $why = $_.Exception.Message
        }
        Start-Sleep -Milliseconds 200
    }
    throw "$Path is not free after 30 seconds: $why"
}

function Test-UninstallRemovesPathAndCheckout {
    if (-not (Test-Path (Get-JigDefaultInstallDir))) {
        Skip-JigTest 'no default install directory to remove (an earlier scenario must have failed)'
    }
    # A runtime the installer placed goes with the rest, or the root could not
    # be removed. The installs before this one placed a real one where the
    # system's Node is too old, and ran it: only where there is none a stand-in
    # is written.
    $runtimeDir = Join-Path (Get-JigDefaultInstallDir) 'runtime'
    $nodeExe = Join-Path $runtimeDir 'node.exe'
    if (-not (Test-Path -LiteralPath $nodeExe)) {
        New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
        Set-Content -LiteralPath $nodeExe -Value 'x'
        Set-Content -LiteralPath (Join-Path $runtimeDir '.jig-runtime') -Value 'node-v24.0.0-win-x64.zip abc'
    }
    # So does the compile cache scripts\jig keeps beside the versions.
    $cacheDir = Join-Path (Get-JigDefaultInstallDir) 'cache\v24.0.0-x64-0a1b2c3d-0'
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $cacheDir '5e6f7a8b') -Value 'x'
    Wait-JigFileFree -Path $nodeExe
    $result = Invoke-JigInstaller -InstallerArgs @('-Uninstall')
    Assert-JigEqual 0 $result.ExitCode "-Uninstall should succeed:`n$($result.Output)"

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    Assert-JigTrue (-not (Test-JigPathHasEntry -PathValue $userPath -Entry (Get-JigDefaultScriptsDir))) `
        'User PATH must no longer contain the jig scripts directory after -Uninstall'
    Assert-JigTrue (-not (Test-Path (Get-JigDefaultInstallDir))) `
        '-Uninstall must remove the default install directory'
}

# Uninstall-JigGlobalSkill removes the marked copy install.sh made where links
# cannot be made, and leaves a skill of the person's own where it is
# (adr-20261112-the-pr-review-skill-is-installed-per-user).
function Test-UninstallRemovesOnlyJigsOwnPrReviewSkill {
    $profileDir = New-JigTempDir -Prefix 'globalskill'
    $savedProfile = $env:USERPROFILE
    $env:USERPROFILE = $profileDir
    try {
        $ours = Join-Path $profileDir '.claude\skills\jig-pr-review'
        $theirs = Join-Path $profileDir '.agents\skills\jig-pr-review'
        New-Item -ItemType Directory -Force -Path $ours, $theirs | Out-Null
        Set-Content -LiteralPath (Join-Path $ours 'SKILL.md') -Value 'jig'
        Set-Content -LiteralPath (Join-Path $ours '.jig-global') -Value 'version: 1.0.0'
        Set-Content -LiteralPath (Join-Path $theirs 'SKILL.md') -Value 'mine'
        $ourRecord = Join-Path $profileDir '.claude\skills\.jig-pr-review.placed'
        $theirRecord = Join-Path $profileDir '.agents\skills\.jig-pr-review.placed'
        Set-Content -LiteralPath $ourRecord -Value 'placed'
        Set-Content -LiteralPath $theirRecord -Value 'placed'

        Uninstall-JigGlobalSkill -InstallDir (Join-Path $profileDir '.local\share\jig')

        Assert-JigTrue (-not (Test-Path -LiteralPath $ours)) 'the marked copy must be removed'
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $theirs 'SKILL.md')) `
            'a skill without the marker must be left in place'
        Assert-JigTrue (-not (Test-Path -LiteralPath $ourRecord)) `
            'the record beside a removed skill must go, so installing again places it'
        Assert-JigTrue (Test-Path -LiteralPath $theirRecord) `
            'the record beside a skill still in place must stay'
    }
    finally {
        $env:USERPROFILE = $savedProfile
    }
}

# --- the versions layout, end to end ---------------------------------------------
#
# Each scenario below installs into a profile of its own (USERPROFILE and HOME
# moved together, see the header comment) and starts from a User PATH it sets
# itself; Invoke-JigInProfile puts both back afterwards. Where this machine can
# make links, install.sh puts the bin directory on PATH instead of a version's
# scripts directory: the scenarios say which of the two they expect from
# whether $profile\.local\bin\jig exists.

# Invoke-JigInProfile <profile-dir> <scriptblock> -- runs the block with
# USERPROFILE and HOME at <profile-dir>, and restores both and the User PATH.
function Invoke-JigInProfile {
    param(
        [Parameter(Mandatory)][string]$ProfileDir,
        [Parameter(Mandatory)][scriptblock]$Body
    )
    $savedProfile = $env:USERPROFILE
    $savedHome = $env:HOME
    $savedUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:USERPROFILE = $ProfileDir
    $env:HOME = $ProfileDir
    try {
        & $Body
    }
    finally {
        $env:USERPROFILE = $savedProfile
        $env:HOME = $savedHome
        [Environment]::SetEnvironmentVariable('Path', $savedUserPath, 'User')
    }
}

function Set-JigTestUserPath {
    param([Parameter(Mandatory)][string[]]$Parts)
    [Environment]::SetEnvironmentVariable('Path', ($Parts -join ';'), 'User')
}

function Get-JigUserPathParts {
    $value = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ([string]::IsNullOrEmpty($value)) {
        return @()
    }
    return @($value -split ';')
}

# Get-JigExpectedEntryPattern <version> -- a regular expression for the PATH
# entry the install of <version> puts on PATH here: the bin directory where
# the link was made, the version's scripts directory otherwise.
function Get-JigExpectedEntryPattern {
    param([Parameter(Mandatory)][string]$Version)
    if (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.local\bin\jig')) {
        return '\\\.local\\bin$'
    }
    return '\\versions\\' + [regex]::Escape($Version) + '\\scripts$'
}

function Invoke-JigNoInitInstall {
    param([Parameter(Mandatory)][string]$Remote, [string]$Ref)
    $installerArgs = @(
        '-Yes', '-NoInit', '-Project', $env:USERPROFILE,
        '-InstallSh', $script:InstallShPath,
        '-Repository', $Remote
    )
    if ($Ref) { $installerArgs += @('-Ref', $Ref) }
    return (Invoke-JigInstaller -InstallerArgs $installerArgs)
}

# Going back to an older release and then updating: the entry of the version in
# use is replaced where it stood, the other entries keep their places, and
# both version directories stay.
function Test-RepeatRunReplacesTheVersionOnPathInPlace {
    $profileDir = New-JigTempDir -Prefix 'switch'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $newVersion = Get-JigVersion
        $remote = Join-Path $env:USERPROFILE 'remote.git'
        New-JigTwoVersionRemote -BareDir $remote -OldTag 'v0.0.1' -NewTag "v$newVersion"
        Set-JigTestUserPath -Parts @('C:\jig-test-a', 'C:\jig-test-b')

        $first = Invoke-JigNoInitInstall -Remote $remote -Ref 'v0.0.1'
        Assert-JigEqual 0 $first.ExitCode "installing the older release should succeed:`n$($first.Output)"
        $parts = @(Get-JigUserPathParts)
        Assert-JigEqual 3 $parts.Count "the entry should be added once, last: $($parts -join ';')"
        Assert-JigTrue ($parts[2] -match (Get-JigExpectedEntryPattern -Version '0.0.1')) `
            "the entry should name the older release: $($parts[2])"
        $oldEntry = $parts[2]

        Set-JigTestUserPath -Parts @('C:\jig-test-a', $oldEntry, 'C:\jig-test-b')
        $second = Invoke-JigNoInitInstall -Remote $remote
        Assert-JigEqual 0 $second.ExitCode "updating should succeed:`n$($second.Output)"
        $parts = @(Get-JigUserPathParts)
        Assert-JigEqual 3 $parts.Count "the entry must be replaced, not added: $($parts -join ';')"
        Assert-JigEqual 'C:\jig-test-a' $parts[0] 'the entry before jig must stay first'
        Assert-JigEqual 'C:\jig-test-b' $parts[2] 'the entry after jig must stay last'
        Assert-JigTrue ($parts[1] -match (Get-JigExpectedEntryPattern -Version $newVersion)) `
            "jig must keep its place with the new version: $($parts[1])"

        $versionsDir = Join-Path $env:USERPROFILE '.local\share\jig\versions'
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $versionsDir '0.0.1\scripts\jig')) `
            'the older version must stay as the previous one'
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $versionsDir "$newVersion\scripts\jig")) `
            'the new version must be installed'
    }
}

# A single checkout of an older installer is moved into versions\ by install.sh,
# and the entry of its scripts\ is replaced where it stood.
function Test-MigrationReplacesTheSingleCheckoutOnPath {
    $profileDir = New-JigTempDir -Prefix 'migrate'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $version = Get-JigVersion
        $remote = Join-Path $env:USERPROFILE 'remote.git'
        New-JigTestRemote -BareDir $remote -Tag "v$version"
        $root = Join-Path $env:USERPROFILE '.local\share\jig'
        New-Item -ItemType Directory -Path (Split-Path -Parent $root) -Force | Out-Null
        & git clone -q --branch "v$version" -- $remote $root
        if ($LASTEXITCODE -ne 0) { throw "git clone failed for $remote" }
        Set-JigTestUserPath -Parts @('C:\jig-test-a', (Join-Path $root 'scripts'), 'C:\jig-test-b')

        $result = Invoke-JigNoInitInstall -Remote $remote
        Assert-JigEqual 0 $result.ExitCode "the install over a single checkout should succeed:`n$($result.Output)"
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $root "versions\$version\scripts\jig")) `
            'the checkout must now be the version directory'
        Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $root 'scripts'))) `
            'the install root must no longer be a checkout'
        $parts = @(Get-JigUserPathParts)
        Assert-JigEqual 3 $parts.Count "the entry must be replaced, not added: $($parts -join ';')"
        Assert-JigEqual 'C:\jig-test-a' $parts[0] 'the entry before jig must stay first'
        Assert-JigEqual 'C:\jig-test-b' $parts[2] 'the entry after jig must stay last'
        Assert-JigTrue ($parts[1] -match (Get-JigExpectedEntryPattern -Version $version)) `
            "jig must keep its place, now naming the version: $($parts[1])"
    }
}

# -Uninstall on the versions layout: every version, the PATH entries and the
# install root go; what is not Jig's on PATH stays.
function Test-UninstallRemovesTheVersionsLayout {
    $profileDir = New-JigTempDir -Prefix 'uninstall'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $newVersion = Get-JigVersion
        $remote = Join-Path $env:USERPROFILE 'remote.git'
        New-JigTwoVersionRemote -BareDir $remote -OldTag 'v0.0.1' -NewTag "v$newVersion"
        Set-JigTestUserPath -Parts @('C:\jig-test-a')
        $first = Invoke-JigNoInitInstall -Remote $remote -Ref 'v0.0.1'
        Assert-JigEqual 0 $first.ExitCode "installing the older release should succeed:`n$($first.Output)"
        $second = Invoke-JigNoInitInstall -Remote $remote
        Assert-JigEqual 0 $second.ExitCode "updating should succeed:`n$($second.Output)"
        $root = Join-Path $env:USERPROFILE '.local\share\jig'
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $root 'versions\0.0.1')) 'two versions should be installed'

        $result = Invoke-JigInstaller -InstallerArgs @('-Uninstall')
        Assert-JigEqual 0 $result.ExitCode "-Uninstall should succeed:`n$($result.Output)"
        $parts = @(Get-JigUserPathParts)
        Assert-JigEqual 'C:\jig-test-a' ($parts -join ';') "only the entry that is not Jig's may stay on PATH: $($parts -join ';')"
        Assert-JigTrue (-not (Test-Path -LiteralPath $root)) '-Uninstall must remove the install root with every version'
        Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.local\bin\jig'))) `
            '-Uninstall must remove the bin directory link'
    }
}

# A version directory with a change of the person's is never removed, and
# nothing that holds it is.
function Test-UninstallKeepsAVersionWithChanges {
    $profileDir = New-JigTempDir -Prefix 'uninstall-dirty'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $newVersion = Get-JigVersion
        $remote = Join-Path $env:USERPROFILE 'remote.git'
        New-JigTwoVersionRemote -BareDir $remote -OldTag 'v0.0.1' -NewTag "v$newVersion"
        Set-JigTestUserPath -Parts @('C:\jig-test-a')
        $first = Invoke-JigNoInitInstall -Remote $remote -Ref 'v0.0.1'
        Assert-JigEqual 0 $first.ExitCode "installing the older release should succeed:`n$($first.Output)"
        $second = Invoke-JigNoInitInstall -Remote $remote
        Assert-JigEqual 0 $second.ExitCode "updating should succeed:`n$($second.Output)"
        $root = Join-Path $env:USERPROFILE '.local\share\jig'
        $dirty = Join-Path $root 'versions\0.0.1'
        Set-Content -LiteralPath (Join-Path $dirty 'notes.txt') -Value 'mine'

        $result = Invoke-JigInstaller -InstallerArgs @('-Uninstall')
        Assert-JigEqual 0 $result.ExitCode "-Uninstall should succeed:`n$($result.Output)"
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $dirty 'notes.txt')) 'a version with a change must be left alone'
        Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $root "versions\$newVersion"))) `
            'a clean version must still be removed'
        Assert-JigTrue (Test-Path -LiteralPath $root) 'the install root that holds a kept version must stay'
        Assert-JigContains $result.Output 'left in place' 'the kept directory must be named as left in place'
        Assert-JigContains $result.Output 'local changes' 'the warning must say why'
        $parts = @(Get-JigUserPathParts)
        Assert-JigEqual 'C:\jig-test-a' ($parts -join ';') "Jig's entries must be off PATH either way: $($parts -join ';')"
    }
}

# The per-user skill link of a version is Jig's own: removed as a link, and the
# skill it names is left; a link to somewhere else is the person's.
function Test-UninstallRemovesALinkIntoAVersionsSkill {
    $profileDir = New-JigTempDir -Prefix 'skilllink'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $root = Join-Path $env:USERPROFILE '.local\share\jig'
        $skill = Join-Path $root 'versions\0.52.0\skills\jig-pr-review'
        $elsewhere = Join-Path $env:USERPROFILE 'other\jig-pr-review'
        New-Item -ItemType Directory -Force -Path $skill, $elsewhere | Out-Null
        Set-Content -LiteralPath (Join-Path $skill 'SKILL.md') -Value 'jig'
        $ours = Join-Path $env:USERPROFILE '.claude\skills\jig-pr-review'
        $theirs = Join-Path $env:USERPROFILE '.agents\skills\jig-pr-review'
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ours), (Split-Path -Parent $theirs) | Out-Null

        $made = $false
        foreach ($kind in @('SymbolicLink', 'Junction')) {
            try {
                New-Item -ItemType $kind -Path $ours -Value $skill -ErrorAction Stop | Out-Null
                New-Item -ItemType $kind -Path $theirs -Value $elsewhere -ErrorAction Stop | Out-Null
                $made = $true
                break
            }
            catch {
                # A link is removed as a link: Delete() never follows it.
                $leftover = Get-Item -LiteralPath $ours -Force -ErrorAction SilentlyContinue
                if ($leftover) { $leftover.Delete() }
            }
        }
        if (-not $made) {
            Skip-JigTest 'neither a symbolic link nor a junction can be made here'
        }

        $before = Get-Item -LiteralPath $ours -Force
        $seen = "$($before.LinkType) -> $($before.Target)"
        Uninstall-JigGlobalSkill -InstallDir $root

        Assert-JigTrue (-not (Test-Path -LiteralPath $ours)) "a link into a version's skill must be removed (link: $seen; root: $root)"
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $skill 'SKILL.md')) 'the skill the link names must not be touched'
        Assert-JigTrue (Test-Path -LiteralPath $theirs) 'a link to somewhere else must be left in place'
    }
}

# Test-JigSameDirectory compares by 8.3 short paths: one directory spelled
# two ways is one, two directories are two, a missing one is none.
function Test-SameDirectoryComparesShortPaths {
    $dir = New-JigTempDir -Prefix 'same-directory-long-name'
    $other = New-JigTempDir -Prefix 'other'
    Assert-JigTrue (Test-JigSameDirectory $dir $dir.ToUpperInvariant()) 'one directory in another case is the same'
    Assert-JigTrue (-not (Test-JigSameDirectory $dir $other)) 'two directories are not the same'
    Assert-JigTrue (-not (Test-JigSameDirectory $dir (Join-Path $dir 'missing'))) 'a missing directory is never the same'
    $short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($dir).ShortPath
    if ($short -ieq $dir) {
        Skip-JigTest 'this volume makes no 8.3 names'
    }
    Assert-JigTrue (Test-JigSameDirectory $dir $short) 'the 8.3 spelling names the same directory'
}

# -Uninstall removes a version's PATH entry spelled through another form of
# the profile path (8.3 names on a CI runner), not only the USERPROFILE one.
function Test-UninstallRemovesAnEntrySpelledAnotherWay {
    $profileDir = New-JigTempDir -Prefix 'uninstall-spelling'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $root = Join-Path $env:USERPROFILE '.local\share\jig'
        $scripts = Join-Path $root 'versions\0.52.0\scripts'
        New-Item -ItemType Directory -Force -Path $scripts | Out-Null
        $shortRoot = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($root).ShortPath
        if ($shortRoot -ieq $root) {
            Skip-JigTest 'this volume makes no 8.3 names'
        }
        $entry = Join-Path $shortRoot 'versions\0.52.0\scripts'
        Set-JigTestUserPath -Parts @('C:\jig-test-a', $entry, 'C:\jig-test-b')

        Uninstall-JigFramework -GitExe $null | Out-Null

        $parts = @(Get-JigUserPathParts)
        Assert-JigEqual 'C:\jig-test-a;C:\jig-test-b' ($parts -join ';') "the entry in its other spelling must be removed: $($parts -join ';')"
    }
}

# Where links cannot be made now, a jig link left in the bin directory from
# a time they could names an older version; it goes, a link elsewhere stays.
function Test-StaleBinLinkGoesWhereNoLinkIsMade {
    $profileDir = New-JigTempDir -Prefix 'stale-link'
    Invoke-JigInProfile -ProfileDir $profileDir -Body {
        $root = Join-Path $env:USERPROFILE '.local\share\jig'
        $oldScripts = Join-Path $root 'versions\0.0.1\scripts'
        $newScripts = Join-Path $root 'versions\0.0.2\scripts'
        $binDir = Join-Path $env:USERPROFILE '.local\bin'
        $other = Join-Path $env:USERPROFILE 'other'
        New-Item -ItemType Directory -Force -Path $oldScripts, $newScripts, $binDir, $other | Out-Null
        Set-Content -LiteralPath (Join-Path $oldScripts 'jig') -Value 'old'
        Set-Content -LiteralPath (Join-Path $other 'jig') -Value 'other'
        $binJig = Join-Path $binDir 'jig'
        try {
            New-Item -ItemType SymbolicLink -Path $binJig -Value (Join-Path $oldScripts 'jig') -ErrorAction Stop | Out-Null
        }
        catch {
            Skip-JigTest 'no symbolic link to a file can be made here'
        }

        $before = Get-Item -LiteralPath $binJig -Force
        $seen = "$($before.LinkType) -> $($before.Target)"
        Remove-JigStaleBinLink -Dir $newScripts

        Assert-JigTrue ($null -eq (Get-Item -LiteralPath $binJig -Force -ErrorAction SilentlyContinue)) `
            "the link to an older version must be removed (link: $seen; root: $root)"
        Assert-JigTrue (Test-Path -LiteralPath (Join-Path $oldScripts 'jig')) 'the file the link named must stay'

        New-Item -ItemType SymbolicLink -Path $binJig -Value (Join-Path $other 'jig') -ErrorAction Stop | Out-Null
        Remove-JigStaleBinLink -Dir $newScripts
        Assert-JigTrue ($null -ne (Get-Item -LiteralPath $binJig -Force -ErrorAction SilentlyContinue)) `
            'a link that is not into the install root must stay'
    }
}

function Test-MissingGitFails {
    # Stripping $env:Path alone does not reach the REQ-7 branch on
    # windows-latest: Find-JigGitCommand also falls back to
    # HKLM/HKCU:\SOFTWARE\GitForWindows, which the runner's own Git for
    # Windows install sets regardless of PATH. Instead, Find-JigGitCommand
    # is redefined for the duration of this test, which is only visible to
    # an in-process call -- Invoke-JigInstaller's child `powershell.exe
    # -File` processes each dot-source install.ps1 fresh and would never
    # see it.
    #
    # The override is written with an explicit `script:` scope, not a bare
    # `function Find-JigGitCommand { ... }`: a function defined without a
    # scope modifier *inside* another function's body (this one) is created
    # in that function's own local scope by default, same rule as
    # variables. Install-Jig, though, was dot-sourced at this file's own
    # top level (see the header comment above), so its own lookup of
    # Find-JigGitCommand walks up through *script* scope, never through
    # Test-MissingGitFails's local scope -- a bare override here would
    # therefore silently do nothing and this test would pass for the wrong
    # reason (or not fail at all). `${function:script:Name}` reads and
    # writes that same script-scope slot explicitly, matching where
    # Install-Jig actually looks.
    #
    # An in-process call only works because install.ps1's `exit` is itself
    # disabled by $env:JIG_INSTALL_NO_MAIN (see the header comment on the
    # dot-source above): without that, a failing Install-Jig would tear
    # down this whole test process instead of failing one scenario.
    # Install-Jig's own messages all go through Write-Host (the Information
    # stream, 6, not the success stream), so `*>&1` merges every stream into
    # one capture, and the loop below separates the returned exit code (an
    # [int], from the success stream) from the printed text (InformationRecord
    # entries, one per Write-Host call).
    $originalFindGit = ${function:Find-JigGitCommand}
    ${function:script:Find-JigGitCommand} = { return $null }

    $prevNoMain = $env:JIG_INSTALL_NO_MAIN
    $env:JIG_INSTALL_NO_MAIN = '1'
    $raw = $null
    try {
        $raw = Install-Jig -NoGitInstall -Yes -NoInit *>&1
    }
    finally {
        if ($null -eq $prevNoMain) { Remove-Item Env:\JIG_INSTALL_NO_MAIN -ErrorAction SilentlyContinue }
        else { $env:JIG_INSTALL_NO_MAIN = $prevNoMain }
        ${function:script:Find-JigGitCommand} = $originalFindGit
    }

    $rc = $null
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($item in $raw) {
        if ($item -is [int]) {
            $rc = $item
        }
        elseif ($item -is [System.Management.Automation.InformationRecord]) {
            $lines.Add([string]$item.MessageData)
        }
        else {
            $lines.Add([string]$item)
        }
    }
    $text = $lines -join "`n"

    Assert-JigEqual 1 $rc "install with no Git and -NoGitInstall should fail:`n$text"
    Assert-JigContains $text 'gitforwindows.org' 'the failure message should point at gitforwindows.org'
}

function Test-FindGitReturnsOneStringWithSeveralOnPath {
    # Git for Windows can put git.exe on PATH more than once (bin\, cmd\,
    # mingw64\bin\ -- the windows-latest runner does), and Get-Command then
    # returns all of them. Every caller binds the result to a [string]
    # parameter, so an array broke the whole install. Two fake git.cmd files
    # stand for the real ones: .CMD is in PATHEXT, so Get-Command counts them
    # as applications, and nothing here runs them.
    $first = New-JigTempDir -Prefix 'git-first'
    $second = New-JigTempDir -Prefix 'git-second'
    foreach ($dir in $first, $second) {
        [System.IO.File]::WriteAllText((Join-Path $dir 'git.cmd'), "@exit /b 0`r`n")
    }
    $originalPath = $env:Path
    $env:Path = "$first;$second"
    try {
        $found = Find-JigGitCommand
    }
    finally {
        $env:Path = $originalPath
    }
    Assert-JigTrue ($found -is [string]) "Find-JigGitCommand must return one string, got: $($found | Out-String)"
    Assert-JigEqual (Join-Path $first 'git.cmd') $found 'the first git on PATH should win'
}

# --- unreleased Jig and the first project --------------------------------------
#
# adr-20261106-copy-mode-projects-take-released-code-only: `jig init` refuses
# a source that is not a release unless --unreleased names it, and `-Ref main`
# installs exactly such a source. The installer says so before the folder
# question and passes --unreleased only after a typed yes. The fixture remote
# is a release tag, so the scenarios above walk the released path; these walk
# the other one with the installed jig's version overridden in-process, the way
# Test-MissingGitFails overrides Find-JigGitCommand (see the scope note there).

# Invoke-JigInProcess <scriptblock> -- runs the block with $env:JIG_INSTALL_NO_MAIN
# set, so Install-Jig returns its exit code instead of calling `exit`, and
# returns @{ ExitCode; Output } from what it returned and wrote.
function Invoke-JigInProcess {
    param([Parameter(Mandatory)][scriptblock]$Block)
    $prevNoMain = $env:JIG_INSTALL_NO_MAIN
    $env:JIG_INSTALL_NO_MAIN = '1'
    try {
        $raw = & $Block *>&1
    }
    finally {
        if ($null -eq $prevNoMain) { Remove-Item Env:\JIG_INSTALL_NO_MAIN -ErrorAction SilentlyContinue }
        else { $env:JIG_INSTALL_NO_MAIN = $prevNoMain }
    }
    $rc = $null
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($item in $raw) {
        if ($item -is [int]) { $rc = $item }
        elseif ($item -is [System.Management.Automation.InformationRecord]) { $lines.Add([string]$item.MessageData) }
        else { $lines.Add([string]$item) }
    }
    return [PSCustomObject]@{ ExitCode = $rc; Output = ($lines -join "`n") }
}

# The check is only as good as the reading of the real `jig version`: a run or
# a parse that came back empty would switch it off with every test green. The
# fixture is a release tag, so the installed jig names the plain number.
function Test-InstalledVersionIsReadFromTheInstalledJig {
    $gitExe = Find-JigGitCommand
    if (-not $gitExe) { Skip-JigTest 'git is not on PATH' }
    $bashExe = Find-JigBash -GitExe $gitExe
    if (-not $bashExe) { Skip-JigTest 'Git Bash was not found' }
    $jigScript = Join-Path (Get-JigDefaultScriptsDir) 'jig'
    if (-not (Test-Path -LiteralPath $jigScript)) {
        Skip-JigTest 'no installed jig (an earlier scenario must have failed)'
    }
    $version = Get-JigInstalledVersion -BashExe $bashExe -JigScriptPath $jigScript
    Assert-JigEqual (Get-JigVersion) $version 'the installed jig at a release tag should report its plain version'
    Assert-JigTrue (-not (Test-JigUnreleasedVersion -Version $version)) 'a release must not be read as unreleased'
}

function Test-UnreleasedVersionIsTheOneWithABuildPart {
    Assert-JigTrue (-not (Test-JigUnreleasedVersion -Version '0.41.0')) 'a plain number is a release'
    Assert-JigTrue (Test-JigUnreleasedVersion -Version '0.41.0+abc1234') 'X.Y.Z+<sha> is unreleased'
    Assert-JigTrue (Test-JigUnreleasedVersion -Version '0.41.0+unknown') 'X.Y.Z+unknown is unreleased'
    Assert-JigTrue (-not (Test-JigUnreleasedVersion -Version $null)) 'no version at all asks nothing'
    Assert-JigTrue (-not (Test-JigUnreleasedVersion -Version '')) 'an empty version asks nothing'
}

# The question defaults to no, and -Yes takes that default without asking.
function Test-UnreleasedConsentDefaultsToNo {
    $script:UnreleasedAnswers = New-Object System.Collections.ArrayList
    $script:UnreleasedPrompts = New-Object System.Collections.ArrayList
    $savedReadHost = ${function:script:Read-Host}
    try {
        ${function:script:Read-Host} = {
            param([string]$Prompt)
            [void]$script:UnreleasedPrompts.Add($Prompt)
            $next = $script:UnreleasedAnswers[0]
            $script:UnreleasedAnswers.RemoveAt(0)
            return $next
        }

        $text = Get-JigHostText {
            $script:UnreleasedResult = Confirm-JigUnreleasedProject -Version '0.41.0+abc1234' -Ref 'main' `
                -InstallDir 'C:\Users\t\.local\share\jig' -Yes $true
        }
        Assert-JigTrue ($script:UnreleasedResult -eq $false) '-Yes must not be consent to unreleased Jig'
        Assert-JigEqual 0 $script:UnreleasedPrompts.Count '-Yes must not ask'
        Assert-JigContains $text 'development channel (main, 0.41.0+abc1234)' 'the notice must name the ref and the version'
        Assert-JigContains $text "on purpose:`n    jig init --unreleased`n" 'the notice must name the way to take it on purpose, on a line of its own'
        Assert-JigContains $text "release first:`n    git -C `"C:\Users\t\.local\share\jig`" checkout v0.41.0" 'the way back must be the release tag of the version, in the install folder, on a line of its own'
        Assert-JigTrue ($text -notlike '*without -Ref*') 'a repeat run without -Ref stays on the branch, so it must not be the advice'

        [void]$script:UnreleasedAnswers.Add('')
        Get-JigHostText { $script:UnreleasedResult = Confirm-JigUnreleasedProject -Version '0.41.0+abc1234' -Ref 'main' -Yes $false } | Out-Null
        Assert-JigTrue ($script:UnreleasedResult -eq $false) 'an empty answer must be no'
        Assert-JigContains $script:UnreleasedPrompts[0] '[y/N]' 'the prompt must show no as the default'

        [void]$script:UnreleasedAnswers.Add('y')
        Get-JigHostText { $script:UnreleasedResult = Confirm-JigUnreleasedProject -Version '0.41.0+abc1234' -Ref 'main' -Yes $false } | Out-Null
        Assert-JigTrue ($script:UnreleasedResult -eq $true) 'a typed y must be consent'
    }
    finally {
        # Put back what answered before. Where that was the cmdlet itself, a
        # script-scope function still shadows it, so it is made to hand every
        # call straight to the cmdlet: removing a function from another scope
        # is a question of PowerShell's scope rules this test need not depend on.
        if ($savedReadHost) { ${function:script:Read-Host} = $savedReadHost }
        else { ${function:script:Read-Host} = { Microsoft.PowerShell.Utility\Read-Host @args } }
    }
}

# With consent, and only with it, `jig init` gets --unreleased. The project is
# an existing repository, so no commit is made and jig init itself is replaced:
# what is checked is the arguments it is handed.
function Test-UnreleasedInitArgsCarryTheFlag {
    $gitExe = Find-JigGitCommand
    if (-not $gitExe) { Skip-JigTest 'git is not on PATH' }

    $script:InitArgsSeen = New-Object System.Collections.ArrayList
    $savedInvoke = ${function:script:Invoke-JigCommand}
    try {
        ${function:script:Invoke-JigCommand} = {
            param([string]$BashExe, [string]$JigScriptPath, [string]$WorkingDirectory, [string[]]$JigArgs = @())
            [void]$script:InitArgsSeen.Add(($JigArgs -join ' '))
            return [PSCustomObject]@{ Output = @(); ExitCode = 0 }
        }
        foreach ($unreleased in $true, $false) {
            $projectDir = New-JigTempDir -Prefix 'unreleased-args'
            & git -C $projectDir init -q -b main
            & git -C $projectDir config user.name t
            & git -C $projectDir config user.email t@example.com
            Get-JigHostText {
                Initialize-JigProject -Project $projectDir -Yes $true -Unreleased $unreleased `
                    -GitExe $gitExe -BashExe 'not-run' -JigScriptPath 'not-run' | Out-Null
            } | Out-Null
        }
    }
    finally {
        ${function:script:Invoke-JigCommand} = $savedInvoke
    }
    Assert-JigEqual 2 $script:InitArgsSeen.Count 'jig init should run once per project'
    Assert-JigContains $script:InitArgsSeen[0] '--unreleased' 'consent must pass --unreleased to jig init'
    Assert-JigTrue ($script:InitArgsSeen[1] -notlike '*--unreleased*') `
        "without consent --unreleased must not be passed, got: $($script:InitArgsSeen[1])"
}

# The whole run, as `-Ref main -Yes -Project <dir>` meets it: told up front,
# the project skipped before anything is made in its folder, and the run a
# success -- not a failed `jig init` at the end.
#
# Install-JigFramework is replaced by the checkout the scenarios above already
# installed. An in-process Install-Jig needs $env:JIG_INSTALL_NO_MAIN=1 (or
# its `exit` ends this process), and bash inherits that variable: install.sh
# then honours its own guard of the same name, defines its functions, runs
# nothing and prints no summary line. Step 5 is covered by the child-process
# scenarios; this one is about step 6.
function Test-UnreleasedInstallSkipsTheProjectUnderYes {
    $jigScript = Join-Path (Get-JigDefaultScriptsDir) 'jig'
    if (-not (Test-Path -LiteralPath $jigScript)) {
        Skip-JigTest 'no installed jig (an earlier scenario must have failed)'
    }
    $projectDir = Join-Path (New-JigTempDir -Prefix 'unreleased-run') 'project'
    $savedVersion = ${function:script:Get-JigInstalledVersion}
    $savedFramework = ${function:script:Install-JigFramework}
    $script:InstalledJigScript = $jigScript
    try {
        ${function:script:Get-JigInstalledVersion} = { param($BashExe, $JigScriptPath) return '0.41.0+abc1234' }
        ${function:script:Install-JigFramework} = {
            param($BashExe, $InstallShPath, $Ref, $Repository)
            return [PSCustomObject]@{ JigScript = $script:InstalledJigScript; Ref = 'main' }
        }
        $result = Invoke-JigInProcess {
            Install-Jig -Yes -Project $projectDir -GitName t -GitEmail t@example.com `
                -InstallSh $script:InstallShPath -Repository $script:RemoteDir
        }
    }
    finally {
        ${function:script:Get-JigInstalledVersion} = $savedVersion
        ${function:script:Install-JigFramework} = $savedFramework
    }
    Assert-JigEqual 0 $result.ExitCode "the install itself should succeed:`n$($result.Output)"
    Assert-JigContains $result.Output 'development channel (main, 0.41.0+abc1234)' 'the run must say the Jig is not a release'
    Assert-JigContains $result.Output 'skipped: no project was set up from unreleased Jig' 'the run must say the project was skipped'
    Assert-JigContains $result.Output "git repository:`n        jig init --unreleased" 'the skip must set the command on a line of its own, under its sentence'
    Assert-JigTrue (-not (Test-Path -LiteralPath $projectDir)) 'nothing may be created for a skipped project'
    Assert-JigTrue ($result.Output -notlike '*jig init failed*') 'jig init must not be run and fail'
}

# --- the Node runtime step -----------------------------------------------------
#
# Every scenario above runs with a fake node.cmd (v24.15.0) first on PATH and
# JIG_NODE_MIRROR at a local mirror of the runner's real node.exe (a folder
# that does not exist where there is none), so nothing here reaches the
# network. A whole install refreshes PATH from the registry first, which drops
# the fake: where the machine's own Node is older than Jig's floor, the step
# places the runtime from that mirror, as a real install on such a machine
# does from nodejs.org. The tests below put an older fake first and a mirror
# of their own, so that the runtime is really unpacked and run.

# New-JigFakeNode <version> -- a folder holding a node.cmd that answers
# --version with v<version> and fails at anything else; returns the folder.
function New-JigFakeNode {
    param([Parameter(Mandatory)][string]$Version, [string]$Prefix = 'fakenode')
    $dir = New-JigTempDir -Prefix $Prefix
    $lines = @(
        '@echo off',
        ('if "%~1"=="--version" echo v' + $Version + '& exit /b 0'),
        'exit /b 1'
    )
    [System.IO.File]::WriteAllText((Join-Path $dir 'node.cmd'), (($lines -join "`r`n") + "`r`n"))
    return $dir
}

# Use-JigPathFirst <dir> -- puts <dir> first on this process's PATH; returns
# the PATH to put back.
function Use-JigPathFirst {
    param([Parameter(Mandatory)][string]$Dir)
    $saved = $env:Path
    $env:Path = "$Dir;$saved"
    return $saved
}

# Get-JigRealNodeExe -- the runner's own node.exe ($null when there is none).
function Get-JigRealNodeExe {
    $found = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { return $found.Source }
    return $null
}

# Get-JigNodeMirror -- a folder laid out like nodejs.org/dist whose
# latest-v24.x holds the zip of a copy of the runner's real node.exe, named by
# its own version, and the SHASUMS256.txt that lists it. Built once per run.
# Returns { Dir; Version; Platform; ZipName; Sha256 }, or $null where this
# machine has no node.exe or no Node build.
function Get-JigNodeMirror {
    if ($script:NodeMirrorBuilt) { return $script:NodeMirror }
    $script:NodeMirrorBuilt = $true
    $script:NodeMirror = $null
    $exe = Get-JigRealNodeExe
    if (-not $exe) { return $null }
    $version = Get-JigNodeVersionOf -Node $exe
    if (-not $version) { return $null }
    $platform = (Get-JigNodePlatform -Arch $env:PROCESSOR_ARCHITECTURE -Arch6432 $env:PROCESSOR_ARCHITEW6432).Platform
    if (-not $platform) { return $null }
    $dir = New-JigTempDir -Prefix 'nodemirror'
    $build = Join-Path $dir 'build'
    $top = Join-Path $build "node-v$version-$platform"
    New-Item -ItemType Directory -Path $top -Force | Out-Null
    Copy-Item -LiteralPath $exe -Destination (Join-Path $top 'node.exe')
    $feed = Join-Path $dir 'latest-v24.x'
    New-Item -ItemType Directory -Path $feed -Force | Out-Null
    $zipName = "node-v$version-$platform.zip"
    $zip = Join-Path $feed $zipName
    Compress-Archive -LiteralPath $top -DestinationPath $zip
    Remove-Item -Recurse -Force -LiteralPath $build
    $sha = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    $decoy = ('0' * 64)
    Set-Content -LiteralPath (Join-Path $feed 'SHASUMS256.txt') -Encoding ASCII -Value @(
        "$decoy  node-v$version-aix-ppc64.tar.gz",
        "$sha  $zipName"
    )
    $script:NodeMirror = [PSCustomObject]@{
        Dir = $dir; Version = $version; Platform = $platform; ZipName = $zipName; Sha256 = $sha
    }
    return $script:NodeMirror
}

# Invoke-JigNodeStep -InstallDir <root> -Mirror <dir> -- Install-JigNodeRuntime
# with JIG_NODE_MIRROR at <mirror>, what it wrote, and what it threw.
function Invoke-JigNodeStep {
    param([Parameter(Mandatory)][string]$InstallDir, [Parameter(Mandatory)][string]$Mirror)
    $saved = $env:JIG_NODE_MIRROR
    $env:JIG_NODE_MIRROR = $Mirror
    $thrown = $null
    $text = ''
    try {
        $text = Get-JigHostText { Install-JigNodeRuntime -InstallDir $InstallDir }
    }
    catch {
        $thrown = $_.Exception.Message
    }
    finally {
        $env:JIG_NODE_MIRROR = $saved
    }
    return [PSCustomObject]@{ Output = $text; Error = $thrown }
}

function Assert-JigNoNodeStaging {
    param([Parameter(Mandatory)][string]$InstallDir)
    $left = @(Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like '.runtime.new-*' })
    Assert-JigEqual 0 $left.Count 'the staging folder of the Node step must be removed'
}

function Test-NodeThresholdIsTheLaunchers {
    # The lists of next/ts/test/launcher.test.ts and tests/install.t.sh.
    foreach ($old in @('18.20.0', '20.11.0', '22.0.0', '22.17.9', '23.0.0', '23.5.9', 'v22.17.9', '22.18.0', '22.99.0', '23.6.0', '24.0.0', '24.14.9', '25.0.0', '25.6.9', 'v24.14.9', '22', 'abc', '22.x.1', '')) {
        Assert-JigTrue (-not (Test-JigNodeNewEnough -Version $old)) "$old is too old"
    }
    foreach ($fine in @('24.15.0', '24.99.0', '25.7.0', '26.0.0', '26.9.0', 'v24.15.0')) {
        Assert-JigTrue (Test-JigNodeNewEnough -Version $fine) "$fine is new enough"
    }
}

function Test-NodePlatformNamesWhatNodePublishes {
    Assert-JigEqual 'win-x64' (Get-JigNodePlatform -Arch 'AMD64').Platform 'AMD64'
    Assert-JigEqual 'win-arm64' (Get-JigNodePlatform -Arch 'ARM64').Platform 'ARM64'
    $x86 = Get-JigNodePlatform -Arch 'x86'
    Assert-JigTrue ($null -eq $x86.Platform) 'x86 has no build'
    Assert-JigEqual 'Node publishes no build for 32-bit Windows' $x86.Reason 'why x86 has none'
    $wow = Get-JigNodePlatform -Arch 'x86' -Arch6432 'AMD64'
    Assert-JigEqual 'win-x64' $wow.Platform 'a 32-bit PowerShell on 64-bit Windows'
    $other = Get-JigNodePlatform -Arch 'IA64'
    Assert-JigTrue ($null -eq $other.Platform) 'an unknown architecture has no build'
}

function Test-NodeSumPickTakesTheZipOfThePlatform {
    $a = ('a' * 64)
    $b = ('b' * 64)
    $lines = @(
        "$a  node-v24.12.0-win-arm64.zip",
        "$a  node-v24.12.0-win-x64.7z",
        "$b  node-v24.12.0-win-x64.zip",
        "$a  node-v24.11.0-win-x64.zip",
        'bad  node-v24.13.0-win-x64.zip'
    )
    $pick = Select-JigNodeSum -Lines $lines -Platform 'win-x64'
    Assert-JigEqual '24.12.0' $pick.Version 'the version'
    Assert-JigEqual $b $pick.Sha256 'the sha'
    Assert-JigEqual $a (Select-JigNodeSum -Lines $lines -Platform 'win-arm64').Sha256 'the other platform'
    Assert-JigTrue ($null -eq (Select-JigNodeSum -Lines $lines -Platform 'linux-x64')) 'no line for a platform'
}

function Test-NodeVersionOfReadsWhatNodeAnswers {
    $dir = New-JigFakeNode -Version '21.7.3'
    Assert-JigEqual '21.7.3' (Get-JigNodeVersionOf -Node (Join-Path $dir 'node.cmd')) 'a node that answers'
    Assert-JigTrue ($null -eq (Get-JigNodeVersionOf -Node (Join-Path $dir 'no-such-node.exe'))) 'a node that is not there'
}

function Test-NodeRuntimeStaysOutWhenTheSystemNodeIsNewEnough {
    $root = New-JigTempDir -Prefix 'nodesys'
    $result = Invoke-JigNodeStep -InstallDir $root -Mirror (Join-Path $script:TestTmp 'no-mirror-at-all')
    Assert-JigTrue ($null -eq $result.Error) "nothing may fail: $($result.Error)"
    Assert-JigContains $result.Output 'found: node v24.15.0' 'the system Node is named'
    Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $root 'runtime'))) 'no runtime is placed'
}

function Test-NodeRuntimeIsPlacedFromTheMirror {
    $mirror = Get-JigNodeMirror
    if (-not $mirror) { Skip-JigTest 'no node.exe on this machine to build a mirror from' }
    $root = New-JigTempDir -Prefix 'nodeplace'
    $old = New-JigFakeNode -Version '20.0.0'
    $savedPath = Use-JigPathFirst $old
    try {
        $result = Invoke-JigNodeStep -InstallDir $root -Mirror $mirror.Dir
    }
    finally {
        $env:Path = $savedPath
    }
    Assert-JigTrue ($null -eq $result.Error) "the step must not fail: $($result.Error)"
    Assert-JigContains $result.Output "placed: Node v$($mirror.Version) in $(Join-Path $root 'runtime')" 'the result line'
    Assert-JigTrue (Test-Path -LiteralPath (Join-Path $root 'runtime\node.exe')) 'node.exe is directly under runtime'
    Assert-JigEqual "$($mirror.ZipName) $($mirror.Sha256)" ((Get-Content -LiteralPath (Join-Path $root 'runtime\.jig-runtime') -Raw).Trim()) `
        'the marker names the archive and its SHA256'
    Assert-JigNoNodeStaging -InstallDir $root

    # A runtime that works is kept and not fetched again: the mirror is gone.
    # (Only when the runner's own Node passes the threshold, else it would not.)
    if (Test-JigNodeNewEnough -Version $mirror.Version) {
        $savedPath = Use-JigPathFirst $old
        try {
            $again = Invoke-JigNodeStep -InstallDir $root -Mirror (Join-Path $script:TestTmp 'no-mirror-at-all')
        }
        finally {
            $env:Path = $savedPath
        }
        Assert-JigContains $again.Output 'kept: ' 'a good runtime is kept'
        Assert-JigTrue ($again.Output -notlike '*Node was not placed*') 'and nothing is said against it'
    }
}

# -RuntimeOnly: what scripts/lib/globalskill.sh of a release runs when 0.51.2's
# `jig self-update` has moved its single checkout at the root to that release
# in place (machine-upgrade-0512). Only the Node step, on the root that is
# there; no Git step, no install.sh, no PATH change, no versions\.
function Test-RuntimeOnlyPlacesNodeInTheRootAndNothingElse {
    $mirror = Get-JigNodeMirror
    if (-not $mirror) { Skip-JigTest 'no node.exe on this machine to build a mirror from' }
    $profileDir = New-JigTempDir -Prefix 'runtimeonly'
    $root = Join-Path $profileDir '.local\share\jig'
    $old = New-JigFakeNode -Version '20.0.0'
    $savedProfile = $env:USERPROFILE
    $savedMirror = $env:JIG_NODE_MIRROR
    $savedUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $prevNoMain = $env:JIG_INSTALL_NO_MAIN
    $env:JIG_INSTALL_NO_MAIN = '1'
    $env:USERPROFILE = $profileDir
    $env:JIG_NODE_MIRROR = $mirror.Dir
    $savedPath = Use-JigPathFirst $old
    try {
        $missing = Install-Jig -RuntimeOnly *>&1 | Where-Object { $_ -is [int] }
        Assert-JigEqual 1 $missing 'a root that is not there is refused'
        Assert-JigTrue (-not (Test-Path -LiteralPath $root)) 'and is not made'
        New-Item -ItemType Directory -Path $root -Force | Out-Null
        $raw = Install-Jig -RuntimeOnly *>&1
    }
    finally {
        $env:Path = $savedPath
        $env:USERPROFILE = $savedProfile
        $env:JIG_NODE_MIRROR = $savedMirror
        if ($null -eq $prevNoMain) { Remove-Item Env:\JIG_INSTALL_NO_MAIN -ErrorAction SilentlyContinue }
        else { $env:JIG_INSTALL_NO_MAIN = $prevNoMain }
    }
    $rc = $raw | Where-Object { $_ -is [int] }
    $text = ($raw | Where-Object { $_ -isnot [int] } | ForEach-Object { "$_" }) -join "`n"
    Assert-JigEqual 0 $rc "the run succeeds: $text"
    Assert-JigContains $text "placed: Node v$($mirror.Version) in $(Join-Path $root 'runtime')" 'Node is placed in the root'
    Assert-JigTrue (Test-Path -LiteralPath (Join-Path $root 'runtime\node.exe')) 'runtime\node.exe'
    Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $root 'versions'))) 'no versions\ is made'
    Assert-JigEqual $savedUserPath ([Environment]::GetEnvironmentVariable('Path', 'User')) 'the user PATH is not touched'
    Assert-JigNoNodeStaging -InstallDir $root
}

function Test-NodeRuntimeThatDoesNotMatchItsShaStopsTheRun {
    $mirror = Get-JigNodeMirror
    if (-not $mirror) { Skip-JigTest 'no node.exe on this machine to build a mirror from' }
    $bad = New-JigTempDir -Prefix 'nodebad'
    $feed = Join-Path $bad 'latest-v24.x'
    New-Item -ItemType Directory -Path $feed -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $mirror.Dir "latest-v24.x\$($mirror.ZipName)") -Destination $feed
    Set-Content -LiteralPath (Join-Path $feed 'SHASUMS256.txt') -Encoding ASCII -Value "$('b' * 64)  $($mirror.ZipName)"
    $root = New-JigTempDir -Prefix 'nodesha'
    $old = New-JigFakeNode -Version '20.0.0'
    $savedPath = Use-JigPathFirst $old
    try {
        $result = Invoke-JigNodeStep -InstallDir $root -Mirror $bad
    }
    finally {
        $env:Path = $savedPath
    }
    Assert-JigTrue ($null -ne $result.Error) 'a download that does not match its SHA256 must throw'
    Assert-JigContains $result.Error 'does not match its SHA256' 'and say why'
    Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $root 'runtime'))) 'no runtime is left'
    Assert-JigNoNodeStaging -InstallDir $root
}

function Test-NodeRuntimeWithoutALineForThePlatformWarns {
    $root = New-JigTempDir -Prefix 'nodenoline'
    $mirror = New-JigTempDir -Prefix 'nodenolinemirror'
    $feed = Join-Path $mirror 'latest-v24.x'
    New-Item -ItemType Directory -Path $feed -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $feed 'SHASUMS256.txt') -Encoding ASCII -Value "$('a' * 64)  node-v24.0.0-aix-ppc64.tar.gz"
    $old = New-JigFakeNode -Version '20.0.0'
    $savedPath = Use-JigPathFirst $old
    try {
        $result = Invoke-JigNodeStep -InstallDir $root -Mirror $mirror
    }
    finally {
        $env:Path = $savedPath
    }
    Assert-JigTrue ($null -eq $result.Error) "a missing build must not fail the run: $($result.Error)"
    Assert-JigContains $result.Output 'Node was not placed in' 'a warning'
    Assert-JigContains $result.Output "the system's Node is v20.0.0, older than 24.15 (25.7 on the 25 line)" 'what the system has'
    Assert-JigTrue (-not (Test-Path -LiteralPath (Join-Path $root 'runtime'))) 'nothing is placed'
    Assert-JigNoNodeStaging -InstallDir $root
}

function Test-UninstallRemovesTheCompileCacheOnlyWhenItHoldsNodesFoldersAlone {
    $root = New-JigTempDir -Prefix 'cacheunin'
    $cache = Join-Path $root 'cache'
    New-Item -ItemType Directory -Path (Join-Path $cache 'v24.0.0-x64-0a1b2c3d-0') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $cache 'v24.0.0-x64-0a1b2c3d-0\5e6f7a8b') -Value 'x'
    $null = Get-JigHostText { Remove-JigCompileCache -InstallDir $root }
    Assert-JigTrue (-not (Test-Path -LiteralPath $cache)) 'the compile cache is removed'

    New-Item -ItemType Directory -Path $cache -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $cache 'notes.txt') -Value 'mine'
    $text = Get-JigHostText { Remove-JigCompileCache -InstallDir $root }
    Assert-JigTrue (Test-Path -LiteralPath (Join-Path $cache 'notes.txt')) 'a folder with a file of its own stays'
    Assert-JigContains $text 'left in place' 'and is said to'
}

function Test-UninstallRemovesTheRuntimeOnlyWhenItCarriesTheMarker {
    $root = New-JigTempDir -Prefix 'nodeunin'
    $marked = Join-Path $root 'runtime'
    New-Item -ItemType Directory -Path $marked -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $marked 'node.exe') -Value 'x'
    Set-Content -LiteralPath (Join-Path $marked '.jig-runtime') -Value 'node-v24.0.0-win-x64.zip abc'
    $null = Get-JigHostText { Remove-JigNodeRuntime -InstallDir $root }
    Assert-JigTrue (-not (Test-Path -LiteralPath $marked)) 'a runtime with the marker is removed'

    $plain = Join-Path $root 'runtime'
    New-Item -ItemType Directory -Path $plain -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $plain 'node.exe') -Value 'mine'
    $text = Get-JigHostText { Remove-JigNodeRuntime -InstallDir $root }
    Assert-JigTrue (Test-Path -LiteralPath (Join-Path $plain 'node.exe')) 'a runtime without the marker stays'
    Assert-JigContains $text 'left in place' 'and is said to'

    # The whole -Uninstall: the root that holds it stays too.
    $profileDir = New-JigTempDir -Prefix 'nodeuninprofile'
    $installDir = Join-Path $profileDir '.local\share\jig'
    $mine = Join-Path $installDir 'runtime'
    New-Item -ItemType Directory -Path $mine -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $mine 'node.exe') -Value 'mine'
    $savedProfile = $env:USERPROFILE
    $env:USERPROFILE = $profileDir
    try {
        $null = Get-JigHostText { Uninstall-JigFramework -GitExe $null }
    }
    finally {
        $env:USERPROFILE = $savedProfile
    }
    Assert-JigTrue (Test-Path -LiteralPath (Join-Path $mine 'node.exe')) 'an unmarked runtime survives -Uninstall'
    Assert-JigTrue (Test-Path -LiteralPath $installDir) 'and so does the root that holds it'
}

# --- run -------------------------------------------------------------------

$script:OriginalUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$script:OriginalUserProfile = $env:USERPROFILE
$script:OriginalHome = $env:HOME
$script:OriginalTerminal = $env:JIG_TERMINAL
$script:OriginalNoColor = $env:NO_COLOR
# The plain form for every scenario; the block tests switch it per test.
$env:JIG_TERMINAL = '0'

$script:TestTmp = Join-Path $env:TEMP "jig-install-test-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
New-Item -ItemType Directory -Path $script:TestTmp -Force | Out-Null
# Git Bash's own $HOME follows USERPROFILE/HOME (see header comment): both
# must move together so install.sh's $HOME/.local/... defaults, read from
# inside bash, land in the same place this test inspects from PowerShell.
$env:USERPROFILE = $script:TestTmp
$env:HOME = $script:TestTmp

# A Node that is new enough, first on PATH for the whole run, and a local
# mirror: no scenario reaches nodejs.org. Put back below with the rest.
$script:OriginalPath = $env:Path
$script:OriginalNodeMirror = $env:JIG_NODE_MIRROR

try {
    $script:NodeMirrorBuilt = $false
    $script:NodeMirror = $null
    $env:JIG_NODE_MIRROR = Join-Path $script:TestTmp 'no-node-mirror'
    # Before the fake node.cmd goes first on PATH: npm and the build need the real Node.
    $null = Get-JigBundle
    # A whole install's Node step runs after its PATH refresh (Update-JigSessionPath), which rebuilds PATH from the
    # registry: the fake below and a Node a CI step put first are gone there, and the machine's own Node is found. A
    # runner image's Node 22 is older than Jig's floor, so the step places the runtime from JIG_NODE_MIRROR, and the
    # install's `jig init` runs on it. The mirror holds the runner's real node.exe (the CI job puts the floor's first).
    $runMirror = Get-JigNodeMirror
    if ($runMirror) { $env:JIG_NODE_MIRROR = $runMirror.Dir }
    $script:SystemNodeDir = New-JigFakeNode -Version '24.15.0' -Prefix 'systemnode'
    $env:Path = "$($script:SystemNodeDir);$($env:Path)"

    $version = Get-JigVersion
    $tag = "v$version"
    $script:RemoteDir = Join-Path $script:TestTmp 'remote.git'
    New-JigTestRemote -BareDir $script:RemoteDir -Tag $tag -WithBundle
    $script:InstallShPath = Join-Path $script:RepoRoot 'install.sh'

    Invoke-JigTest 'GetJigInstalledInfoParsesAllThreeForms' { Test-GetJigInstalledInfoParsesAllThreeForms }
    Invoke-JigTest 'NodeThresholdIsTheLaunchers' { Test-NodeThresholdIsTheLaunchers }
    Invoke-JigTest 'NodePlatformNamesWhatNodePublishes' { Test-NodePlatformNamesWhatNodePublishes }
    Invoke-JigTest 'NodeSumPickTakesTheZipOfThePlatform' { Test-NodeSumPickTakesTheZipOfThePlatform }
    Invoke-JigTest 'NodeVersionOfReadsWhatNodeAnswers' { Test-NodeVersionOfReadsWhatNodeAnswers }
    Invoke-JigTest 'NodeRuntimeStaysOutWhenTheSystemNodeIsNewEnough' { Test-NodeRuntimeStaysOutWhenTheSystemNodeIsNewEnough }
    Invoke-JigTest 'NodeRuntimeIsPlacedFromTheMirror' { Test-NodeRuntimeIsPlacedFromTheMirror }
    Invoke-JigTest 'NodeRuntimeThatDoesNotMatchItsShaStopsTheRun' { Test-NodeRuntimeThatDoesNotMatchItsShaStopsTheRun }
    Invoke-JigTest 'RuntimeOnlyPlacesNodeInTheRootAndNothingElse' { Test-RuntimeOnlyPlacesNodeInTheRootAndNothingElse }
    Invoke-JigTest 'NodeRuntimeWithoutALineForThePlatformWarns' { Test-NodeRuntimeWithoutALineForThePlatformWarns }
    Invoke-JigTest 'UninstallRemovesTheRuntimeOnlyWhenItCarriesTheMarker' { Test-UninstallRemovesTheRuntimeOnlyWhenItCarriesTheMarker }
    Invoke-JigTest 'UninstallRemovesTheCompileCacheOnlyWhenItHoldsNodesFoldersAlone' { Test-UninstallRemovesTheCompileCacheOnlyWhenItHoldsNodesFoldersAlone }
    Invoke-JigTest 'FindGitReturnsOneStringWithSeveralOnPath' { Test-FindGitReturnsOneStringWithSeveralOnPath }
    Invoke-JigTest 'GitPresentFreshInstall' { Test-GitPresentFreshInstall }
    Invoke-JigTest 'RepeatRunIsIdempotent' { Test-RepeatRunIsIdempotent }
    Invoke-JigTest 'ExistingRepositoryGetsNoCommit' { Test-ExistingRepositoryGetsNoCommit }
    Invoke-JigTest 'RefusesProfileAsProject' { Test-RefusesProfileAsProject }
    Invoke-JigTest 'BlockLinesLayOutTheForm' { Test-BlockLinesLayOutTheForm }
    Invoke-JigTest 'TerminalFormFollowsTheOverrides' { Test-TerminalFormFollowsTheOverrides }
    Invoke-JigTest 'ResultKeepsItsLineOffATerminal' { Test-ResultKeepsItsLineOffATerminal }
    Invoke-JigTest 'DoctorAtATerminalIsAskedForNoColour' { Test-DoctorAtATerminalIsAskedForNoColour }
    Invoke-JigTest 'TerminalInstallSpeaksInBlocks' { Test-TerminalInstallSpeaksInBlocks }
    Invoke-JigTest 'TerminalRefusalIsAFailBlockWithItsCommands' { Test-TerminalRefusalIsAFailBlockWithItsCommands }
    Invoke-JigTest 'ProjectDirRefusalTable' { Test-ProjectDirRefusalTable }
    Invoke-JigTest 'InteractiveRefusalAsksAgainAndNeverAccepts' { Test-InteractiveRefusalAsksAgainAndNeverAccepts }
    Invoke-JigTest 'NoInitSkipsProject' { Test-NoInitSkipsProject }
    Invoke-JigTest 'InstalledVersionIsReadFromTheInstalledJig' { Test-InstalledVersionIsReadFromTheInstalledJig }
    Invoke-JigTest 'UnreleasedVersionIsTheOneWithABuildPart' { Test-UnreleasedVersionIsTheOneWithABuildPart }
    Invoke-JigTest 'UnreleasedConsentDefaultsToNo' { Test-UnreleasedConsentDefaultsToNo }
    Invoke-JigTest 'UnreleasedInitArgsCarryTheFlag' { Test-UnreleasedInitArgsCarryTheFlag }
    Invoke-JigTest 'UnreleasedInstallSkipsTheProjectUnderYes' { Test-UnreleasedInstallSkipsTheProjectUnderYes }
    Invoke-JigTest 'NoSessionHookLeavesSessionHooksOut' { Test-NoSessionHookLeavesSessionHooksOut }
    Invoke-JigTest 'UninstallRemovesPathAndCheckout' { Test-UninstallRemovesPathAndCheckout }
    Invoke-JigTest 'UninstallRemovesOnlyJigsOwnPrReviewSkill' { Test-UninstallRemovesOnlyJigsOwnPrReviewSkill }
    Invoke-JigTest 'UpdateJigPathValueReplacesTheOldEntryInPlace' { Test-UpdateJigPathValueReplacesTheOldEntryInPlace }
    Invoke-JigTest 'UpdateJigPathValueKeepsOneEntryAtTheFirstPlace' { Test-UpdateJigPathValueKeepsOneEntryAtTheFirstPlace }
    Invoke-JigTest 'UpdateJigPathValueComparesLikeWindowsDoes' { Test-UpdateJigPathValueComparesLikeWindowsDoes }
    Invoke-JigTest 'UpdateJigPathValueAppendsWhenThereIsNone' { Test-UpdateJigPathValueAppendsWhenThereIsNone }
    Invoke-JigTest 'UpdateJigPathValueLeavesOthersAlone' { Test-UpdateJigPathValueLeavesOthersAlone }
    Invoke-JigTest 'UpdateJigPathValueWithTheBinDirectory' { Test-UpdateJigPathValueWithTheBinDirectory }
    Invoke-JigTest 'GetJigRootOfScriptsEntryReadsTheRoot' { Test-GetJigRootOfScriptsEntryReadsTheRoot }
    Invoke-JigTest 'RepeatRunReplacesTheVersionOnPathInPlace' { Test-RepeatRunReplacesTheVersionOnPathInPlace }
    Invoke-JigTest 'MigrationReplacesTheSingleCheckoutOnPath' { Test-MigrationReplacesTheSingleCheckoutOnPath }
    Invoke-JigTest 'UninstallRemovesTheVersionsLayout' { Test-UninstallRemovesTheVersionsLayout }
    Invoke-JigTest 'UninstallKeepsAVersionWithChanges' { Test-UninstallKeepsAVersionWithChanges }
    Invoke-JigTest 'UninstallRemovesALinkIntoAVersionsSkill' { Test-UninstallRemovesALinkIntoAVersionsSkill }
    Invoke-JigTest 'SameDirectoryComparesShortPaths' { Test-SameDirectoryComparesShortPaths }
    Invoke-JigTest 'UninstallRemovesAnEntrySpelledAnotherWay' { Test-UninstallRemovesAnEntrySpelledAnotherWay }
    Invoke-JigTest 'StaleBinLinkGoesWhereNoLinkIsMade' { Test-StaleBinLinkGoesWhereNoLinkIsMade }
    Invoke-JigTest 'MissingGitFails' { Test-MissingGitFails }
}
finally {
    $env:Path = $script:OriginalPath
    [Environment]::SetEnvironmentVariable('JIG_NODE_MIRROR', $script:OriginalNodeMirror, 'Process')
    [Environment]::SetEnvironmentVariable('Path', $script:OriginalUserPath, 'User')
    $env:USERPROFILE = $script:OriginalUserProfile
    $env:HOME = $script:OriginalHome
    [Environment]::SetEnvironmentVariable('JIG_TERMINAL', $script:OriginalTerminal, 'Process')
    [Environment]::SetEnvironmentVariable('NO_COLOR', $script:OriginalNoColor, 'Process')
    Remove-Item -Recurse -Force -LiteralPath $script:TestTmp -ErrorAction SilentlyContinue
}

$script:TestsPassed = $script:TestsRun - $script:TestsFailed - $script:TestsSkipped
Write-Host ''
Write-Host "$script:TestsPassed passed, $script:TestsFailed failed, $script:TestsSkipped skipped"
if ($script:TestsFailed -gt 0) {
    exit 1
}
exit 0
