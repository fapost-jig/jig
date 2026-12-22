# Jig remote installer for Windows (task windows-support, design.md D1/D2).
#
# Bootstraps Git for Windows (if missing), the global `jig` framework
# checkout via install.sh, and (with consent) a first project -- for someone
# who has never used git, from one line pasted into PowerShell:
#
#   irm https://raw.githubusercontent.com/fapost-jig/jig/main/install.ps1 | iex
#
# ADR-0002 restricts jig's own logic to bash/git; this file is the one
# permitted exception, the Windows-only bootstrapper that gets a real bash
# onto the machine so the rest of jig never has to be ported (design.md D1).
# It never talks to a project's runtime config beyond what `jig init` itself
# does (ADR-0024), and it deletes only what *this run* created (RULES.md,
# ADR-0033): a downloaded Git installer, if any.
#
# Compatible with Windows PowerShell 5.1 as well as PowerShell 7: no `?.`,
# `??`, the `? :` ternary operator, `&&`/`||` pipeline chains, or
# `-AsHashtable`. `Invoke-RestMethod`'s default JSON parsing (a PSObject) is
# used instead of the PS7-only `-AsHashtable` switch.
#
# --- invocation and truncation safety ----------------------------------------
#
# `irm ... | iex` pipes this file's *text* into Invoke-Expression, which
# evaluates it in the caller's own scope -- not as a script file. A `param()`
# block at the top of that text therefore never binds to anything; there is
# no invocation for it to bind against. Every parameter instead lives on the
# `Install-Jig` function below, and the very last line is the only place that
# function is called (mirroring install.sh's own function-per-behaviour
# structure and its comment on why: nothing above that call has any effect on
# its own).
#
# PowerShell parses a script (or a string handed to Invoke-Expression) in
# full before executing any part of it: a syntax error anywhere -- including
# an unterminated function body from a transfer cut short mid-stream -- is
# raised before the first statement runs, not after. That is a stronger
# guarantee than install.sh needs its final compound `if` for (bash can start
# executing a truncated stream up to the point of failure); here, nothing
# above the last line ever runs unless the whole file parsed.

# --- terminal output -----------------------------------------------------------
#
# The same form as scripts/lib/output.sh and install.sh, written again here
# because PowerShell cannot source a bash layer
# (adr-20261005-the-installer-speaks-one-form-in-two-shells). The form is the
# vocabulary and the layout, not the code: a block is a level word -- ok,
# warn, fail, or ask for a question -- padded to six columns, then the text;
# every further line of the text is indented six columns and keeps its own
# indentation, so a command the person types stays set off under the sentence
# that introduces it.
#
# Only at a terminal. Redirected output (a test, CI, a log) gets exactly the
# lines this installer printed before blocks existed. JIG_TERMINAL=1 treats
# the output as a terminal, 0 never does; a non-empty NO_COLOR, or TERM=dumb,
# takes the colour away and keeps the layout. Colour goes through
# Write-Host -ForegroundColor -- the console's own API, which an old conhost
# honours without virtual-terminal processing -- never through escape codes,
# which such a console prints as text. Functions rather than $script:
# variables, for the reason Get-JigGitMissingMessage gives: `irm | iex` has no
# script scope of its own.

function Test-JigTerminal {
    if ($env:JIG_TERMINAL -eq '1') { return $true }
    if ($env:JIG_TERMINAL -eq '0') { return $false }
    try {
        return (-not [Console]::IsOutputRedirected)
    }
    catch {
        return $false
    }
}

function Test-JigColor {
    if (-not (Test-JigTerminal)) { return $false }
    if (-not [string]::IsNullOrEmpty($env:NO_COLOR)) { return $false }
    if ($env:TERM -eq 'dumb') { return $false }
    return $true
}

# Get-JigBlockLines -Level <level> -Text <text> -- the lines of one block, as
# text: the level word padded to six columns before the first line, six
# spaces before every further one, and an empty line left empty.
function Get-JigBlockLines {
    param(
        [Parameter(Mandatory)][ValidateSet('ok', 'warn', 'fail', 'ask')][string]$Level,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text
    )
    $lines = @($Text -split "`r?`n")
    $out = New-Object System.Collections.Generic.List[string]
    $out.Add($Level.PadRight(6) + $lines[0])
    for ($i = 1; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -eq '') { $out.Add('') }
        else { $out.Add('      ' + $lines[$i]) }
    }
    return , $out.ToArray()
}

function Get-JigLevelColor {
    param([Parameter(Mandatory)][string]$Level)
    switch ($Level) {
        'ok' { return 'Green' }
        'warn' { return 'Yellow' }
        'fail' { return 'Red' }
        default { return 'Cyan' }
    }
}

# Write-JigLevelWord <level> -- the padded level word with no line end, for a
# block's first line and for the question Read-Host then writes after it.
function Write-JigLevelWord {
    param([Parameter(Mandatory)][string]$Level)
    if (Test-JigColor) {
        Write-Host $Level -ForegroundColor (Get-JigLevelColor $Level) -NoNewline
        Write-Host (''.PadRight(6 - $Level.Length)) -NoNewline
    }
    else {
        Write-Host $Level.PadRight(6) -NoNewline
    }
}

# Write-JigBlock -Level <level> -Text <text> -- one block of the terminal
# form. Without colour each line is one Write-Host call, so a capture reads
# the lines whole.
function Write-JigBlock {
    param(
        [Parameter(Mandatory)][ValidateSet('ok', 'warn', 'fail', 'ask')][string]$Level,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text
    )
    $lines = Get-JigBlockLines -Level $Level -Text $Text
    if (Test-JigColor) {
        Write-JigLevelWord $Level
        Write-Host $lines[0].Substring(6)
    }
    else {
        Write-Host $lines[0]
    }
    for ($i = 1; $i -lt $lines.Count; $i++) {
        Write-Host $lines[$i]
    }
}

# Write-JigIndented <lines> -- words that belong to the question after them,
# at a terminal indented under the level column; as they are otherwise.
function Write-JigIndented {
    param([Parameter(Mandatory)][string[]]$Lines)
    $terminal = Test-JigTerminal
    foreach ($line in $Lines) {
        if ($terminal) { Write-Host ('      ' + $line) }
        else { Write-Host $line }
    }
}

function Write-JigStep {
    param([Parameter(Mandatory)][string]$Message)
    Write-Host "==> $Message"
}

# Write-JigResult <message> [-Level ok|warn] -- what a step came to. warn is
# for an outcome the person may want to know about: a fallback taken, a
# step skipped, something left in place. Each line of a message of several
# is indented alike, so a command on a line of its own stays set off under
# the sentence that introduces it in the plain form too.
function Write-JigResult {
    param(
        [Parameter(Mandatory)][string]$Message,
        [ValidateSet('ok', 'warn')][string]$Level = 'ok'
    )
    if (Test-JigTerminal) {
        Write-JigBlock -Level $Level -Text $Message
    }
    else {
        foreach ($line in ($Message -split "`r?`n")) {
            if ($line -eq '') { Write-Host '' }
            else { Write-Host "    $line" }
        }
    }
}

