/**
 * Pure helpers for the two pane buttons: "Add files" (a file picker whose
 * choices land in the prompt as @-references) and "Open app" (the dev server or
 * page being worked on). No engine calls here; register.tsx runs the commands.
 */

export type Os = 'windows' | 'other'

/** Windows when the working directory is a drive path or a UNC path. */
export const osOf = (cwd: string): Os => (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(cwd) ? 'windows' : 'other')

const PICK_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }',
  '$f = New-Object System.Windows.Forms.OpenFileDialog',
  "$f.Multiselect = $true",
  "$f.Title = 'Pick files for Claude to read'",
  '$f.InitialDirectory = (Get-Location).Path',
  "if ($f.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $f.FileNames -join \"`n\" }",
].join('; ')

const MAC_SCRIPT =
  'set picked to choose file with prompt "Pick files for Claude to read" with multiple selections allowed\n' +
  'set out to ""\n' +
  'repeat with p in picked\n' +
  'set out to out & POSIX path of p & linefeed\n' +
  'end repeat\n' +
  'return out'

/** Commands that open a native multi-select file dialog and print one chosen path per line. */
export const pickerCommands = (os: Os): string[][] =>
  os === 'windows'
    ? [['powershell', '-NoProfile', '-STA', '-Command', PICK_SCRIPT]]
    : [
        ['osascript', '-e', MAC_SCRIPT],
        ['zenity', '--file-selection', '--multiple', '--separator=\n', '--title=Pick files for Claude to read'],
      ]

/** The chosen paths from a picker's output (one per line; blank lines dropped). */
export const parsePicked = (stdout: string): string[] =>
  stdout
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l !== '')

const slashes = (p: string): string => p.replace(/\\/g, '/')

/** `path` relative to `cwd` when it lies inside it (forward slashes either way). */
export const relativeTo = (path: string, cwd: string, os: Os): string => {
  const p = slashes(path)
  const base = slashes(cwd).replace(/\/+$/, '')
  if (base === '') {
    return p
  }
  const fold = (s: string): string => (os === 'windows' ? s.toLowerCase() : s)

  return fold(p).startsWith(`${fold(base)}/`) ? p.slice(base.length + 1) : p
}

/** "@src/a.ts @"my docs/b.md" " for the prompt: relative where possible, quoted if it has spaces. */
export const toMentions = (paths: readonly string[], cwd: string, os: Os): string => {
  const parts = paths.map(p => {
    const rel = relativeTo(p, cwd, os)

    return /\s/.test(rel) ? `@"${rel}"` : `@${rel}`
  })

  return parts.length === 0 ? '' : `${parts.join(' ')} `
}

const LOCAL_URL = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}(?:\/[^\s'"<>)\]\u001b]*)?/gi
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g

/** The last local dev-server address printed in `text`, tidied (0.0.0.0 -> localhost), or undefined. */
export const findAppUrl = (text: string): string | undefined => {
  const hits = text.replace(ANSI, '').match(LOCAL_URL)
  const last = hits?.[hits.length - 1]
  if (last === undefined) {
    return undefined
  }

  return last.replace(/0\.0\.0\.0/, 'localhost').replace(/[.,;:]+$/, '')
}

/** A target that is safe to hand to the OS opener: http(s) addresses only, or a plain file path. */
export const isOpenable = (target: string): boolean => {
  if (target === '' || /[\u0000-\u001f]/.test(target)) {
    return false
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) {
    try {
      const u = new URL(target)

      return u.protocol === 'http:' || u.protocol === 'https:'
    } catch {
      return false
    }
  }

  return !/^[a-z][a-z0-9+.-]*:/i.test(target) || /^[A-Za-z]:[\\/]/.test(target)
}

/** A local TCP port something listens on, with the process behind it. */
export type Listener = {
  port: number
  name: string
  /** Larger is newer (start time on Windows, pid elsewhere). */
  started: number
  cmd: string
}

const LISTEN_SCRIPT = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "$procs = @{}; Get-CimInstance Win32_Process | ForEach-Object { $procs[[int]$_.ProcessId] = $_ }",
  "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -in '127.0.0.1','0.0.0.0','::','::1' } | Sort-Object LocalPort -Unique | ForEach-Object { $p = $procs[[int]$_.OwningProcess]; if ($p) { $t = if ($p.CreationDate) { $p.CreationDate.Ticks } else { 0 }; \"$($_.LocalPort)`t$($p.Name)`t$t`t$(\"$($p.CommandLine)\" -replace '\\s+',' ')\" } }",
].join('; ')

const LISTEN_SH =
  'lsof -nP -iTCP -sTCP:LISTEN -Fpcn 2>/dev/null | awk \'/^p/{p=substr($0,2)} /^c/{c=substr($0,2)} /^n/{n=$0; sub(/.*:/,"",n); print n"\\t"c"\\t"p}\' | sort -u -t "\t" -k1,1n | ' +
  'while IFS="\t" read -r port name pid; do printf "%s\\t%s\\t%s\\t%s\\n" "$port" "$name" "$pid" "$(ps -o args= -p "$pid" 2>/dev/null)"; done'

/** Commands that print one listening local port per line: port, process name, start order, command line (tab separated). */
export const listenerCommands = (os: Os): string[][] =>
  os === 'windows' ? [['powershell', '-NoProfile', '-Command', LISTEN_SCRIPT]] : [['sh', '-c', LISTEN_SH]]

/** The listeners in `listenerCommands` output; malformed lines dropped. */
export const parseListeners = (stdout: string): Listener[] =>
  stdout.split(/\r?\n/).flatMap(line => {
    const [port, name, started, ...cmd] = line.split('\t')
    const n = Number(port)
    if (!Number.isInteger(n) || n <= 0 || n > 65535 || name === undefined || name === '') {
      return []
    }

    return [{ port: n, name, started: Number(started) || 0, cmd: cmd.join('\t').trim() }]
  })

/** Programs dev servers usually run under; anything else only counts when its command line names the project. */
const DEV_RUNTIMES = /^(node|bun|deno|pythonw?\d*(\.\d+)?|py|uvicorn|gunicorn|flask|php|ruby|rails|java|dotnet|go|cargo|hugo|vite|esbuild|live-server|http-server)(\.exe)?$/i
/** Command lines that belong to tooling rather than an app (Claude itself, its MCP servers). */
const TOOLING = /[\\/]\.claude[\\/]|@anthropic-ai|claude-code|\bmcp\b|mcp-server|playwright/i

const portOf = (url: string): number | undefined => {
  try {
    const u = new URL(url)
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))

    return Number.isInteger(port) ? port : undefined
  } catch {
    return undefined
  }
}

