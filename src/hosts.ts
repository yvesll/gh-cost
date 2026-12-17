import type { Session } from './types'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { scan, defaultHome, titleQuery } from './logs'
import { scanCopilot, defaultCopilot } from './copilot'
import { loadCache } from './cache'

const execute = promisify(execFile)

interface Source {
  name: string
  roots: string[]
  cache?: Awaited<ReturnType<typeof loadCache>>
}

export type Host = Source & Partial<Awaited<ReturnType<typeof readHost>>> & {
  rows: Session[]
  warnings: string[]
  pending?: Promise<void>
}

async function run(file: string, args: string[], encoding: BufferEncoding, cwd?: string) {
  const { stdout } = await execute(file, args, { encoding, cwd, windowsHide: true, timeout: 3000 })
  return stdout.trim()
}

async function detectProfiles(platform = process.platform, env = process.env, execute = run) {
  if (platform === 'linux' && env.WSL_DISTRO_NAME) {
    const home = await execute('/mnt/c/Windows/System32/cmd.exe', ['/d', '/u', '/c', 'echo %USERPROFILE%'], 'utf16le', '/mnt/c')
    if (!path.win32.isAbsolute(home)) return []
    const mapped = await execute('/usr/bin/wslpath', ['-u', home], 'utf8')
    return path.posix.isAbsolute(mapped) ? [mapped] : []
  }
  if (platform !== 'win32') return []
  const wsl = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')
  const running = await execute(wsl, ['--list', '--running', '--quiet'], 'utf16le')
  const names = running.split(/\r?\n/).map(name => name.trim()).filter(name => /^[\w.-]+$/.test(name) && !name.startsWith('docker-desktop'))
  const profiles = await Promise.allSettled(names.map(async name => {
    const home = await execute(wsl, ['--distribution', name, '--exec', '/usr/bin/printenv', 'HOME'], 'utf8')
    if (home.startsWith('/')) return path.win32.join('\\\\wsl.localhost', name, home)
  }))
  return profiles.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
}

function sources(config: { get(key: string): string | undefined }): Source[] {
  const local = { name: 'Local', roots: [config.get('home') || defaultHome, config.get('copilotHome') || defaultCopilot] }
  const home = config.get('extraHome')?.trim()
  if (!home || !path.isAbsolute(home)) return [local]
  const name = process.platform === 'win32' ? 'WSL' : 'Windows'
  return [local, { name, roots: [path.join(home, '.codex'), path.join(home, '.copilot')] }]
}

function mergeSessions(hosts: Pick<Host, 'name' | 'rows'>[]) {
  const sessions = new Map<string, Session & { host: string }>()
  for (const host of hosts) {
    for (const row of host.rows) {
      const key = `${row.source}:${row.id}`
      const previous = sessions.get(key)
      if (!previous || row.time > previous.time) sessions.set(key, { ...row, host: host.name })
    }
  }
  return [...sessions.values()].sort((left, right) => right.time - left.time)
}

const readTitles = `import json, pathlib, sqlite3, sys
uri = pathlib.Path(sys.argv[1]).as_uri() + '?mode=ro'
with sqlite3.connect(uri, uri=True, timeout=1) as db:
    print(json.dumps(db.execute(sys.argv[2]).fetchall()))`

export async function fillWslTitles(home: string, rows: Session[], execute = run) {
  const share = /^\\\\(?:wsl\.localhost|wsl\$)\\([\w.-]+)\\(.+)$/i.exec(home)
  if (!share || !rows.some(row => !row.title)) return
  const database = '/' + share[2].replaceAll('\\', '/') + '/state_5.sqlite'
  const wsl = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsl.exe')
  const output = await execute(wsl, ['--distribution', share[1], '--exec', '/usr/bin/python3', '-I', '-S', '-c',
    readTitles, database, titleQuery], 'utf8')
  const titles = new Map<string, string>(JSON.parse(output))
  for (const row of rows) row.title ||= titles.get(row.id)
}

async function readHost(host: Source) {
  const start = performance.now()
  const local = host.name === 'Local'
  host.cache ??= await loadCache(host.roots)
  const results = await Promise.allSettled([
    scan(host.roots[0], host.cache, local), scanCopilot(host.roots[1], host.cache)
  ])
  const warnings: string[] = []
  if (host.name === 'WSL' && results[0].status === 'fulfilled') {
    try { await fillWslTitles(host.roots[0], results[0].value) }
    catch { warnings.push('Some WSL Codex titles are unavailable. Check Python 3 and the Codex database in WSL.') }
  }
  const blocked = new Set<string>()
  const rows = results.flatMap((result, index) => {
    if (result.status === 'fulfilled') return result.value
    const unc = result.reason.message.match(/UNC host '(wsl\.localhost|wsl\$)' access is not allowed/i)
    if (unc) {
      blocked.add(unc[1])
      return []
    }
    if (result.reason.code !== 'ENOENT') warnings.push(`${host.name} ${index ? 'Copilot' : 'Codex'}: ${result.reason.message}`)
    return []
  })
  for (const name of blocked) {
    warnings.push(`VS Code blocked WSL access. If you trust this host, add ${name} to security.allowedUNCHosts in Windows User Settings, then restart VS Code.`)
  }
  if (!warnings.length && results.every(result => result.status === 'rejected')) warnings.push(`${host.name}: no readable session directories`)
  await host.cache.save().catch(error => warnings.push(`${host.name} cache: ${error.message}`))
  return { rows, warnings, uncBlocked: blocked.size > 0, paused: blocked.size > 0 && results.every(result => result.status === 'rejected'),
    ms: Math.round(performance.now() - start), updated: Date.now() }
}

export { sources, mergeSessions, readHost, detectProfiles }
