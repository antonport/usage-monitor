import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type DeployFinalizeResult = 'unchanged' | 'applied' | 'failed'

type RunSystemctl = (args: readonly string[]) => Promise<void>

const defaultRunSystemctl: RunSystemctl = async (args) => {
  await execFileAsync('systemctl', ['--user', ...args], { timeout: 30_000 })
}

async function listFiles(dir: string, keep: (name: string) => boolean): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(keep).sort().map((name) => join(dir, name))
  } catch {
    return []
  }
}

export async function fingerprintInstalledBuild(distDir: string, unitDir: string): Promise<string> {
  const files = [
    ...(await listFiles(distDir, (n) => n.endsWith('.js'))),
    ...(await listFiles(join(distDir, 'providers'), (n) => n.endsWith('.js'))),
    ...(await listFiles(unitDir, (n) => /^usage-monitor.*\.(service|timer)$/.test(n)))
  ]
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file)
    hash.update('\0')
    hash.update(await readFile(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export async function finishPendingDeploy(params: {
  distDir: string
  unitDir: string
  markerPath: string
  runSystemctl?: RunSystemctl
}): Promise<DeployFinalizeResult> {
  const { distDir, unitDir, markerPath, runSystemctl = defaultRunSystemctl } = params
  const current = await fingerprintInstalledBuild(distDir, unitDir)
  const applied = (await readFile(markerPath, 'utf8').catch(() => '')).trim()
  if (current === applied) return 'unchanged'
  try {
    await runSystemctl(['daemon-reload'])
    await writeFile(markerPath, `${current}\n`, 'utf8')
    await runSystemctl(['try-restart', 'usage-monitor-api.service'])
  } catch {
    return 'failed'
  }
  return 'applied'
}