/**
 * What "Open app" should open, given the address last seen in command output
 * (`remembered`) and what is listening now (`listeners`, null when they could
 * not be listed). In order: the remembered address while its port still
 * listens; the newest listener whose command line names the project folder;
 * the newest dev-runtime listener that is not Claude's own tooling. With no
 * listing, the remembered address as it is.
 */
export const pickAppUrl = (
  remembered: string | null,
  listeners: readonly Listener[] | null,
  cwd: string,
  os: Os,
): string | undefined => {
  if (listeners === null) {
    return remembered ?? undefined
  }
  const listening = new Set(listeners.map(l => l.port))
  const port = remembered === null ? undefined : portOf(remembered)
  if (remembered !== null && port !== undefined && listening.has(port)) {
    return remembered
  }
  const fold = (s: string): string => {
    const p = slashes(s).replace(/\/+$/, '')

    return os === 'windows' ? p.toLowerCase() : p
  }
  const base = fold(cwd)
  const apps = listeners.filter(l => !TOOLING.test(l.cmd) && !/^claude(\.exe)?$/i.test(l.name))
  const newest = (ls: readonly Listener[]): Listener | undefined =>
    [...ls].sort((a, b) => b.started - a.started || a.port - b.port)[0]
  const best =
    newest(apps.filter(l => base !== '' && fold(l.cmd).includes(`${base}/`))) ??
    newest(apps.filter(l => DEV_RUNTIMES.test(l.name)))

  return best === undefined ? undefined : `http://localhost:${best.port}`
}

/** Commands (first that starts wins) that open `target` in the default browser or app; no shell, so no quoting hazards. */
export const openerCommands = (target: string, os: Os): string[][] =>
  os === 'windows'
    ? [['rundll32', 'url.dll,FileProtocolHandler', target]]
    : [
        ['open', target],
        ['xdg-open', target],
      ]

/** A turn this long (ms) ends with "beep beep", so you know it is ready. */
export const BEEP_AFTER_MS = 10 * 60_000

const BEEP_SCRIPT =
  'try { [Console]::Beep(1000,180); Start-Sleep -Milliseconds 120; [Console]::Beep(1000,180) } ' +
  'catch { [System.Media.SystemSounds]::Exclamation.Play(); Start-Sleep -Milliseconds 800 }'

/** Commands (first that starts wins) that play two short beeps. */
export const beepCommands = (os: Os): string[][] =>
  os === 'windows'
    ? [['powershell', '-NoProfile', '-Command', BEEP_SCRIPT]]
    : [
        ['osascript', '-e', 'beep 2'],
        ['paplay', '/usr/share/sounds/freedesktop/stereo/complete.oga'],
      ]

/** Whether a finished turn earns the beep: it ran long enough and was not cancelled. */
export const shouldBeep = (tookMs: number, reason: string): boolean => reason !== 'aborted' && tookMs >= BEEP_AFTER_MS

/**
 * The finding numbers a prompt mentions as "#3" or "finding 3" (1 to `count`, each
 * once, in order of appearance). A "#3" inside a word, a URL or a longer number
 * ("C#3", "page#3", "#31") does not count.
 */
export const findRefs = (text: string, count: number): number[] => {
  const found: number[] = []
  const add = (raw: string | undefined): void => {
    const n = Number(raw)
    if (Number.isInteger(n) && n >= 1 && n <= count && !found.includes(n)) {
      found.push(n)
    }
  }
  const pattern = /(?<![\w/#&])#(\d{1,2})(?!\w)|\bfindings?\s+#?(\d{1,2})(?!\d)/gi
  for (const m of text.matchAll(pattern)) {
    add(m[1] ?? m[2])
  }

  return found
}

/** The hidden note that tells the model what the mentioned numbers stand for; undefined when none. */
export const refContext = (nums: readonly number[], findings: readonly string[]): string | undefined => {
  const lines = nums.flatMap(n => {
    const text = findings[n - 1]

    return text === undefined ? [] : [`#${n} = "${text.replace(/\s+/g, ' ').trim()}"`]
  })

  return lines.length === 0
    ? undefined
    : 'The user numbers the lines of the KEY FINDINGS list in their side panel and may refer to them by number ' +
        `(for example "#2" or "finding 2"). In this message: ${lines.join('; ')}.`
}

/** Short toast text for a finished pick. */
export const pickedSummary = (count: number): string =>
  count === 0 ? 'No files picked' : `Added ${count} ${count === 1 ? 'file' : 'files'} to your prompt`