# The one message shown for every "Git for Windows is unusable and we could
# not fix it ourselves" outcome (REQ-7): what happened is different each
# time (no winget, no network, UAC declined, -NoGitInstall, no bash next to
# git), but the fix is always the same, and a vibe coder reading five
# different stack traces would just close the window.
#
# A function, not a `$script:`-scoped variable: `$script:` names the scope
# of the currently running *script*, which is well-defined when this file
# runs as `-File install.ps1`, but `irm ... | iex` evaluates this text with
# Invoke-Expression in the caller's own (interactive, top-level) scope,
# where there is no script of its own for `$script:` to bind to. A function
# call has no such ambiguity in either context.
function Get-JigGitMissingMessage {
    'Git for Windows could not be installed automatically. ' `
        + 'Install it yourself from https://gitforwindows.org, then run the same line again.'
}

# --- pure helpers (no I/O; safe to dot-source and call directly in tests) ---

# ConvertTo-JigBashPath <path> -- a Windows path with forward slashes, the
# form Git Bash's MSYS runtime accepts for an absolute Windows path
# (scripts/jig.cmd's own comment: "Bash wants forward slashes"). Never
# rewritten to /c/... form: MSYS accepts "C:/Users/..." directly, and this
# avoids a second, drive-letter-specific transform.
function ConvertTo-JigBashPath {
    param([Parameter(Mandatory)][string]$Path)
    $Path.Replace('\', '/')
}

# Test-JigPathHasEntry <PathValue> <Entry> -- whether a `;`-joined PATH
# string already contains <Entry>, case-insensitively and ignoring a
# trailing slash or backslash, so a repeat run never appends a duplicate
# that differs only in case or a trailing separator.
function Test-JigPathHasEntry {
    param(
        [AllowEmptyString()][string]$PathValue,
        [Parameter(Mandatory)][string]$Entry
    )
    if ([string]::IsNullOrEmpty($PathValue)) {
        return $false
    }
    $target = $Entry.TrimEnd('\', '/')
    foreach ($part in ($PathValue -split ';')) {
        if ($part.TrimEnd('\', '/') -ieq $target) {
            return $true
        }
    }
    return $false
}

# Get-JigInstalledInfo <line> -- parses install.sh's one-line summary
# (install.sh's own three `printf 'jig installed: ...'` forms, see its
# main()) into: Ref; JigScriptPath, this run's own scripts/jig, always set
# and always runnable through bash regardless of what happens to PATH; and
# PathDir, the directory that belongs on the User PATH, or $null when
# nothing this run made belongs there (install.sh preserved a symlink
# elsewhere).
#
# Checked in this order, and the order matters: the linked form is tried
# first because " -> " appears in no other form. The no-symlink form
# requires a literal "/scripts/jig (" suffix -- not just "/jig (" -- because
# the *elsewhere* form's payload is a bare install directory, and with the
# default install directory name ("...\.local\share\jig") that bare
# directory itself ends in "/jig". A looser "/jig (" pattern for the
# no-symlink form would therefore also match an elsewhere line and misread
# its *parent* directory as PathDir -- one level too high, and a directory
# rather than the jig script itself. Requiring "/scripts/jig (" cannot
# collide with the elsewhere form unless an install directory is itself
# named "...\scripts\jig", which install.ps1 never produces (it never
# passes --install-dir to install.sh).
function Get-JigInstalledInfo {
    param([Parameter(Mandatory)][string]$Line)

    if ($Line -notmatch '^jig installed: ') {
        throw "not an install.sh summary line: $Line"
    }
    $rest = $Line -replace '^jig installed: ', ''

    if ($rest -match '^(?<bin>.+) -> (?<install>.+) \((?<ref>[^()]*)\)$') {
        $binJig = $Matches['bin']
        if (-not $binJig.EndsWith('/jig')) {
            throw "unexpected 'jig installed:' line (bin path): $Line"
        }
        $pathDir = $binJig.Substring(0, $binJig.Length - 4)
        $jigScriptPath = "$($Matches['install'])/scripts/jig"
        return [PSCustomObject]@{ PathDir = $pathDir; JigScriptPath = $jigScriptPath; Ref = $Matches['ref']; Kind = 'symlink' }
    }
    if ($rest -match '^(?<checkout>.+)/scripts/jig \((?<ref>[^()]*)\)$') {
        $checkout = $Matches['checkout']
        return [PSCustomObject]@{ PathDir = "$checkout/scripts"; JigScriptPath = "$checkout/scripts/jig"; Ref = $Matches['ref']; Kind = 'no-symlink' }
    }
    if ($rest -match '^(?<install>.+) \((?<ref>[^()]*)\)$') {
        # install.sh preserved a symlink pointing at a *different* checkout
        # (SYMLINK_ELSEWHERE). $Matches['install'] is still *this run's own*
        # checkout (install.sh's own $INSTALL_DIR), so its scripts/jig is a
        # perfectly usable jig for the rest of this run -- it is only PATH
        # that gains nothing, because the pre-existing symlink elsewhere
        # presumably already resolves to something usable.
        return [PSCustomObject]@{ PathDir = $null; JigScriptPath = "$($Matches['install'])/scripts/jig"; Ref = $Matches['ref']; Kind = 'elsewhere' }
    }
    throw "could not parse install.sh output line: $Line"
}

# --- native process invocation -----------------------------------------------

# Invoke-JigNative <file> [<args>] -- runs a native executable with
# $ErrorActionPreference locally forced to 'Continue', regardless of
# whatever the caller's own preference is set to (a user's PowerShell
# profile may set it to 'Stop' before running this file as `-File`, and
# tests/install.t.ps1 dot-sources this file into a scope that already has
# it set to 'Stop'). On Windows PowerShell 5.1, merging a native command's
# stderr into the success stream (`2>&1`) turns *every* stderr line --
# including ordinary progress or warning text such as git's "Cloning
# into..." or "warning: LF will be replaced by CRLF" -- into a
# non-terminating ErrorRecord; under $ErrorActionPreference = 'Stop', the
# very first such line then throws before $LASTEXITCODE is ever read,
# misreporting a perfectly successful command as a crash. Every native call
# in this file goes through here so that success is decided only by
# $LASTEXITCODE, never by whether an exception happened to be thrown.
function Invoke-JigNative {
    param(
        [Parameter(Mandatory)][string]$FilePath,
        [string[]]$NativeArgs = @()
    )
    $previousPreference = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & $FilePath @NativeArgs 2>&1
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousPreference
    }
    # Each element of $raw is either a plain string (stdout) or an
    # ErrorRecord (redirected stderr); "$_" renders either as its text, so
    # callers always get a flat array of strings regardless of which stream
    # a given line came from.
    $lines = @($raw | ForEach-Object { "$_" })
    return [PSCustomObject]@{ Output = $lines; ExitCode = $exitCode }
}

# --- step 1/4: Git for Windows and its bash ----------------------------------

# Find-JigGitCommand -- git.exe's full path, from PATH first, then the
# registry Git for Windows itself writes (HKLM, then HKCU: a per-machine
# install is more common, but a per-user one is what /CURRENTUSER makes).
# Never just "git": a caller needs the real path to derive --exec-path and
# to put git's own directory on PATH before anything shells out to it.
function Find-JigGitCommand {
    # Get-Command returns every git.exe on PATH, and Git for Windows can put
    # several there (bin\, cmd\, mingw64\bin\); any one of them reports the
    # same --exec-path, so the first is taken and a single string returned.
    $cmd = Get-Command git -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($cmd) {
        return $cmd.Source
    }
    foreach ($hive in 'HKLM:\SOFTWARE\GitForWindows', 'HKCU:\SOFTWARE\GitForWindows') {
        if (-not (Test-Path $hive)) {
            continue
        }
        $prop = Get-ItemProperty -Path $hive -Name InstallPath -ErrorAction SilentlyContinue
        if (-not $prop -or -not $prop.InstallPath) {
            continue
        }
        $exe = Join-Path $prop.InstallPath 'bin\git.exe'
        if (Test-Path $exe) {
            return $exe
        }
    }
    return $null
}

# Update-JigSessionPath -- refreshes $env:Path from the Machine and User
# environment (REQ-4): whatever Git's installer or our own PATH write just
# did, without needing a new terminal.
function Update-JigSessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @($machine, $user) | Where-Object { $_ }
    $env:Path = ($parts -join ';')
}

# Find-JigBash <git-exe> -- bash.exe resolved from `git --exec-path`, never
# from PATH: PATH's "bash" can be C:\Windows\System32\bash.exe, the WSL
# launcher, which is not a usable bash for this repo (scripts/jig.cmd's own
# comment, and design.md D1 step 4).
function Find-JigBash {
    param([Parameter(Mandatory)][string]$GitExe)
    $result = Invoke-JigNative -FilePath $GitExe -NativeArgs @('--exec-path')
    if ($result.ExitCode -ne 0 -or $result.Output.Count -eq 0) {
        return $null
    }
    $execPath = $result.Output | Select-Object -First 1
    $bash = [System.IO.Path]::GetFullPath((Join-Path $execPath '..\..\..\bin\bash.exe'))
    if (Test-Path $bash) {
        return $bash
    }
    return $null
}

# Find-JigCygpath <bash-exe> -- cygpath.exe under the same Git for Windows
# root as <bash-exe> (bin\bash.exe and usr\bin\cygpath.exe are siblings one
# level up), used to turn the MSYS-form paths install.sh prints back into
# paths PowerShell/.NET understands. $null when absent, so the caller can
# fall back to running cygpath through bash itself.
function Find-JigCygpath {
    param([Parameter(Mandatory)][string]$BashExe)
    $root = Split-Path -Parent (Split-Path -Parent $BashExe)
    $cyg = Join-Path $root 'usr\bin\cygpath.exe'
    if (Test-Path $cyg) {
        return $cyg
    }
    return $null
}

# ConvertFrom-JigMsysPath <bash-exe> <msys-path> -- <msys-path> (as printed
# by install.sh, built with `pwd -P` inside Git Bash) converted to a Windows
# path via cygpath -w.
function ConvertFrom-JigMsysPath {
    param(
        [Parameter(Mandatory)][string]$BashExe,
        [Parameter(Mandatory)][string]$MsysPath
    )
    $cyg = Find-JigCygpath -BashExe $BashExe
    if ($cyg) {
        $result = Invoke-JigNative -FilePath $cyg -NativeArgs @('-w', $MsysPath)
    }
    else {
        $result = Invoke-JigNative -FilePath $BashExe -NativeArgs @('-c', "cygpath -w '$MsysPath'")
    }
    if ($result.ExitCode -ne 0 -or $result.Output.Count -eq 0) {
        throw "could not convert path via cygpath: $MsysPath"
    }
    return ($result.Output | Select-Object -Last 1).Trim()
}

# Invoke-JigCommand -- runs the installed `jig` (the bash dispatcher, never
# executed directly: its shebang and executable bit are exactly what REQ-15
# says Windows checkouts cannot be trusted to keep) through bash explicitly,
# the same pattern scripts/jig.cmd uses. <WorkingDirectory>, when given,
# becomes jig's cwd via PowerShell's own location -- bash.exe inherits it --
# because bash has no "-C <dir>" of its own.
function Invoke-JigCommand {
    param(
        [Parameter(Mandatory)][string]$BashExe,
        [Parameter(Mandatory)][string]$JigScriptPath,
        [string]$WorkingDirectory,
        [string[]]$JigArgs = @()
    )
    $bashJig = ConvertTo-JigBashPath $JigScriptPath
    $pushed = $false
    if ($WorkingDirectory) {
        Push-Location -LiteralPath $WorkingDirectory
        $pushed = $true
    }
    try {
        $result = Invoke-JigNative -FilePath $BashExe -NativeArgs (@($bashJig) + $JigArgs)
    }
    finally {
        if ($pushed) {
            Pop-Location
        }
    }
    return $result
}

# --- step 2: installing Git for Windows --------------------------------------

# Install-JigGitViaDownloadedInstaller -- the no-winget path (REQ-2/3):
# download the latest git-for-windows/git release's 64-bit installer and run
# it silently, elevated. If the UAC prompt is declined (Win32Exception,
# NativeErrorCode 1223 -- "the operation was canceled by the user"), retry
# the same installer with /CURRENTUSER, which needs no elevation. Deletes
# only the installer file this run itself downloaded (RULES.md), win or
# lose, via `finally`.
#
# Every failure mode here -- no network to GitHub, no matching release
# asset, or the installer itself failing -- is caught and reported with one
# Write-JigResult line, and the function then simply returns without having
# installed git, instead of throwing. That lets the caller's own re-check of
# Find-JigGitCommand decide what happens next: if this attempt genuinely
# left a usable git behind, the caller finds it; otherwise the single REQ-7
# message is what the user sees, rather than a raw exception from wherever
# this attempt happened to give up.
function Install-JigGitViaDownloadedInstaller {
    $downloaded = $null
    try {
        Write-JigStep 'Downloading the Git for Windows installer...'
        $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' `
            -Headers @{ 'User-Agent' = 'jig-install.ps1' } -ErrorAction Stop
        # The exact shape of the 64-bit x86 installer's name (Git-2.47.1-64-bit.exe,
        # Git-2.47.1.2-64-bit.exe): a looser glob could also take an ARM64 or a
        # differently packaged asset, whichever the release happens to list first.
        $asset = $release.assets | Where-Object { $_.name -match '^Git-[0-9.]+-64-bit\.exe$' } | Select-Object -First 1
        if (-not $asset) {
            Write-JigResult -Level warn 'no Git-<version>-64-bit.exe asset found on the latest release'
            return
        }
        $downloaded = Join-Path $env:TEMP $asset.name
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $downloaded -ErrorAction Stop
        Write-JigResult "downloaded: $($asset.name)"

        Write-JigStep 'Installing Git for Windows (a permission prompt may appear)...'
        $proc = $null
        $currentUserOnly = $false
        try {
            $proc = Start-Process -FilePath $downloaded -ArgumentList '/VERYSILENT', '/NORESTART' -Verb RunAs -Wait -PassThru
        }
        catch [System.ComponentModel.Win32Exception] {
            if ($_.Exception.NativeErrorCode -ne 1223) {
                throw
            }
            Write-JigResult -Level warn 'permission declined; installing for the current user only'
            $currentUserOnly = $true
            $proc = Start-Process -FilePath $downloaded -ArgumentList '/VERYSILENT', '/NORESTART', '/CURRENTUSER' -Wait -PassThru
        }
        # -PassThru's ExitCode is the only reliable success signal here:
        # /VERYSILENT shows no UI to fail visibly on, so without checking
        # it, a corrupted download or a blocked installer would be reported
        # as "installed" even though git never actually landed.
        if (-not $proc -or $proc.ExitCode -ne 0) {
            $code = if ($proc) { $proc.ExitCode } else { 'unknown' }
            Write-JigResult -Level warn "the installer reported a failure (exit code $code)"
            return
        }
        if ($currentUserOnly) {
            Write-JigResult 'installed for the current user'
        }
        else {
            Write-JigResult 'installed'
        }
    }
    catch {
        Write-JigResult -Level warn "could not install Git for Windows this way: $($_.Exception.Message)"
    }
    finally {
        if ($downloaded -and (Test-Path $downloaded)) {
            Remove-Item -Force -LiteralPath $downloaded -ErrorAction SilentlyContinue
        }
    }
}

# Install-JigGitForWindows -- winget first (REQ-2), the downloaded installer
# as fallback, refreshing PATH after each attempt so the next check sees it.
function Install-JigGitForWindows {
    Write-Host 'Git for Windows is needed. Windows will ask for permission once.'
    $winget = Get-Command winget -CommandType Application -ErrorAction SilentlyContinue
    if ($winget) {
        Write-JigStep 'Installing Git for Windows via winget...'
        # Said before it happens: the flags below accept winget's source and
        # package agreements for the user, who should know they did.
        Write-Host '  (this accepts the winget source and Git for Windows package agreements for you)'
        $wingetResult = Invoke-JigNative -FilePath 'winget' -NativeArgs @(
            'install', '--id', 'Git.Git', '-e', '--source', 'winget', '--silent',
            '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'
        )
        $wingetResult.Output | ForEach-Object { Write-Host $_ }
        Update-JigSessionPath
        if (Find-JigGitCommand) {
            Write-JigResult 'installed via winget'
            return
        }
        Write-JigResult -Level warn 'winget did not leave a usable git; falling back to a direct download'
    }
    Install-JigGitViaDownloadedInstaller
    Update-JigSessionPath
}

# --- step 5: installing jig itself -------------------------------------------

