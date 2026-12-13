import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { resolveCliBinary } from './config-store'
import { readCopilotProfileToken } from './providers/copilot'
import type { AccountSlotConfig, LoginSessionState } from './types'

const SESSION_TIMEOUT_MS = 10 * 60 * 1000

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[()][AB012]|\r/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '')
}

export function extractCodexDeviceAuth(raw: string): { authUrl: string | null; deviceCode: string | null } {
  const clean = stripAnsi(raw)
  const urlMatch = /(https:\/\/auth\.openai\.com\/\S+)/.exec(clean)
  const codeMatch = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/.exec(clean)
  return {
    authUrl: urlMatch ? urlMatch[1].replace(/[.,;)]+$/, '') : null,
    deviceCode: codeMatch ? codeMatch[1] : null
  }
}

export function extractGitHubDeviceAuth(raw: string): { authUrl: string | null; deviceCode: string | null } {
  const clean = stripAnsi(raw)
  const urlMatch = /(https:\/\/github\.com\/login\/device\S*)/.exec(clean)
  const codeMatch = /(?:one-time code:\s*|code:\s*)([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(clean)
    ?? /\b([A-F0-9]{4}-[A-F0-9]{4})\b/.exec(clean)
  return {
    authUrl: urlMatch ? urlMatch[1].replace(/[.,;)]+$/, '') : null,
    deviceCode: codeMatch ? codeMatch[1].toUpperCase() : null
  }
}

export function extractClaudeAuthUrl(raw: string): string | null {
  const clean = stripAnsi(raw)
  const match = /(https:\/\/claude\.ai\/oauth\/authorize\?\S+)/.exec(clean)
  return match ? match[1].replace(/[.,;)]+$/, '') : null
}

export function extractAgyAuthUrl(raw: string): string | null {
  const clean = stripAnsi(raw)
  // First try single-line wide PTY match
  const direct = /(https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[^\s─]+)/.exec(clean)
  if (direct && direct[1].includes('state=')) {
    return direct[1]
  }
  // Fallback: join wrapped lines inside the ─── box
  const startIdx = clean.indexOf('https://accounts.google.com/o/oauth2/auth?')
  if (startIdx < 0) return null
  const slice = clean.slice(startIdx, startIdx + 2500)
  const parts: string[] = []
  for (const rawLine of slice.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('─') || line.startsWith('(') || line.includes('Navigate')) break
    parts.push(line)
  }
  const joined = parts.join('').replace(/\s+/g, '')
  return joined.startsWith('https://accounts.google.com/o/oauth2/auth?') ? joined : null
}

const PYTHON_PTY_BRIDGE = `
import fcntl, os, pty, select, signal, struct, subprocess, sys, termios

cmd = sys.argv[1:]
master, slave = pty.openpty()
# Wide columns so long OAuth URLs never wrap
winsize = struct.pack("HHHH", 40, 2048, 0, 0)
fcntl.ioctl(slave, termios.TIOCSWINSZ, winsize)

proc = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)

def cleanup(*_):
    try: proc.terminate()
    except Exception: pass
    sys.exit(0)

signal.signal(signal.SIGTERM, cleanup)
signal.signal(signal.SIGINT, cleanup)

stdin_fd = sys.stdin.fileno()
stdin_open = True
while True:
    watch = [master] + ([stdin_fd] if stdin_open else [])
    try:
        r, _, _ = select.select(watch, [], [], 0.2)
    except Exception:
        break
    if master in r:
        try:
            data = os.read(master, 8192)
            if not data:
                break
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        except OSError:
            break
    if stdin_open and stdin_fd in r:
        try:
            inp = os.read(stdin_fd, 4096)
            if not inp:
                stdin_open = False
            else:
                os.write(master, inp)
        except OSError:
            stdin_open = False
    if proc.poll() is not None:
        # Drain remaining output briefly
        try:
            while True:
                r2, _, _ = select.select([master], [], [], 0.05)
                if not r2: break
                chunk = os.read(master, 8192)
                if not chunk: break
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()
        except Exception:
            pass
        break

os.close(master)
sys.exit(proc.wait())
`

type ActiveLoginHandle = {
  state: LoginSessionState
  child: ChildProcess | null
  timeout: ReturnType<typeof setTimeout>
  tokenWatcher: ReturnType<typeof setInterval> | null
  outputBuffer: string
  sentAgyEnter: boolean
  sentGhEnter: boolean
}

const activeSessions = new Map<string, ActiveLoginHandle>()

export function getLoginSession(accountId: string): LoginSessionState | null {
  return activeSessions.get(accountId)?.state ?? null
}