# Get-JigInstallScript -InstallSh <path> -- a local install.sh, used as-is
# (for tests and support: no network). Without it, install.sh is downloaded
# fresh from `main` -- always the latest bootstrapper, independent of
# whichever release tag it will go on to install (ADR-0033: install.sh
# itself is not part of the release-tag channel).
function Get-JigInstallScript {
    param([string]$InstallSh)
    if ($InstallSh) {
        if (-not (Test-Path $InstallSh)) {
            throw "-InstallSh does not exist: $InstallSh"
        }
        return (Resolve-Path -LiteralPath $InstallSh).Path
    }
    $dest = Join-Path $env:TEMP 'jig-install.sh'
    Invoke-WebRequest -Uri 'https://raw.githubusercontent.com/fapost-jig/jig/main/install.sh' `
        -OutFile $dest -ErrorAction Stop
    return $dest
}

# Get-JigPathKey <entry> -- a PATH entry as it is compared: `/` as `\`, no
# trailing separator, case folded. Empty stays empty.
function Get-JigPathKey {
    param([AllowEmptyString()][string]$Entry)
    if ([string]::IsNullOrEmpty($Entry)) {
        return ''
    }
    return $Entry.Replace('/', '\').TrimEnd('\').ToLowerInvariant()
}

# Get-JigRootOfScriptsEntry <entry> -- the install root an entry of the form
# <root>\versions\<name>\scripts belongs to, or $null when it has another
# form. The install root is also read from the entry itself because the
# user-profile path and the path install.sh printed (through cygpath) may
# spell one directory two ways (8.3 names on a CI runner).
function Get-JigRootOfScriptsEntry {
    param([AllowEmptyString()][string]$Entry)
    $key = Get-JigPathKey $Entry
    if ($key -match '^(?<root>.+)\\versions\\[^\\]+\\scripts$') {
        return $Matches['root']
    }
    return $null
}

# Test-JigRootChild <path> <install-dirs> <tail> -- whether <path> is
# <root>\<tail> or <root>\versions\<one name>\<tail>, for any root given:
# the same file in the single checkout of older installers and in a version
# directory. Compared as Get-JigPathKey does; <tail> is written with `\`.
function Test-JigRootChild {
    param(
        [AllowEmptyString()][string]$Path,
        [string[]]$InstallDir,
        [Parameter(Mandatory)][string]$Tail
    )
    $key = Get-JigPathKey $Path
    if ($key -eq '') {
        return $false
    }
    $suffix = '\' + $Tail.ToLowerInvariant()
    foreach ($root in $InstallDir) {
        $rootKey = Get-JigPathKey $root
        if ($rootKey -eq '') { continue }
        if ($key -eq ($rootKey + $suffix)) {
            return $true
        }
        $prefix = $rootKey + '\versions\'
        if (($key.Length -gt ($prefix.Length + $suffix.Length)) -and $key.StartsWith($prefix) -and $key.EndsWith($suffix)) {
            $name = $key.Substring($prefix.Length, $key.Length - $prefix.Length - $suffix.Length)
            if ($name.IndexOf('\') -lt 0) {
                return $true
            }
        }
    }
    return $false
}

# Test-JigOwnPathEntry <part> <entry> <install-dirs> -- whether a PATH
# segment is one of Jig's: <entry> itself, <root>\scripts (the single
# checkout of older installers), or <root>\versions\<one name>\scripts, for
# any of the roots given.
function Test-JigOwnPathEntry {
    param(
        [AllowEmptyString()][string]$Part,
        [Parameter(Mandatory)][string]$Entry,
        [string[]]$InstallDir
    )
    $key = Get-JigPathKey $Part
    if ($key -eq '') {
        return $false
    }
    if ($key -eq (Get-JigPathKey $Entry)) {
        return $true
    }
    return (Test-JigRootChild -Path $Part -InstallDir $InstallDir -Tail 'scripts')
}

# Test-JigSameDirectory <a> <b> -- whether two existing directories are one,
# compared by their 8.3 short paths, so `C:\Users\RUNNER~1` and
# `C:\Users\runneradmin` count as the same. False when either is missing or
# cannot be read.
function Test-JigSameDirectory {
    param([string]$A, [string]$B)
    if ([string]::IsNullOrEmpty($A) -or [string]::IsNullOrEmpty($B)) {
        return $false
    }
    if (-not ((Test-Path -LiteralPath $A -PathType Container) -and (Test-Path -LiteralPath $B -PathType Container))) {
        return $false
    }
    try {
        $fso = New-Object -ComObject Scripting.FileSystemObject
        return ($fso.GetFolder($A).ShortPath -ieq $fso.GetFolder($B).ShortPath)
    }
    catch {
        return $false
    }
}

# Get-JigInstallRoots <install-dir> <entries...> -- <install-dir>, plus the
# root each <root>\versions\<name>\scripts entry names when that root is the
# same directory spelled another way (Test-JigSameDirectory): the user-profile
# path and what install.sh printed through cygpath may differ (8.3 names on a
# CI runner).
function Get-JigInstallRoots {
    param(
        [Parameter(Mandatory)][string]$InstallDir,
        [string[]]$Entries
    )
    $roots = @($InstallDir)
    foreach ($entry in $Entries) {
        $derived = Get-JigRootOfScriptsEntry $entry
        if (-not $derived) { continue }
        if (@($roots | Where-Object { (Get-JigPathKey $_) -eq $derived }).Count -gt 0) { continue }
        if (Test-JigSameDirectory $derived $InstallDir) {
            $roots += $derived
        }
    }
    return ,$roots
}

# Test-JigLinkIntoRoot <path> <install-dirs> <tail> -- whether <path> is a
# link (a dangling one included) whose target is <root>\<tail> or
# <root>\versions\<name>\<tail> for one of the roots (Test-JigRootChild).
function Test-JigLinkIntoRoot {
    param(
        [Parameter(Mandatory)][string]$Path,
        [string[]]$InstallDir,
        [Parameter(Mandatory)][string]$Tail
    )
    # Get-Item, not Test-Path: Test-Path follows a link and answers false for
    # one whose version directory is already gone.
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item -or -not $item.LinkType) {
        return $false
    }
    $target = $item.Target
    if ($target -is [System.Array]) { $target = $target[0] }
    if (-not $target) {
        return $false
    }
    if (-not [System.IO.Path]::IsPathRooted($target)) {
        $target = Join-Path (Split-Path -Parent $Path) $target
    }
    $target = [System.IO.Path]::GetFullPath($target)
    if (Test-JigRootChild -Path $target -InstallDir $InstallDir -Tail $Tail) {
        return $true
    }
    # Windows may store the target in another spelling than the roots (the
    # long name where USERPROFILE holds an 8.3 one): the root the target names
    # counts when it is the same directory as one of them.
    $key = Get-JigPathKey $target
    $suffix = '\' + $Tail.ToLowerInvariant()
    if (-not $key.EndsWith($suffix)) {
        return $false
    }
    $above = $key.Substring(0, $key.Length - $suffix.Length)
    $candidates = @($above)
    if ($above -match '^(?<root>.+)\\versions\\[^\\]+$') {
        $candidates += $Matches['root']
    }
    foreach ($candidate in $candidates) {
        foreach ($root in $InstallDir) {
            if (Test-JigSameDirectory $candidate $root) {
                return (Test-JigRootChild -Path $target -InstallDir @($candidate) -Tail $Tail)
            }
        }
    }
    return $false
}

# Update-JigPathValue <PathValue> <Entry> <InstallDir...> -- the `;`-joined
# PATH string after this run made <Entry> the one that selects Jig. Jig's own
# entries (Test-JigOwnPathEntry) are replaced by it: the first one in place,
# so jig keeps the position the person's PATH gave it, and the others
# dropped, so no older version stays before or beside the new one. Every other
# entry and its order stay, empty segments as they were. With none of Jig's
# own on PATH, <Entry> is appended. Pure: no registry, no environment.
function Update-JigPathValue {
    param(
        [AllowEmptyString()][string]$PathValue,
        [Parameter(Mandatory)][string]$Entry,
        [string[]]$InstallDir
    )
    if ([string]::IsNullOrEmpty($PathValue)) {
        return $Entry
    }
    $result = New-Object System.Collections.Generic.List[string]
    $placed = $false
    foreach ($part in ($PathValue -split ';')) {
        if (Test-JigOwnPathEntry -Part $part -Entry $Entry -InstallDir $InstallDir) {
            if (-not $placed) {
                $result.Add($Entry)
                $placed = $true
            }
        }
        else {
            $result.Add($part)
        }
    }
    if (-not $placed) {
        if ($PathValue.EndsWith(';')) {
            return "$PathValue$Entry"
        }
        return "$PathValue;$Entry"
    }
    return ($result -join ';')
}

# Set-JigUserPath <dir> -- makes <dir> the entry that selects Jig on the User
# PATH (no admin rights needed, REQ-3) and in the current session, through
# Update-JigPathValue: it replaces the entry a version before it, or the
# single checkout's, instead of standing behind it, and a repeat run changes
# nothing. The registry is written only when the value changed. The roots
# Jig's entries are recognised under are the default install root, any other
# spelling of it a version entry on PATH uses (Get-JigInstallRoots), and the
# one <dir> itself names, when it is a version's scripts directory.
function Set-JigUserPath {
    param([Parameter(Mandatory)][string]$Dir)
    $current = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @()
    if (-not [string]::IsNullOrEmpty($current)) { $entries = @($current -split ';') }
    $roots = Get-JigInstallRoots -InstallDir (Join-Path $env:USERPROFILE '.local\share\jig') -Entries $entries
    $derived = Get-JigRootOfScriptsEntry $Dir
    if ($derived) {
        $roots += $derived
    }
    $new = Update-JigPathValue -PathValue $current -Entry $Dir -InstallDir $roots
    if ($new -cne $current) {
        [Environment]::SetEnvironmentVariable('Path', $new, 'User')
    }
    $session = Update-JigPathValue -PathValue $env:Path -Entry $Dir -InstallDir $roots
    if ($session -cne $env:Path) {
        $env:Path = $session
    }
}

# Install-JigFramework -- runs install.sh --no-path under bash (D5: the
# no-symlink fallback is what makes --no-path installable at all on a
# machine without symlink rights) and folds its one-line summary into a
# PATH change. JigScript is always set on the object this returns (Get-
# JigInstalledInfo's JigScriptPath, converted to a Windows path): even when
# install.sh preserved a symlink elsewhere and nothing this run made
# belongs on PATH, this run's own checkout is still a perfectly usable jig
# for the rest of this run to set up a project with.
function Install-JigFramework {
    param(
        [Parameter(Mandatory)][string]$BashExe,
        [Parameter(Mandatory)][string]$InstallShPath,
        [string]$Ref,
        [string]$Repository
    )
    $bashArgs = @((ConvertTo-JigBashPath $InstallShPath), '--no-path')
    if ($Ref) { $bashArgs += @('--ref', $Ref) }
    if ($Repository) {
        # Forward slashes either way: a no-op for a URL (it has none), and
        # required for a local Windows path -- install.sh's own D9 fix
        # compares local --repository values as physical directories, which
        # needs a path bash's `cd` can actually resolve.
        $bashArgs += @('--repository', (ConvertTo-JigBashPath $Repository))
    }

    # A reader inside Jig asks for the plain form
    # (adr-20261005-output-is-decorated-only-on-a-terminal): the summary line
    # below is parsed, and a JIG_TERMINAL=1 of the person's own would reach
    # install.sh through the environment.
    $terminal = Test-JigTerminal
    $savedTerminal = $env:JIG_TERMINAL
    $env:JIG_TERMINAL = '0'
    try {
        $result = Invoke-JigNative -FilePath $BashExe -NativeArgs $bashArgs
    }
    finally {
        if ($null -eq $savedTerminal) { Remove-Item Env:\JIG_TERMINAL -ErrorAction SilentlyContinue }
        else { $env:JIG_TERMINAL = $savedTerminal }
    }
    # At a terminal its lines are shown only when it failed: on success the
    # step's own `ok    jig installed: ...` says what they would, and the PATH
    # advice install.sh gives under --no-path is what this script then does.
    if ((-not $terminal) -or ($result.ExitCode -ne 0)) {
        $result.Output | ForEach-Object { Write-Host $_ }
    }
    if ($result.ExitCode -ne 0) {
        throw 'installing jig failed (see the output above and the log)'
    }

    $installedLine = $result.Output | Where-Object { $_ -match '^jig installed: ' } | Select-Object -Last 1
    if (-not $installedLine) {
        throw "install.sh did not print a 'jig installed:' summary line"
    }
    $info = Get-JigInstalledInfo -Line $installedLine
    $winJigScript = ConvertFrom-JigMsysPath -BashExe $BashExe -MsysPath $info.JigScriptPath
    if ($info.PathDir) {
        $winPathDir = ConvertFrom-JigMsysPath -BashExe $BashExe -MsysPath $info.PathDir
        Set-JigUserPath -Dir $winPathDir
        if ($info.Kind -eq 'no-symlink') {
            Remove-JigStaleBinLink -Dir $winPathDir
        }
    }
    else {
        Write-JigResult -Level warn "jig is already on PATH from another checkout; using this run's own copy directly ($winJigScript) without changing PATH"
    }
    return [PSCustomObject]@{ JigScript = $winJigScript; Ref = $info.Ref }
}

# --- step 5b: the Node runtime ---------------------------------------------------
#
# The TypeScript port needs Node 24.15 or later (25.7 on the 25 line). Where
# the system has none, Node 24 LTS is placed in <install root>\runtime, where
# the launchers (scripts\jig.cmd, a project's .ai\scripts\jig.cmd too) look
# before PATH. install.sh does this on macOS and
# Linux and skips it under Git Bash, so on Windows it is this script's
# (adr-20261208-the-machine-wide-install-keeps-one-directory-per-version,
# the amendment on the runtime step). A problem is a warning and the run goes
# on; only a download that does not match its SHA256 stops it.

# Test-JigNodeNewEnough -Version <'v24.1.0' or '24.1.0'> -- the launcher's own
# test (scripts/jig, nodeIsNewEnough; install.sh's
# _install_node_new_enough): from 24.15 and from 25.7 node:sqlite is a
# release candidate and prints no ExperimentalWarning.
function Test-JigNodeNewEnough {
    param([string]$Version)
    $v = "$Version".Trim()
    if ($v.StartsWith('v')) { $v = $v.Substring(1) }
    $parts = $v -split '\.'
    if ($parts.Count -lt 2) { return $false }
    if ($parts[0] -notmatch '^[0-9]{1,9}$') { return $false }
    if ($parts[1] -notmatch '^[0-9]{1,9}$') { return $false }
    $major = [int64]$parts[0]
    $minor = [int64]$parts[1]
    if (($major -eq 24) -and ($minor -ge 15)) { return $true }
    if (($major -eq 25) -and ($minor -ge 7)) { return $true }
    return ($major -ge 26)
}

# Get-JigNodePlatform -Arch <PROCESSOR_ARCHITECTURE> -Arch6432 <PROCESSOR_ARCHITEW6432>
# -- the name Node's Windows downloads carry, as { Platform; Reason }:
# Platform is $null, and Reason says why, where Node has no build. A 32-bit
# PowerShell on 64-bit Windows says x86 in PROCESSOR_ARCHITECTURE, so
# PROCESSOR_ARCHITEW6432 is read first when it is set.
function Get-JigNodePlatform {
    param([string]$Arch, [string]$Arch6432)
    $name = $Arch
    if (-not [string]::IsNullOrEmpty($Arch6432)) { $name = $Arch6432 }
    if ($name -ieq 'AMD64') {
        return [PSCustomObject]@{ Platform = 'win-x64'; Reason = $null }
    }
    if ($name -ieq 'ARM64') {
        return [PSCustomObject]@{ Platform = 'win-arm64'; Reason = $null }
    }
    if ($name -ieq 'x86') {
        return [PSCustomObject]@{ Platform = $null; Reason = 'Node publishes no build for 32-bit Windows' }
    }
    return [PSCustomObject]@{ Platform = $null; Reason = "Node publishes no build for the architecture $name" }
}

# Get-JigNodeVersionOf -Node <path or 'node'> -- the X.Y.Z that node answers to
# --version; $null when it is missing, fails or answers anything else.
function Get-JigNodeVersionOf {
    param([Parameter(Mandatory)][string]$Node)
    try {
        $result = Invoke-JigNative -FilePath $Node -NativeArgs @('--version')
    }
    catch {
        return $null
    }
    if ($result.ExitCode -ne 0) { return $null }
    $line = @($result.Output | Where-Object { $_ -ne '' }) | Select-Object -First 1
    if ("$line" -match '^v?([0-9]+\.[0-9]+\.[0-9]+)\s*$') {
        return $Matches[1]
    }
    return $null
}

# Select-JigNodeSum -Lines <SHASUMS256.txt lines> -Platform <win-x64> -- the
# first node-v<version>-<platform>.zip line, as { Version; Sha256 }; $null
# when there is none.
function Select-JigNodeSum {
    param([string[]]$Lines, [Parameter(Mandatory)][string]$Platform)
    $pattern = '^([0-9a-fA-F]{64})\s+node-v([0-9]+\.[0-9]+\.[0-9]+)-' + [regex]::Escape($Platform) + '\.zip\s*$'
    foreach ($line in $Lines) {
        if ("$line" -match $pattern) {
            return [PSCustomObject]@{ Version = $Matches[2]; Sha256 = $Matches[1].ToLowerInvariant() }
        }
    }
    return $null
}

# Get-JigNodeFile -Name <file> -Destination <path> -- one file of
# ${JIG_NODE_MIRROR or https://nodejs.org/dist}/latest-v24.x: downloaded when
# the mirror is an http(s) address, copied when it is a local path (the tests
# give a folder laid out like nodejs.org/dist; file:// is not relied on).
# Throws when it cannot be had.
function Get-JigNodeFile {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][string]$Destination
    )
    $mirror = $env:JIG_NODE_MIRROR
    if ([string]::IsNullOrEmpty($mirror)) { $mirror = 'https://nodejs.org/dist' }
    $mirror = $mirror.TrimEnd('/', '\')
    if ($mirror -match '^https?://') {
        Invoke-WebRequest -UseBasicParsing -Uri "$mirror/latest-v24.x/$Name" -OutFile $Destination -ErrorAction Stop
        return
    }
    if (-not (Test-Path -LiteralPath $mirror -IsValid)) {
        throw "JIG_NODE_MIRROR is neither an http(s) address nor a folder: $mirror"
    }
    $source = Join-Path (Join-Path $mirror 'latest-v24.x') $Name
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        throw "could not read $source"
    }
    Copy-Item -LiteralPath $source -Destination $Destination -Force -ErrorAction Stop
}

# Write-JigNodeProblem -- the runtime was not placed and the run goes on.
function Write-JigNodeProblem {
    param(
        [Parameter(Mandatory)][string]$InstallDir,
        [Parameter(Mandatory)][string]$Why,
        [Parameter(Mandatory)][string]$SystemNode
    )
    Write-JigResult -Level warn ("Node was not placed in $(Join-Path $InstallDir 'runtime'): $Why; the system's Node is $SystemNode. " `
        + 'Jig needs Node 24.15 or later: install it yourself, or run the installer again.')
}

# Publish-JigNodeRuntime -- fetches, checks, unpacks and renames into place.
# Returns { Version; Why }: Version is set when <runtime> was made, else Why
# says what stopped it. A SHA256 that does not match throws. The zip and the
# sums are in $Tmp; the unpacked tree is in $Staging, beside <runtime> so that
# the rename is one step on one volume. The caller removes both.
function Publish-JigNodeRuntime {
    param(
        [Parameter(Mandatory)][string]$Platform,
        [Parameter(Mandatory)][string]$Runtime,
        [Parameter(Mandatory)][string]$Tmp,
        [Parameter(Mandatory)][string]$Staging
    )
    $sums = Join-Path $Tmp 'SHASUMS256.txt'
    $pick = $null
    try {
        New-Item -ItemType Directory -Path $Tmp -Force | Out-Null
        Get-JigNodeFile -Name 'SHASUMS256.txt' -Destination $sums
        $pick = Select-JigNodeSum -Lines @(Get-Content -LiteralPath $sums) -Platform $Platform
    }
    catch {
        return [PSCustomObject]@{ Version = $null; Why = $_.Exception.Message }
    }
    if (-not $pick) {
        return [PSCustomObject]@{ Version = $null; Why = "SHASUMS256.txt lists no build for $Platform" }
    }
    $version = $pick.Version
    $name = "node-v$version-$Platform.zip"
    $zip = Join-Path $Tmp $name
    try {
        Get-JigNodeFile -Name $name -Destination $zip
    }
    catch {
        return [PSCustomObject]@{ Version = $null; Why = $_.Exception.Message }
    }
    $got = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
    if ($got -ine $pick.Sha256) {
        throw "$name does not match its SHA256 in SHASUMS256.txt (expected $($pick.Sha256), got $($got.ToLowerInvariant())); not using it"
    }
    try {
        if (Test-Path -LiteralPath $Staging) { Remove-Item -Recurse -Force -LiteralPath $Staging }
        Expand-Archive -LiteralPath $zip -DestinationPath $Staging -Force
        # The zip holds one folder, node-v<version>-<platform>; its contents
        # go up so that node.exe is directly under the runtime.
        $top = Join-Path $Staging "node-v$version-$Platform"
        if (-not (Test-Path -LiteralPath $top -PathType Container)) {
            return [PSCustomObject]@{ Version = $null; Why = "$name does not hold node-v$version-$Platform" }
        }
        foreach ($child in @(Get-ChildItem -LiteralPath $top -Force)) {
            Move-Item -LiteralPath $child.FullName -Destination $Staging
        }
        Remove-Item -Force -LiteralPath $top
    }
    catch {
        return [PSCustomObject]@{ Version = $null; Why = "could not unpack ${name}: $($_.Exception.Message)" }
    }
    $answer = Get-JigNodeVersionOf -Node (Join-Path $Staging 'node.exe')
    if ($answer -ne $version) {
        $shown = if ($answer) { $answer } else { 'nothing' }
        return [PSCustomObject]@{ Version = $null; Why = "the unpacked node.exe does not run here (answers '$shown', wanted $version)" }
    }
    try {
        Set-Content -LiteralPath (Join-Path $Staging '.jig-runtime') -Value "$name $($pick.Sha256)" -Encoding ASCII
        # Checked again just before the rename: another run may have placed
        # one meanwhile, and Move-Item onto a folder moves into it.
        if (Get-Item -LiteralPath $Runtime -Force -ErrorAction SilentlyContinue) {
            return [PSCustomObject]@{ Version = $null; Why = "$Runtime appeared while this run was fetching Node; another install may be running" }
        }
        Move-Item -LiteralPath $Staging -Destination $Runtime
    }
    catch {
        return [PSCustomObject]@{ Version = $null; Why = "could not move Node to ${Runtime}: $($_.Exception.Message)" }
    }
    return [PSCustomObject]@{ Version = $version; Why = $null }
}