export function cancelLoginSession(accountId: string): void {
  const handle = activeSessions.get(accountId)
  if (!handle) return
  clearTimeout(handle.timeout)
  if (handle.tokenWatcher) clearInterval(handle.tokenWatcher)
  if (handle.child && !handle.child.killed) {
    try {
      handle.child.kill('SIGTERM')
    } catch {
      // ignore
    }
  }
  activeSessions.delete(accountId)
}

export function submitLoginCode(accountId: string, code: string): LoginSessionState {
  const handle = activeSessions.get(accountId)
  if (!handle || !handle.child || !handle.child.stdin) {
    throw new Error('No active login session waiting for a code on this account.')
  }
  const cleaned = code.trim()
  if (!cleaned) {
    throw new Error('Authorization code cannot be empty.')
  }
  handle.state.message = 'Submitting authorization code…'
  handle.child.stdin.write(`${cleaned}\r`)
  return { ...handle.state }
}

export async function startLoginSession(params: {
  slot: AccountSlotConfig
  profileDir: string
  onComplete?: () => void
}): Promise<LoginSessionState> {
  const { slot, profileDir, onComplete } = params
  cancelLoginSession(slot.id)

  const state: LoginSessionState = {
    accountId: slot.id,
    provider: slot.provider,
    status: 'starting',
    authUrl: null,
    deviceCode: null,
    needsCodePaste: slot.provider !== 'codex' && slot.provider !== 'copilot',
    message: 'Starting login flow…',
    startedAt: Date.now()
  }

  let child: ChildProcess
  let tokenWatcher: ReturnType<typeof setInterval> | null = null

  if (slot.provider === 'codex') {
    const codexBin = resolveCliBinary('codex')
    if (!codexBin) {
      throw new Error('Codex CLI (`codex`) not found on this host.')
    }
    child = spawn(codexBin, ['login', '--device-auth'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CODEX_HOME: profileDir }
    })
  } else if (slot.provider === 'claude') {
    const claudeBin = resolveCliBinary('claude')
    if (!claudeBin) {
      throw new Error('Claude CLI (`claude`) not found on this host.')
    }
    const args = ['-u', '-c', PYTHON_PTY_BRIDGE, claudeBin, 'auth', 'login']
    if (slot.emailHint) {
      args.push('--email', slot.emailHint)
    }
    child = spawn('python3', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: profileDir,
        BROWSER: 'true'
      }
    })
  } else if (slot.provider === 'copilot') {
    const ghBin = resolveCliBinary('gh')
    if (!ghBin) {
      throw new Error('GitHub CLI (`gh`) not found on this host. Install `gh` or use Copy Host Login.')
    }
    // Clear previous slot tokens before a fresh interactive sign-in
    rmSync(join(profileDir, 'auth.json'), { force: true })
    rmSync(join(profileDir, 'hosts.yml'), { force: true })
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GH_CONFIG_DIR: profileDir,
      BROWSER: 'true'
    }
    delete env.GH_TOKEN
    delete env.GITHUB_TOKEN
    delete env.GH_ENTERPRISE_TOKEN
    delete env.GITHUB_ENTERPRISE_TOKEN
    child = spawn(
      'python3',
      [
        '-u',
        '-c',
        PYTHON_PTY_BRIDGE,
        ghBin,
        'auth',
        'login',
        '-h',
        'github.com',
        '-p',
        'https',
        '-w',
        '--clipboard=false',
        '--insecure-storage'
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        env
      }
    )
  } else {
    const agyBin = resolveCliBinary('agy')
    if (!agyBin) {
      throw new Error('Antigravity CLI (`agy`) not found on this host.')
    }
    child = spawn('python3', ['-u', '-c', PYTHON_PTY_BRIDGE, agyBin], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        HOME: profileDir,
        BROWSER: 'true'
      }
    })
  }

  const timeout = setTimeout(() => {
    const h = activeSessions.get(slot.id)
    if (!h) return
    h.state.status = 'failed'
    h.state.message = 'Login timed out after 10 minutes.'
    if (h.tokenWatcher) clearInterval(h.tokenWatcher)
    try {
      h.child?.kill('SIGTERM')
    } catch {
      // ignore
    }
  }, SESSION_TIMEOUT_MS)

  const handle: ActiveLoginHandle = {
    state,
    child,
    timeout,
    tokenWatcher: null,
    outputBuffer: '',
    sentAgyEnter: false,
    sentGhEnter: false
  }
  activeSessions.set(slot.id, handle)

  const finishSuccess = (msg: string) => {
    clearTimeout(handle.timeout)
    if (handle.tokenWatcher) clearInterval(handle.tokenWatcher)
    handle.state.status = 'completed'
    handle.state.message = msg
    handle.state.needsCodePaste = false
    if (handle.child && !handle.child.killed) {
      try {
        handle.child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
    onComplete?.()
    // Clear completed banner after 15s so the fresh usage card takes over cleanly
    setTimeout(() => {
      if (activeSessions.get(slot.id) === handle) {
        activeSessions.delete(slot.id)
      }
    }, 15_000)
  }

  // For agy, the interactive TUI stays open after login succeeds — detect token file creation
  if (slot.provider === 'gemini') {
    const tokenFile = join(profileDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
    tokenWatcher = setInterval(() => {
      if (existsSync(tokenFile) && handle.state.status !== 'completed') {
        finishSuccess('Signed in to Antigravity! Fetching quota…')
      }
    }, 600)
    handle.tokenWatcher = tokenWatcher
  }

  const onOutput = (chunk: Buffer) => {
    handle.outputBuffer += chunk.toString('utf8')
    if (handle.outputBuffer.length > 32_000) {
      handle.outputBuffer = handle.outputBuffer.slice(-16_000)
    }

    if (slot.provider === 'codex') {
      const parsed = extractCodexDeviceAuth(handle.outputBuffer)
      if (parsed.authUrl) handle.state.authUrl = parsed.authUrl
      if (parsed.deviceCode) handle.state.deviceCode = parsed.deviceCode
      if (handle.state.authUrl && handle.state.deviceCode) {
        handle.state.status = 'awaiting_browser'
        handle.state.message = 'Open the link in your browser and enter the one-time code.'
      }
    } else if (slot.provider === 'copilot') {
      const clean = stripAnsi(handle.outputBuffer)
      const parsed = extractGitHubDeviceAuth(handle.outputBuffer)
      if (parsed.authUrl) handle.state.authUrl = parsed.authUrl
      if (parsed.deviceCode) handle.state.deviceCode = parsed.deviceCode
      if (!handle.sentGhEnter && /Press Enter/i.test(clean)) {
        handle.sentGhEnter = true
        setTimeout(() => {
          try {
            child.stdin?.write('\r')
          } catch {
            // ignore
          }
        }, 200)
      }
      if (handle.state.authUrl && handle.state.deviceCode) {
        handle.state.status = 'awaiting_browser'
        handle.state.message = 'Open github.com/login/device and enter the one-time code.'
      }
    } else if (slot.provider === 'claude') {
      const url = extractClaudeAuthUrl(handle.outputBuffer)
      if (url) {
        handle.state.authUrl = url
        handle.state.status = 'awaiting_code'
        handle.state.message = 'Open the link in your browser, sign in, and paste the code below.'
      }
    } else if (slot.provider === 'gemini') {
      const clean = stripAnsi(handle.outputBuffer)
      if (!handle.sentAgyEnter && clean.includes('Google OAuth')) {
        handle.sentAgyEnter = true
        setTimeout(() => {
          try {
            child.stdin?.write('\r')
          } catch {
            // ignore
          }
        }, 250)
      }
      const url = extractAgyAuthUrl(handle.outputBuffer)
      if (url) {
        handle.state.authUrl = url
        handle.state.status = 'awaiting_code'
        handle.state.message = 'Open the Google login link, sign in, and paste the authorization code below.'
      }
    }
  }

  child.stdout?.on('data', onOutput)
  child.stderr?.on('data', onOutput)

  child.on('exit', (code) => {
    if (handle.state.status === 'completed') return
    clearTimeout(handle.timeout)
    if (handle.tokenWatcher) clearInterval(handle.tokenWatcher)
    const credExists =
      (slot.provider === 'claude' && existsSync(join(profileDir, '.credentials.json'))) ||
      (slot.provider === 'codex' && existsSync(join(profileDir, 'auth.json'))) ||
      (slot.provider === 'gemini' &&
        existsSync(join(profileDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'))) ||
      (slot.provider === 'copilot' && Boolean(readCopilotProfileToken(profileDir)))
    if (code === 0 || credExists) {
      finishSuccess('Signed in! Fetching quota…')
    } else {
      handle.state.status = 'failed'
      const tail = stripAnsi(handle.outputBuffer).trim().split('\n').slice(-3).join(' ').slice(0, 180)
      handle.state.message = tail || `Login exited with code ${code ?? 'unknown'}.`
    }
  })

  // Wait up to 4.5s for the OAuth URL / device code to appear so the initial HTTP response already carries it!
  const waitDeadline = Date.now() + 4_500
  while (Date.now() < waitDeadline) {
    if (
      handle.state.authUrl ||
      handle.state.status === 'completed' ||
      handle.state.status === 'failed'
    ) {
      break
    }
    await new Promise((r) => setTimeout(r, 150))
  }

  return { ...handle.state }
}