# Install-JigNodeRuntime -InstallDir <root> -- nothing to do when the system's
# Node is new enough or <root>\runtime already holds one that is (it is kept,
# never refreshed: a running runtime\node.exe cannot be replaced, and a newer
# LTS is a task of its own); a runtime that is there but not usable is left
# alone and said so.
function Install-JigNodeRuntime {
    param([Parameter(Mandatory)][string]$InstallDir)
    $runtime = Join-Path $InstallDir 'runtime'
    $systemNode = 'missing'
    $command = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        $found = Get-JigNodeVersionOf -Node $command.Source
        if ($found) {
            if (Test-JigNodeNewEnough -Version $found) {
                Write-JigResult "found: node v$found ($($command.Source))"
                return
            }
            $systemNode = "v$found, older than 24.15 (25.7 on the 25 line)"
        }
        else {
            $systemNode = 'not working'
        }
    }

    if (Get-Item -LiteralPath $runtime -Force -ErrorAction SilentlyContinue) {
        $kept = $null
        $exe = Join-Path $runtime 'node.exe'
        if (Test-Path -LiteralPath $exe -PathType Leaf) { $kept = Get-JigNodeVersionOf -Node $exe }
        if ($kept -and (Test-JigNodeNewEnough -Version $kept)) {
            Write-JigResult "kept: $runtime (node v$kept)"
        }
        else {
            Write-JigNodeProblem -InstallDir $InstallDir -SystemNode $systemNode `
                -Why "$runtime holds no node.exe that runs and is 24.15 or later, and is left as it is"
        }
        return
    }

    $arch6432 = $env:PROCESSOR_ARCHITEW6432
    $platform = Get-JigNodePlatform -Arch $env:PROCESSOR_ARCHITECTURE -Arch6432 $arch6432
    if (-not $platform.Platform) {
        Write-JigNodeProblem -InstallDir $InstallDir -SystemNode $systemNode -Why $platform.Reason
        return
    }

    $tmp = Join-Path $env:TEMP "jig-install-node-$PID"
    $staging = Join-Path $InstallDir ".runtime.new-$PID"
    try {
        $placed = Publish-JigNodeRuntime -Platform $platform.Platform -Runtime $runtime -Tmp $tmp -Staging $staging
    }
    finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue }
        if (Test-Path -LiteralPath $staging) { Remove-Item -Recurse -Force -LiteralPath $staging -ErrorAction SilentlyContinue }
    }
    if ($placed.Version) {
        Write-JigResult "placed: Node v$($placed.Version) in $runtime"
    }
    else {
        Write-JigNodeProblem -InstallDir $InstallDir -SystemNode $systemNode -Why $placed.Why
    }
}

# Remove-JigNodeRuntime -InstallDir <root> -- -Uninstall's part: <root>\runtime
# goes only when it is a folder, not a link, carrying the .jig-runtime marker
# the installer wrote; anything else stays, and so does the root that holds it.
function Remove-JigNodeRuntime {
    param([Parameter(Mandatory)][string]$InstallDir)
    $runtime = Join-Path $InstallDir 'runtime'
    $item = Get-Item -LiteralPath $runtime -Force -ErrorAction SilentlyContinue
    if (-not $item) { return }
    $isLink = (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    if ($item.PSIsContainer -and (-not $isLink) -and
        (Test-Path -LiteralPath (Join-Path $runtime '.jig-runtime') -PathType Leaf)) {
        Remove-Item -Recurse -Force -LiteralPath $runtime
        Write-JigResult "removed: $runtime"
    }
    else {
        Write-JigResult -Level warn "left in place (not a Node runtime that Jig placed): $runtime"
    }
}

# Remove-JigCompileCache -InstallDir <root> -- -Uninstall's part: <root>\cache,
# where scripts\jig keeps Node's compile cache of the bundle
# (adr-20261209-a-release-carries-the-bundle-on-a-commit-of-its-own). It goes
# only when it is a folder, not a link, holding nothing but Node's own folders
# (one per Node version, named v<version>-...); anything else stays, and so
# does the root that holds it.
function Remove-JigCompileCache {
    param([Parameter(Mandatory)][string]$InstallDir)
    $cache = Join-Path $InstallDir 'cache'
    $item = Get-Item -LiteralPath $cache -Force -ErrorAction SilentlyContinue
    if (-not $item) { return }
    $isLink = (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
    $foreign = @()
    if ($item.PSIsContainer -and (-not $isLink)) {
        $foreign = @(Get-ChildItem -LiteralPath $cache -Force | Where-Object { (-not $_.PSIsContainer) -or ($_.Name -notmatch '^v[0-9]') })
    }
    if ($item.PSIsContainer -and (-not $isLink) -and $foreign.Count -eq 0) {
        Remove-Item -Recurse -Force -LiteralPath $cache
        Write-JigResult "removed: $cache"
    }
    else {
        Write-JigResult -Level warn "left in place (not the compile cache Jig keeps): $cache"
    }
}

# Remove-JigStaleBinLink <scripts-dir> -- where links cannot be made now, a
# `jig` link left in the bin directory from a time they could still names an
# older version, and Git Bash finds it before the version's scripts directory
# whenever the bin directory comes first on PATH. The bin directory itself
# stays on PATH (other tools live there); only that link goes, and only when
# it points into the install root's scripts or a version's (the same test
# -Uninstall uses).
function Remove-JigStaleBinLink {
    param([Parameter(Mandatory)][string]$Dir)
    $installDir = Join-Path $env:USERPROFILE '.local\share\jig'
    $roots = Get-JigInstallRoots -InstallDir $installDir -Entries @($Dir)
    $binJig = Join-Path (Join-Path $env:USERPROFILE '.local\bin') 'jig'
    if (Test-JigLinkIntoRoot -Path $binJig -InstallDir $roots -Tail 'scripts\jig') {
        (Get-Item -LiteralPath $binJig -Force).Delete()
        Write-JigResult "removed the link to an older version: $binJig"
    }
}

# --- between steps 5 and 6: is this Jig a release? ----------------------------
#
# A copy-mode project takes released code only, and `jig init` refuses any
# other source unless --unreleased names it on purpose
# (adr-20261106-copy-mode-projects-take-released-code-only). `-Ref main`
# installs exactly such a source, so the project step is decided here, before
# a folder is created, a repository made or a global git identity set --
# never discovered as a failed `jig init` at the end of it.
#
# The question is put to the installed jig, not to -Ref: `jig version` run
# from a framework checkout prints `X.Y.Z+<sha>` (or `X.Y.Z+unknown`) exactly
# when `jig init` would refuse it, and that name arrived in the same change as
# the refusal and the flag. A jig that predates them prints the plain number
# on any branch, takes any source, and has no --unreleased to pass -- so a
# branch name alone would ask the wrong question there.

# Get-JigInstalledVersion -- the version the installed jig reports, without
# its `jig ` prefix, or $null when it printed no such line.
function Get-JigInstalledVersion {
    param(
        [Parameter(Mandatory)][string]$BashExe,
        [Parameter(Mandatory)][string]$JigScriptPath
    )
    $result = Invoke-JigCommand -BashExe $BashExe -JigScriptPath $JigScriptPath -JigArgs @('version')
    $line = @($result.Output) | ForEach-Object { "$_".Trim() } |
        Where-Object { $_ -match '^jig \S+$' } | Select-Object -Last 1
    if (-not $line) { return $null }
    return $line.Substring(4)
}

# Test-JigUnreleasedVersion <version> -- whether <version> names unreleased
# code: it carries a build part, `+<sha>` or `+unknown`.
function Test-JigUnreleasedVersion {
    param([string]$Version)
    return ([bool]$Version) -and $Version.Contains('+')
}

# Get-JigUnreleasedNotice -- what is said before the question, in the words
# install.sh uses for the same fact, then what the person can do about it.
#
# The way back to a release is a checkout of its tag in <install-dir>, not a
# repeat run without -Ref: install.sh keeps a checkout that is on a branch on
# that branch and only fast-forwards it, so the installer run again would
# land exactly where this one did.
function Get-JigUnreleasedNotice {
    param(
        [Parameter(Mandatory)][string]$Version,
        [string]$Ref,
        [string]$InstallDir
    )
    $where = if ($Ref) { "$Ref, $Version" } else { $Version }
    $release = 'v' + $Version.Split('+')[0]
    $lines = @(
        "This Jig is on the development channel ($where), not a release.",
        'A project takes files from it only on purpose:',
        '    jig init --unreleased'
    )
    if ($InstallDir) {
        $lines += 'For a project you work in, put Jig back on its release first:'
        $lines += "    git -C `"$InstallDir`" checkout $release"
    }
    return $lines -join "`n"
}

# Confirm-JigUnreleasedProject -- the notice, then the question, defaulting to
# no. -Yes takes the default and is not consent: unreleased code goes into a
# project only when the person typed yes to exactly that.
function Confirm-JigUnreleasedProject {
    param(
        [Parameter(Mandatory)][string]$Version,
        [string]$Ref,
        [string]$InstallDir,
        [bool]$Yes
    )
    $notice = Get-JigUnreleasedNotice -Version $Version -Ref $Ref -InstallDir $InstallDir
    if (Test-JigTerminal) {
        Write-JigBlock -Level warn -Text $notice
    }
    else {
        Write-Host ''
        Write-Host $notice -ForegroundColor Yellow
    }
    return (Read-JigConfirm -Prompt 'Set up a project with this unreleased Jig anyway?' -Yes $Yes -DefaultNo)
}

# --- step 6: the first project -----------------------------------------------

# Invoke-JigGitOrThrow <git-exe> <description> <git-args> -- runs git
# through Invoke-JigNative and throws a plain-English message -- the step
# being attempted plus git's own last line of output -- on a non-zero exit,
# instead of silently continuing with a half-finished repository. Every git
# call in Initialize-JigProject that is *not* allowed to fail (unlike, say,
# checking whether a folder is already a repository, or whether an identity
# is already set) goes through here.
function Invoke-JigGitOrThrow {
    param(
        [Parameter(Mandatory)][string]$GitExe,
        [Parameter(Mandatory)][string]$Description,
        [Parameter(Mandatory)][string[]]$GitArgs
    )
    $result = Invoke-JigNative -FilePath $GitExe -NativeArgs $GitArgs
    if ($result.ExitCode -ne 0) {
        $lastLine = $result.Output | Select-Object -Last 1
        throw "$Description`: $lastLine"
    }
    return $result.Output
}

# Read-JigConfirm <prompt> -- a yes/no question, defaulting to yes and
# skipped (answered yes) under -Yes (design.md D2: at most four questions,
# and -Yes takes every default; one more comes before them when the
# installed Jig is unreleased, Confirm-JigUnreleasedProject).
#
# -DefaultNo turns the default around, for a question whose yes is consent
# to something the person must choose on purpose: the prompt reads [y/N], an
# empty answer is no, and -Yes -- which takes every default -- answers no
# without asking.
function Read-JigConfirm {
    param(
        [Parameter(Mandatory)][string]$Prompt,
        [bool]$Yes,
        [switch]$DefaultNo
    )
    $default = -not $DefaultNo
    if ($Yes) {
        return $default
    }
    if (Test-JigTerminal) { Write-JigLevelWord 'ask' }
    $choices = if ($default) { '[Y/n]' } else { '[y/N]' }
    $answer = Read-Host "$Prompt $choices"
    if ([string]::IsNullOrWhiteSpace($answer)) {
        return $default
    }
    return $answer -match '^[Yy]'
}

function Read-JigValue {
    param(
        [Parameter(Mandatory)][string]$Prompt,
        [string]$Default
    )
    $label = if ($Default) { "$Prompt [$Default]" } else { $Prompt }
    if (Test-JigTerminal) { Write-JigLevelWord 'ask' }
    $val = Read-Host $label
    if ([string]::IsNullOrWhiteSpace($val)) {
        return $Default
    }
    return $val
}

# Get-JigComparablePath <path> -- one spelling for comparing two paths: full,
# backslashed, lowercased, without a trailing separator. git prints
# C:/Users/..., every path PowerShell builds is C:\Users\..., and a guard
# built on a comparison of the two refuses the wrong folders unless both
# sides are spelled the same way first. The trailing separator goes
# unconditionally, so a drive root is "c:" on both sides of a comparison
# rather than "c:\" on one and "c:" on the other.
function Get-JigComparablePath {
    param([Parameter(Mandatory)][string]$Path)
    $full = Get-JigFullPathOrNull -Path $Path
    if (-not $full) { return $null }
    return $full.TrimEnd('\').ToLowerInvariant()
}

# Get-JigFullPathOrNull <path> -- GetFullPath, or $null when this path cannot
# be made a full Windows path. Every caller here compares paths or prints
# them, and a half-translated path is worse than none: $env:HOME under Git
# Bash can read /c/Users/me, which GetFullPath turns into <cwd drive>\c\Users\me
# -- a folder nobody meant, silently compared against.
function Get-JigFullPathOrNull {
    param([Parameter(Mandatory)][string]$Path)
    try {
        return [System.IO.Path]::GetFullPath($Path.Replace('/', '\'))
    }
    catch {
        return $null
    }
}

# Test-JigPathBelow -Parent <p> -Child <c> -- whether <c> lies strictly below
# <p>. Both are already in Get-JigComparablePath's spelling, so this is a
# prefix test and not a filesystem walk; "c:" + "\" is what makes a drive
# root the parent of everything on it.
function Test-JigPathBelow {
    param(
        [Parameter(Mandatory)][string]$Parent,
        [Parameter(Mandatory)][string]$Child
    )
    return $Child.StartsWith($Parent + '\', [System.StringComparison]::Ordinal)
}

# Invoke-JigGitLocationProbe -GitExe <git> -In <dir> -GitArgs <args> -- a git
# call whose answer must be about <dir> and nothing else, with the variables
# that can answer in git's place taken out of the environment for the length of
# it. This is `jig_clear_git_location_env` (scripts/lib/common.sh) in
# PowerShell, and it exists for the same reason: with GIT_DIR set and no
# GIT_WORK_TREE, git calls the current directory the top of a work tree, so
# `rev-parse --show-toplevel` succeeds for every folder on the disk -- which
# here would refuse every folder a person could name, with no way out.
# GIT_CEILING_DIRECTORIES is the mirror of it, hiding a repository that is
# really there.
function Invoke-JigGitLocationProbe {
    param(
        [Parameter(Mandatory)][string]$GitExe,
        [Parameter(Mandatory)][string]$In,
        [Parameter(Mandatory)][string[]]$GitArgs
    )
    $names = @(
        'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR',
        'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
        'GIT_INDEX_FILE', 'GIT_NAMESPACE',
        'GIT_CEILING_DIRECTORIES', 'GIT_DISCOVERY_ACROSS_FILESYSTEM'
    )
    $saved = @{}
    foreach ($name in $names) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    }
    try {
        foreach ($name in $names) {
            if ($null -ne $saved[$name]) {
                [Environment]::SetEnvironmentVariable($name, $null, 'Process')
            }
        }
        return Invoke-JigNative -FilePath $GitExe -NativeArgs (@('-C', $In) + $GitArgs)
    }
    finally {
        foreach ($name in $names) {
            if ($null -ne $saved[$name]) {
                [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
            }
        }
    }
}

# Get-JigNearestExistingAncestor <path> -- the closest ancestor of <path>
# that exists, or $null. A candidate project folder does not have to exist
# yet, and `git -C` cannot answer about a directory it cannot enter, so the
# question about repositories below is put where it can be answered.
function Get-JigNearestExistingAncestor {
    param([Parameter(Mandatory)][string]$Path)
    $current = Split-Path -Parent $Path
    while ($current) {
        if (Test-Path -LiteralPath $current -PathType Container) {
            return $current
        }
        $next = Split-Path -Parent $current
        if ($next -eq $current) {
            return $null
        }
        $current = $next
    }
    return $null
}

# Get-JigProjectDirRefusal -Path <dir> -GitExe <git> -- the one decision
# about a candidate project directory: the text of a refusal, or $null when
# the directory may be used. It prints nothing and creates nothing.
#
# Why a refusal and not a warning: `irm ... | iex` from a fresh PowerShell
# leaves the current directory in the user's profile, Q1 offered exactly that
# as its default, and Q2 ("make this folder a git repository?") defaulted to
# yes -- so the *default* path through this installer turned a whole profile
# into a repository and staged everything in it, documents and keys included,
# for the one user who by definition cannot undo it, in their first minute
# with jig. A warning printed into a piped one-liner is not read.
#
# Refused:
#   1. the home folder itself;
#   2. any folder that contains it (C:\Users, and the root of the system
#      drive);
#   3. the root of a drive or of a UNC share -- D:\ contains no home folder,
#      so case 2 does not cover it -- unless it is itself the root of an
#      existing repository (case 4's exception below reaches this one too:
#      a `subst` drive, a volume, or a share kept for one project);
#   4. a folder inside a repository whose root is some other folder.
#
# Allowed, and each of these is a case this must stay silent about: an
# ordinary new or empty folder, including one deep inside the profile
# (C:\Users\me\projects\app -- that is the way out of a refusal); and a
# folder that *is* a repository root, which is the everyday "add jig to the
# project I already have" case this installer has always handled by never
# committing into a repository it did not create -- including when that
# folder is also the root of a drive or a UNC share (case 3). It is not an
# exception for the home folder (case 1): $HOME being a repository -- see
# below -- still gets no help from `git init` never running.
#
# Case 1 deliberately does not ask whether this run would be the one to
# `git init`. When $HOME is itself a repository -- dotfiles, which is
# common -- nothing here runs `git init` or `git add`, and `jig init` still
# writes .ai\, AGENTS.md and CLAUDE.md into the profile, because it writes at
# the repository root (scripts/lib/common.sh, jig_require_repo).
#
# Nothing below reads -Yes, and nothing below is reached only when -Yes is
# absent. -Yes means "take every default answer"; it is not consent to this,
# and a flag that agrees with questions must not be able to turn a refusal
# off.
#
# The comparison of a folder with the home folder is textual, after
# normalisation, so a different spelling of the same folder -- an 8.3 short
# name, a subst'ed drive -- is not caught. This guards the person who did not
# mean to, not one who is trying to get past it.
function Get-JigProjectDirRefusal {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$GitExe
    )

    $full = Get-JigFullPathOrNull -Path $Path
    if (-not $full) {
        return "Refusing to set up a project in a folder this computer cannot resolve: $Path"
    }
    $candidate = Get-JigComparablePath $full
    if (-not $candidate) {
        return "Refusing to set up a project in a folder this computer cannot resolve: $Path"
    }
    # The root of a drive keeps its separator: "C:" names the current
    # directory on C: to a reader and to Windows both, and this string is only
    # ever shown.
    $shown = $full
    if ($full -ne [System.IO.Path]::GetPathRoot($full)) {
        $shown = $full.TrimEnd('\')
    }

    # Where to go instead. A folder under the home directory is the answer to
    # every one of cases 1 to 3, and it is also what the person was almost
    # certainly after.
    $exampleBase = $full.TrimEnd('\')
    foreach ($homePath in @($env:USERPROFILE, $env:HOME)) {
        if ([string]::IsNullOrWhiteSpace($homePath)) { continue }
        $homeFull = Get-JigFullPathOrNull -Path $homePath
        if ($homeFull) {
            $exampleBase = $homeFull.TrimEnd('\')
            break
        }
    }
    $howToProceed = @(
        'Make a folder for the project and set it up there, for example:',
        "    mkdir $exampleBase\my-project",
        "    cd $exampleBase\my-project",
        '    jig init'
    )
    $installed = 'jig itself is installed and ready; only this last step stopped.'

    foreach ($homePath in @($env:USERPROFILE, $env:HOME)) {
        if ([string]::IsNullOrWhiteSpace($homePath)) { continue }
        $homeDir = Get-JigComparablePath $homePath
        if (-not $homeDir) { continue }
        if ($candidate -eq $homeDir) {
            return (@(
                "Refusing to set up a project in your home folder: $shown",
                'That would make your whole profile a git repository and stage everything in it.',
                $installed
            ) + $howToProceed) -join "`n"
        }
        if (Test-JigPathBelow -Parent $candidate -Child $homeDir) {
            return (@(
                "Refusing to set up a project in a folder that contains your home folder: $shown",
                'That would make every profile under it part of one git repository.',
                $installed
            ) + $howToProceed) -join "`n"
        }
    }

    # Case 4, and both halves of it are decided without reading a word of
    # git's output. Invoke-JigNative deliberately merges stderr into Output,
    # so a single warning line -- `warning: unable to access
    # '<HOME>/.gitconfig'`, `detected dubious ownership` -- would be read as
    # an answer. Joined output that no longer says `true` would let a folder
    # inside somebody else's repository through, which is the harm this
    # function exists to stop, and joined output that is no longer empty would
    # refuse a repository root, which is the everyday case it must allow. So:
    #
    #   inside a work tree -- `rev-parse --show-toplevel`'s exit code, which
    #   is non-zero outside one and says nothing about spelling;
    #   the root of that work tree -- whether this folder holds .git itself,
    #   a directory for an ordinary repository and a file for a worktree.
    #
    # Comparing the folder with `--show-toplevel`'s text would be a guess at
    # one spelling of a path that git writes C:/Users/... and PowerShell
    # writes C:\Users\..., and that a Windows profile also has an 8.3 form
    # of; it would refuse a repository root reached either other way.
    #
    # This runs before the drive/share-root check below on purpose: whether
    # the candidate is its own repository root decides that check too. A
    # `subst` drive or a volume kept for one project, or a `\\server\share`
    # holding one, is the root of a drive or share *and* an existing
    # repository's root in the same breath, and the danger the drive/share
    # check exists for -- `git init` and a first commit sweeping in
    # everything on it -- does not arise there, exactly as it does not arise
    # for an ordinary folder that is already a repository root.
    $askIn = $null
    $mustBeBelow = $false
    if (Test-Path -LiteralPath $full -PathType Container) {
        $askIn = $full
    }
    else {
        # A folder that does not exist yet cannot already be a repository
        # root, so being inside a work tree at all is enough to refuse it.
        $askIn = Get-JigNearestExistingAncestor -Path $full
        $mustBeBelow = $true
    }
    $isItsOwnRoot = $false
    if ($askIn) {
        $probe = Invoke-JigGitLocationProbe -GitExe $GitExe -In $askIn -GitArgs @('rev-parse', '--show-toplevel')
        $insideWorkTree = ($probe.ExitCode -eq 0)
        $isItsOwnRoot = (-not $mustBeBelow) -and (Test-Path -LiteralPath (Join-Path $full '.git'))
        if ($insideWorkTree -and (-not $isItsOwnRoot)) {
            # Only the message reads git's text, and a reply that does not
            # look like a path costs a worse sentence, not a wrong decision.
            $top = ''
            foreach ($line in @($probe.Output)) {
                $text = "$line".Trim()
                if ($text -and (($text -match '^[A-Za-z]:[\\/]') -or $text.StartsWith('/') -or $text.StartsWith('\\'))) {
                    $top = $text.Replace('/', '\')
                }
            }
            if (-not $top) { $top = 'that repository' }
            return @(
                "Refusing to set up a project inside another git repository: $shown",
                "Its repository root is $top, and that is where jig would write .ai\, AGENTS.md",
                'and CLAUDE.md -- not into the folder you named.',
                $installed,
                "Set jig up in $top itself, or in a folder outside that repository."
            ) -join "`n"
        }
    }

    # "Drive" is what a person calls C:\; a UNC share root reaches the same
    # comparison and is not one. Not refused when the drive or share root is
    # itself an existing repository's root ($isItsOwnRoot, just above): see
    # the comment on case 4 for why.
    $rootPath = [System.IO.Path]::GetPathRoot($full)
    $root = Get-JigComparablePath $rootPath
    if ($root -and ($candidate -eq $root) -and (-not $isItsOwnRoot)) {
        $rootKind = 'the root of a drive'
        if ($rootPath.StartsWith('\\')) { $rootKind = 'the root of a network share' }
        return (@(
            "Refusing to set up a project in ${rootKind}: $shown",
            'That would make everything on it part of one git repository.',
            $installed
        ) + $howToProceed) -join "`n"
    }

    return $null
}

# Initialize-JigProject -- REQ-8..11 / design.md D2, at most four questions
# (the unreleased-Jig question, when there is one, is asked before it).
# Returns the project directory jig was set up in, or $null when it was
# skipped (declined git-init, or the "set up jig?" question was declined).
# -Unreleased passes --unreleased to `jig init`: only after the person said
# yes to it in Confirm-JigUnreleasedProject, never on a default.
function Initialize-JigProject {
    param(
        [string]$Project,
        [bool]$Yes,
        [string]$GitName,
        [string]$GitEmail,
        [bool]$SessionHook = $true,
        [bool]$Unreleased = $false,
        [Parameter(Mandatory)][string]$GitExe,
        [Parameter(Mandatory)][string]$BashExe,
        [Parameter(Mandatory)][string]$JigScriptPath
    )

    # Q1: project folder, and the one answer this installer will not take.
    #
    # Every candidate goes through Get-JigProjectDirRefusal, whichever way it
    # arrived -- -Project, the current directory under -Yes, or an answer
    # typed here -- and a refused folder is never assigned to $projectDir, so
    # nothing below it (New-Item, `git init`, `jig init`, `git add -A`, the
    # first commit) can reach it.
    #
    # Interactively the refusal is printed and the question asked again, up to
    # three times. That is still a refusal and not a warning: no answer makes
    # a refused folder acceptable, and the run that meets this is the default
    # `irm ... | iex` one, where ending the run over the first Enter would
    # send a first-time user back to pasting the line again. A current
    # directory that is itself refused is not offered as the default either --
    # offering what we are about to reject is how a person learns to stop
    # reading what the installer prints.
    #
    # With -Project or -Yes there is nothing to ask again, so the refusal
    # throws: Install-Jig catches it, prints it red and exits 1.
    $cwdPath = (Get-Location).Path
    # Only asked when the current directory can actually become the answer:
    # with -Project it never is, and the probe runs git for nothing.
    $cwdRefusal = $null
    if (-not $Project) {
        $cwdRefusal = Get-JigProjectDirRefusal -Path $cwdPath -GitExe $GitExe
    }
    # At a terminal a refusal the question follows is a warn block -- the run
    # goes on and waits for the person -- and one that ends the run is the
    # fail block Install-Jig prints.
    if ((-not $Project) -and (-not $Yes) -and $cwdRefusal) {
        Write-Host ''
        if (Test-JigTerminal) {
            Write-JigBlock -Level warn -Text ($cwdRefusal + "`n`n" + 'Type a folder to use instead; it does not have to exist yet.')
        }
        else {
            Write-Host $cwdRefusal -ForegroundColor Red
            Write-Host ''
            Write-Host 'Type a folder to use instead; it does not have to exist yet.'
        }
    }
    $projectDir = $null
    $refusedAnswers = 0
    while (-not $projectDir) {
        $refusal = $null
        if ($Project) { $candidate = $Project }
        elseif ($Yes) { $candidate = $cwdPath }
        elseif ($cwdRefusal) { $candidate = Read-JigValue -Prompt 'Project folder' }
        else { $candidate = Read-JigValue -Prompt 'Project folder' -Default $cwdPath }

        if ([string]::IsNullOrWhiteSpace($candidate)) {
            $refusal = 'A folder is needed, and there is no default here: type one.'
        }
        else {
            $candidate = Get-JigFullPathOrNull -Path $candidate
            if (-not $candidate) {
                $refusal = 'That is not a folder name this computer can use: type another.'
            }
            else {
                $refusal = Get-JigProjectDirRefusal -Path $candidate -GitExe $GitExe
            }
        }

        if (-not $refusal) {
            $projectDir = $candidate
            break
        }
        if ($Project -or $Yes) {
            throw $refusal
        }
        $refusedAnswers++
        if ($refusedAnswers -ge 3) {
            throw ($refusal + "`n" + 'No project was set up: three folders in a row could not be used.')
        }
        Write-Host ''
        if (Test-JigTerminal) {
            Write-JigBlock -Level warn -Text $refusal
        }
        else {
            Write-Host $refusal -ForegroundColor Red
        }
    }
    if (-not (Test-Path -LiteralPath $projectDir)) {
        New-Item -ItemType Directory -Path $projectDir -Force | Out-Null
    }

    # What was here before jig touched anything (REQ-9: shown before the
    # first commit swallows it into history), captured now so later steps
    # (git init, jig init) cannot already have added to it.
    $preExisting = @(Get-ChildItem -LiteralPath $projectDir -Recurse -Force -File -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '\\\.git(\\|$)' } |
        ForEach-Object { $_.FullName.Substring($projectDir.Length).TrimStart('\', '/') })

    # Q2: make it a git repository.
    $repoCheck = Invoke-JigNative -FilePath $GitExe -NativeArgs @('-C', $projectDir, 'rev-parse', '--is-inside-work-tree')
    $isRepo = ($repoCheck.ExitCode -eq 0)
    $repoCreatedThisRun = $false
    if (-not $isRepo) {
        Write-Host ''
        if (Read-JigConfirm -Prompt 'Make this folder a git repository?' -Yes $Yes) {
            Invoke-JigGitOrThrow -GitExe $GitExe -Description "Could not create the git repository in $projectDir" `
                -GitArgs @('-C', $projectDir, 'init', '-b', 'main') | Out-Null
            $repoCreatedThisRun = $true
            $isRepo = $true
        }
    }
    if (-not $isRepo) {
        Write-JigResult -Level warn 'skipped: jig needs a git repository'
        return $null
    }

    # Q3: git identity, only if not already set (never overwritten). A
    # missing identity is expected and not an error, so these two reads go
    # straight through Invoke-JigNative rather than Invoke-JigGitOrThrow.
    $nameResult = Invoke-JigNative -FilePath $GitExe -NativeArgs @('-C', $projectDir, 'config', '--get', 'user.name')
    $emailResult = Invoke-JigNative -FilePath $GitExe -NativeArgs @('-C', $projectDir, 'config', '--get', 'user.email')
    $name = ($nameResult.Output -join "`n").Trim()
    $email = ($emailResult.Output -join "`n").Trim()
    if (-not $name) {
        if ($GitName) { $name = $GitName }
        elseif ($Yes) { $name = $env:USERNAME }
        else { $name = Read-JigValue -Prompt 'Git user.name (global, for every repository)' -Default $env:USERNAME }
        if ($name) {
            Invoke-JigGitOrThrow -GitExe $GitExe -Description 'Could not set your global git user.name' `
                -GitArgs @('config', '--global', 'user.name', $name) | Out-Null
        }
    }
    if (-not $email) {
        if ($GitEmail) { $email = $GitEmail }
        elseif ($Yes) { $email = "$env:USERNAME@example.com" }
        else { $email = Read-JigValue -Prompt 'Git user.email (global, for every repository)' -Default "$env:USERNAME@example.com" }
        if ($email) {
            Invoke-JigGitOrThrow -GitExe $GitExe -Description 'Could not set your global git user.email' `
                -GitArgs @('config', '--global', 'user.email', $email) | Out-Null
            Write-JigResult "global git identity: user.email=$email (change with: git config --global user.email <address>)"
        }
    }

    # Q4: set up jig. What it adds is said before the question, the session
    # hook above all: it runs `jig housekeeping` -- which can move and later
    # delete task workspaces -- in the background at every Claude Code
    # session start, and a user who is not told cannot know to look for it.
    Write-Host ''
    $explained = @(
        'Setting up jig adds .ai\, AGENTS.md, CLAUDE.md and the jig skills to this folder.',
        'It also connects a check hook in .claude\settings.json (Claude Code) and .codex\hooks.json (Codex),',
        'creating the files if they are not there: it runs your project''s own linter and type check on each',
        'file the agent edits and tells the agent what fails; it changes no file and runs no test.',
        'Remove its entry from the file to turn it off; jig upgrade does not add it back.',
        'Codex asks you to approve the hook in /hooks before it runs it.'
    )
    $initArgs = @('init')
    if ($SessionHook) {
        $explained += @(
            'It also adds a Claude Code session hook to .claude\settings.json: at the start',
            'of each session it runs `jig housekeeping` in the background, which moves the',
            'workspaces of merged or long-abandoned tasks to trash and later deletes them.',
            'Run the installer with -NoSessionHook to leave the session hooks out.'
        )
        $initArgs += '--session-hook'
    }
    if ($Unreleased) {
        # Consent was given before the folder question
        # (Confirm-JigUnreleasedProject); this only says what it means here.
        $explained += 'Its files come from unreleased Jig (jig init --unreleased), and the project records that.'
        $initArgs += '--unreleased'
    }
    Write-JigIndented -Lines $explained
    if (-not (Read-JigConfirm -Prompt 'Set up jig in this folder?' -Yes $Yes)) {
        return $projectDir
    }
    $initResult = Invoke-JigCommand -BashExe $BashExe -JigScriptPath $JigScriptPath `
        -WorkingDirectory $projectDir -JigArgs $initArgs
    $initResult.Output | ForEach-Object { Write-Host $_ }
    if ($initResult.ExitCode -ne 0) {
        throw "jig init failed in $projectDir"
    }

    # First commit, only when this run created the repository (never into
    # an existing one -- design.md D2: the installer never commits into a
    # repository it did not create).
    if ($repoCreatedThisRun) {
        if ($preExisting.Count -gt 0) {
            $listed = @($preExisting | Select-Object -First 5 | ForEach-Object { "  $_" })
            if (Test-JigTerminal) {
                Write-JigBlock -Level warn -Text ((@("$($preExisting.Count) existing file(s) will be included in the first commit:") + $listed) -join "`n")
            }
            else {
                Write-Host "$($preExisting.Count) existing file(s) will be included in the first commit:"
                $listed | ForEach-Object { Write-Host $_ }
            }
        }
        Invoke-JigGitOrThrow -GitExe $GitExe -Description "Could not stage files in $projectDir" `
            -GitArgs @('-C', $projectDir, 'add', '-A') | Out-Null

        # Executable bits git on Windows cannot record from the filesystem
        # (core.fileMode is false there): set them explicitly in the index
        # for jig's own entry points (D8/REQ-15), so macOS/Linux
        # collaborators who clone this repository do not inherit 100644.
        $execPaths = [System.Collections.Generic.List[string]]::new()
        $execPaths.Add('.ai/scripts/jig')
        $execPaths.Add('.ai/scripts/jig-session-hook')
        $profilesDir = Join-Path $projectDir '.ai\profiles'
        if (Test-Path -LiteralPath $profilesDir) {
            Get-ChildItem -LiteralPath $profilesDir -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                if (Test-Path -LiteralPath (Join-Path $_.FullName 'verify.sh')) {
                    $execPaths.Add(".ai/profiles/$($_.Name)/verify.sh")
                }
            }
        }
        foreach ($p in $execPaths) {
            if (Test-Path -LiteralPath (Join-Path $projectDir $p)) {
                Invoke-JigGitOrThrow -GitExe $GitExe -Description "Could not mark $p executable in $projectDir" `
                    -GitArgs @('-C', $projectDir, 'add', '--chmod=+x', '--', $p) | Out-Null
            }
        }
        Invoke-JigGitOrThrow -GitExe $GitExe -Description "Could not create the first commit in $projectDir" `
            -GitArgs @('-C', $projectDir, 'commit', '-q', '-m', 'Initial commit') | Out-Null
    }

    return $projectDir
}

# --- step 7: doctor -----------------------------------------------------------

function Invoke-JigDoctorCheck {
    param(
        [Parameter(Mandatory)][string]$BashExe,
        [Parameter(Mandatory)][string]$JigScriptPath,
        [string]$ProjectDir
    )
    # At a terminal doctor is asked for its terminal form -- what needs the
    # person first, the passing checks in one line -- without colour: its
    # colour is escape codes, which an old console prints as text.
    $saved = @{ JIG_TERMINAL = $env:JIG_TERMINAL; NO_COLOR = $env:NO_COLOR }
    if (Test-JigTerminal) {
        $env:JIG_TERMINAL = '1'
        $env:NO_COLOR = '1'
    }
    try {
        $result = Invoke-JigCommand -BashExe $BashExe -JigScriptPath $JigScriptPath `
            -WorkingDirectory $ProjectDir -JigArgs @('doctor')
    }
    finally {
        foreach ($name in @($saved.Keys)) {
            [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process')
        }
    }
    $result.Output | ForEach-Object { Write-Host $_ }
}

# --- -Uninstall ----------------------------------------------------------------

# Get-JigVersionDirRefusal <dir> <git-exe> -- why a directory under versions/
# must not be removed, or $null when it is a clean checkout of Jig: not a link
# (a junction or symbolic link would be followed by Remove-Item -Recurse in
# Windows PowerShell 5.1, into whatever it names), the root of a jig source
# tree, and a `git status` git could read that lists nothing, untracked files
# included (as install.sh's prune asks).
function Get-JigVersionDirRefusal {
    param(
        [Parameter(Mandatory)][string]$Dir,
        [string]$GitExe
    )
    $item = Get-Item -LiteralPath $Dir -Force -ErrorAction SilentlyContinue
    if (-not $item) {
        return 'it cannot be read'
    }
    if (([int]$item.Attributes -band [int][System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        return 'it is a link'
    }
    if (-not $item.PSIsContainer) {
        return 'it is not a directory'
    }
    $isSourceRoot = (
        (Test-Path -LiteralPath (Join-Path $Dir 'scripts\jig')) -and
        (Test-Path -LiteralPath (Join-Path $Dir 'skills')) -and
        (Test-Path -LiteralPath (Join-Path $Dir 'templates'))
    )
    if (-not $isSourceRoot) {
        return 'it is not a jig checkout'
    }
    if (-not $GitExe) {
        return 'git is not available to verify it is unmodified'
    }
    $statusResult = Invoke-JigNative -FilePath $GitExe `
        -NativeArgs @('-C', $Dir, 'status', '--porcelain', '--untracked-files=all')
    if ($statusResult.ExitCode -ne 0 -or $statusResult.Output.Count -gt 0) {
        return 'it has local changes or is not a git checkout'
    }
    return $null
}

# Uninstall-JigFramework -- the exact reverse of a default install.sh run
# (install.ps1 never passes --install-dir/--bin-dir, so these are always
# the two places to look). Removes the User PATH entries Jig made (the bin
# directory, and the scripts directory of the install root or of any version
# under it) unconditionally (a PATH edit is always reversible); removes
# ~/.local/bin/jig only when it is actually a link into the install root's
# scripts or a version's; and removes the install directory only when it is
# Jig's own and nothing in it is the person's (RULES.md: the installer never
# deletes what it did not create or verify is still exactly what it created):
#   - the single checkout of older installers, when it is an untouched jig
#     source root with a clean `git status`;
#   - the layout with a directory per version, each directory of versions/
#     that Get-JigVersionDirRefusal does not refuse, then versions/ and the
#     install root only when they are empty. A refused directory is named and
#     stays, and so does everything that holds it.
# Git for Windows is never touched here (REQ-21: it serves more than jig).
function Uninstall-JigFramework {
    param([string]$GitExe)

    $installDir = Join-Path $env:USERPROFILE '.local\share\jig'
    $binDir = Join-Path $env:USERPROFILE '.local\bin'
    $versionsDir = Join-Path $installDir 'versions'
    $binJig = Join-Path $binDir 'jig'

    $current = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @()
    if (-not [string]::IsNullOrEmpty($current)) { $entries = @($current -split ';') }
    $roots = Get-JigInstallRoots -InstallDir $installDir -Entries $entries
    if (-not [string]::IsNullOrEmpty($current)) {
        $kept = New-Object System.Collections.Generic.List[string]
        $removed = New-Object System.Collections.Generic.List[string]
        foreach ($part in ($current -split ';')) {
            if (-not $part) { continue }
            if (Test-JigOwnPathEntry -Part $part -Entry $binDir -InstallDir $roots) {
                $removed.Add($part)
            }
            else {
                $kept.Add($part)
            }
        }
        if ($removed.Count -gt 0) {
            [Environment]::SetEnvironmentVariable('Path', ($kept -join ';'), 'User')
            foreach ($part in $removed) {
                Write-JigResult "removed from PATH: $part"
            }
        }
    }

    if (Test-JigLinkIntoRoot -Path $binJig -InstallDir $roots -Tail 'scripts\jig') {
        (Get-Item -LiteralPath $binJig -Force).Delete()
        Write-JigResult "removed: $binJig"
    }
    elseif (Get-Item -LiteralPath $binJig -Force -ErrorAction SilentlyContinue) {
        Write-JigResult -Level warn "left in place (not a link into $installDir): $binJig"
    }

    Uninstall-JigGlobalSkill -InstallDir $roots
    Remove-JigNodeRuntime -InstallDir $installDir
    Remove-JigCompileCache -InstallDir $installDir

    if (-not (Test-Path -LiteralPath $installDir)) {
        Write-JigResult "nothing installed at $installDir"
        return
    }

    if (Test-Path -LiteralPath $versionsDir -PathType Container) {
        foreach ($entry in @(Get-ChildItem -LiteralPath $versionsDir -Force)) {
            $why = Get-JigVersionDirRefusal -Dir $entry.FullName -GitExe $GitExe
            if ($why) {
                Write-JigResult -Level warn "left in place ($why): $($entry.FullName)"
                continue
            }
            Remove-Item -Recurse -Force -LiteralPath $entry.FullName
            Write-JigResult "removed: $($entry.FullName)"
        }
        if (@(Get-ChildItem -LiteralPath $versionsDir -Force).Count -gt 0) {
            Write-JigResult -Level warn "left in place (it still holds what is listed above): $versionsDir"
            return
        }
        Remove-Item -Force -LiteralPath $versionsDir
        Write-JigResult "removed: $versionsDir"
        if (@(Get-ChildItem -LiteralPath $installDir -Force).Count -gt 0) {
            Write-JigResult -Level warn "left in place (it holds files that are not Jig's versions): $installDir"
            return
        }
        Remove-Item -Force -LiteralPath $installDir
        Write-JigResult "removed: $installDir"
        return
    }

    # The single checkout of older installers.
    $why = Get-JigVersionDirRefusal -Dir $installDir -GitExe $GitExe
    if ($why) {
        Write-JigResult -Level warn "refusing to remove ${installDir}: $why"
        return
    }
    Remove-Item -Recurse -Force -LiteralPath $installDir
    Write-JigResult "removed: $installDir"
}

# Uninstall-JigGlobalSkill -- remove the per-user jig-pr-review that install.sh
# placed (next/ts/src/core/install/global-skill.ts;
# adr-20261112-the-pr-review-skill-is-installed-per-user): a copy carrying
# Jig's .jig-global marker, or a link into the install root's own skill or a
# version's (<root>\skills\jig-pr-review, <root>\versions\<name>\skills\...).
# Anything else at those paths is the person's and is left where it is.
function Uninstall-JigGlobalSkill {
    param([Parameter(Mandatory)][string[]]$InstallDir)

    $paths = @(
        (Join-Path $env:USERPROFILE '.claude\skills\jig-pr-review'),
        (Join-Path $env:USERPROFILE '.agents\skills\jig-pr-review')
    )
    foreach ($path in $paths) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if (-not $item) { continue }
        $ours = $false
        if ($item.LinkType) {
            $ours = (Test-JigLinkIntoRoot -Path $path -InstallDir $InstallDir -Tail 'skills\jig-pr-review')
            if ($ours) {
                # A link is removed as a link: -Recurse would follow it.
                $item.Delete()
                Write-JigResult "removed: $path"
                continue
            }
        }
        elseif ($item.PSIsContainer -and (Test-Path -LiteralPath (Join-Path $path '.jig-global'))) {
            Remove-Item -Recurse -Force -LiteralPath $path
            Write-JigResult "removed: $path"
            continue
        }
        Write-JigResult -Level warn "left in place (not installed by Jig): $path"
    }
    # The record beside each path says Jig placed the skill there, so that a
    # skill the person removed stays removed. Once nothing is at the path, the
    # record goes too: installing again is asking for the skill again.
    foreach ($path in $paths) {
        $record = Join-Path (Split-Path -Parent $path) '.jig-pr-review.placed'
        if ((Test-Path -LiteralPath $record -PathType Leaf) -and
            -not (Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue)) {
            Remove-Item -Force -LiteralPath $record
            Write-JigResult "removed: $record"
        }
    }
}

# --- the whole run -------------------------------------------------------------

function Install-Jig {
    [CmdletBinding()]
    param(
        [switch]$Yes,
        [string]$Project,
        [string]$GitName,
        [string]$GitEmail,
        [switch]$NoInit,
        [string]$Ref,
        [switch]$Uninstall,
        [string]$Repository,
        [string]$InstallSh,
        [switch]$NoGitInstall,
        [switch]$NoSessionHook,
        [switch]$RuntimeOnly
    )

    # `-File install.ps1 ...` runs this from a real script file, so
    # $PSCommandPath is set and calling `exit` at the end is safe -- the
    # process is expected to end anyway (this is how tests/install.t.ps1's
    # child-process scenarios read an exit code). `irm ... | iex` has no
    # backing file, so $PSCommandPath is empty; `exit` there would close the
    # user's whole PowerShell window over what should just be a red error
    # message, which is worse than the failure itself for someone who
    # abandons at the first incomprehensible error (spec.md's user).
    #
    # $env:JIG_INSTALL_NO_MAIN also disables `exit` here, on top of stopping
    # the entry point below from calling this function at all: the same
    # variable, mirroring install.sh's own JIG_INSTALL_NO_MAIN, lets
    # tests/install.t.ps1 dot-source this file and then call Install-Jig
    # directly -- e.g. with Find-JigGitCommand overridden, to exercise the
    # REQ-7 failure path -- without an `exit` inside it tearing down the
    # whole test process over one scenario. $PSCommandPath alone cannot make
    # that distinction: tests/install.t.ps1 is itself a running script file,
    # so $PSCommandPath is just as non-empty when Install-Jig is called
    # in-process from inside it as when install.ps1 runs standalone.
    #
    # Either way $exitCode is computed the same; only whether `exit` is
    # actually called differs. When it is not, the caller reads the outcome
    # from this function's own return value instead.
    $ranAsFile = ([bool]$PSCommandPath) -and ($env:JIG_INSTALL_NO_MAIN -ne '1')
    $YesBool = [bool]$Yes
    $exitCode = 0

    # Older Windows PowerShell 5.1 hosts default to TLS 1.0, which GitHub's
    # servers reject; every download in this file needs 1.2 available.
    [System.Net.ServicePointManager]::SecurityProtocol = ([System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12)

    $logDir = Join-Path $env:LOCALAPPDATA 'jig'
    $logPath = Join-Path $logDir 'install.log'
    $transcribing = $false
    try {
        New-Item -ItemType Directory -Path $logDir -Force -ErrorAction Stop | Out-Null
        Start-Transcript -Path $logPath -Append -ErrorAction Stop | Out-Null
        $transcribing = $true
    }
    catch {
        if (Test-JigTerminal) {
            Write-JigBlock -Level warn -Text "jig: could not open $logPath for logging; continuing without it"
        }
        else {
            Write-Host "jig: could not open $logPath for logging; continuing without it" -ForegroundColor Yellow
        }
    }

    try {
        Write-Host 'Jig installer for Windows'

        if ($Uninstall) {
            $gitExeForUninstall = Find-JigGitCommand
            Uninstall-JigFramework -GitExe $gitExeForUninstall | Out-Null
        }
        elseif ($RuntimeOnly) {
            # Only step 5b, on the root that is there: what a machine still on
            # 0.51.2's single checkout gets when 0.51.2's `jig self-update` has
            # moved it to this release in place (scripts/lib/globalskill.sh;
            # adr-20261208-the-machine-wide-install-keeps-one-directory-per-version,
            # amendment of machine-upgrade-0512). No Git step, no install.sh, no
            # PATH change: the root stays where it is and its PATH entry with it.
            $runtimeRoot = Join-Path $env:USERPROFILE '.local\share\jig'
            if (-not (Test-Path -LiteralPath $runtimeRoot -PathType Container)) {
                throw "$runtimeRoot is not a folder; -RuntimeOnly places Node in an install that is there"
            }
            # Where the root is itself a checkout (0.51.2's layout), its
            # .git\info\exclude names runtime/ and the staging folder, so the
            # checkout stays clean whatever release is checked out in it (as
            # install.sh's _install_exclude_runtime). Best effort.
            $gitInfo = Join-Path $runtimeRoot '.git\info'
            if (Test-Path -LiteralPath (Join-Path $runtimeRoot '.git') -PathType Container) {
                try {
                    New-Item -ItemType Directory -Path $gitInfo -Force -ErrorAction Stop | Out-Null
                    $exclude = Join-Path $gitInfo 'exclude'
                    $have = @()
                    if (Test-Path -LiteralPath $exclude) { $have = @(Get-Content -LiteralPath $exclude) }
                    foreach ($pattern in @('/runtime', '/.runtime.new-*')) {
                        if ($have -notcontains $pattern) { Add-Content -LiteralPath $exclude -Value $pattern -Encoding ASCII }
                    }
                }
                catch { }
            }
            Write-JigStep 'Looking for Node 24.15 or later...'
            Install-JigNodeRuntime -InstallDir $runtimeRoot
        }
        else {
            # Steps 1/2: Git.
            Write-JigStep 'Looking for Git for Windows...'
            $gitExe = Find-JigGitCommand
            if ($gitExe) {
                Write-JigResult "found: $gitExe"
            }
            else {
                Write-JigResult -Level warn 'not found'
                if ($NoGitInstall) {
                    throw (Get-JigGitMissingMessage)
                }
                Install-JigGitForWindows | Out-Null
                $gitExe = Find-JigGitCommand
                if (-not $gitExe) {
                    throw (Get-JigGitMissingMessage)
                }
            }
            $gitBinDir = Split-Path -Parent $gitExe
            if (-not (Test-JigPathHasEntry -PathValue $env:Path -Entry $gitBinDir)) {
                $env:Path = "$env:Path;$gitBinDir"
            }

            # Step 3: session PATH.
            Write-JigStep 'Refreshing PATH for this session...'
            Update-JigSessionPath
            Write-JigResult 'done'

            # Step 4: bash.
            Write-JigStep 'Looking for Git Bash...'
            $bashExe = Find-JigBash -GitExe $gitExe
            if (-not $bashExe) {
                throw (Get-JigGitMissingMessage)
            }
            Write-JigResult "found: $bashExe"

            # Step 5: jig.
            Write-JigStep 'Installing jig...'
            $installShPath = Get-JigInstallScript -InstallSh $InstallSh
            $installResult = Install-JigFramework -BashExe $bashExe -InstallShPath $installShPath `
                -Ref $Ref -Repository $Repository
            Write-JigResult "jig installed: $($installResult.JigScript) ($($installResult.Ref))"

            # Step 5b: Node, for the TypeScript port.
            Write-JigStep 'Looking for Node 24.15 or later...'
            Install-JigNodeRuntime -InstallDir (Join-Path $env:USERPROFILE '.local\share\jig')

            # Step 6: the first project. Unreleased Jig is said up front and
            # needs its own yes, before any question about the folder.
            $projectDir = $null
            if (-not $NoInit) {
                Write-JigStep 'Setting up your project...'
                $unreleased = $false
                $setUp = $true
                $installedVersion = Get-JigInstalledVersion -BashExe $bashExe `
                    -JigScriptPath $installResult.JigScript
                if (Test-JigUnreleasedVersion -Version $installedVersion) {
                    $installDir = Split-Path -Parent (Split-Path -Parent $installResult.JigScript)
                    $unreleased = Confirm-JigUnreleasedProject -Version $installedVersion `
                        -Ref $installResult.Ref -InstallDir $installDir -Yes $YesBool
                    $setUp = $unreleased
                }
                if ($setUp) {
                    $projectDir = Initialize-JigProject -Project $Project -Yes $YesBool `
                        -GitName $GitName -GitEmail $GitEmail -SessionHook (-not $NoSessionHook) `
                        -Unreleased $unreleased `
                        -GitExe $gitExe -BashExe $bashExe `
                        -JigScriptPath $installResult.JigScript
                }
                else {
                    Write-JigResult -Level warn ("skipped: no project was set up from unreleased Jig.`n" `
                        + "To set one up later, run in its git repository:`n" `
                        + '    jig init --unreleased')
                }
            }

            # Step 7: doctor.
            Write-JigStep 'Checking your setup (jig doctor)...'
            Invoke-JigDoctorCheck -BashExe $bashExe -JigScriptPath $installResult.JigScript `
                -ProjectDir $projectDir | Out-Null

            Write-Host ''
            Write-Host 'Open this folder in Claude Code (or Codex) and say: "start a task: <what you want to build>".'
        }
    }
    catch {
        $message = $_.Exception.Message
        Write-Host ''
        if (Test-JigTerminal) {
            Write-JigBlock -Level fail -Text ("jig install failed: $message`n" `
                + "See $logPath for the full log, or run the same line again after fixing this.")
        }
        else {
            Write-Host "jig install failed: $message" -ForegroundColor Red
            Write-Host "See $logPath for the full log, or run the same line again after fixing this." -ForegroundColor Red
        }
        $exitCode = 1
    }
    finally {
        if ($transcribing) {
            try { Stop-Transcript | Out-Null } catch { }
        }
    }

    if ($ranAsFile) {
        exit $exitCode
    }
    return $exitCode
}

# --- entry point ---------------------------------------------------------------
#
# $args carries whatever PowerShell could not bind to a named parameter when
# this file is run as `-File install.ps1 -Yes ...` (there is no top-level
# param() block to claim them itself, by design -- see the header comment).
# Guarded with Test-Path rather than referenced bare: at the true top level
# of an interactive `iex`, $args is not itself defined, and splatting an
# undefined variable there must not turn a pasted one-liner into an error
# before Install-Jig even starts.
#
# $env:JIG_INSTALL_NO_MAIN mirrors install.sh's own guard of the same name:
# it lets a caller (tests/install.t.ps1) dot-source this whole file --
# defining every function, Install-Jig included -- without that dot-source
# itself running the installer. It is part of this same final statement,
# not a separate earlier check, for the same truncation-safety reason
# install.sh's guard is: a transfer cut short anywhere above this line has
# defined functions but called nothing.
$JigForwardedArgs = @()
if (Test-Path Variable:\args) {
    $JigForwardedArgs = $args
}
if ($env:JIG_INSTALL_NO_MAIN -ne '1') {
    Install-Jig @JigForwardedArgs
}
