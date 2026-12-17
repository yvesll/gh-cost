import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { session, consume, price } from '../src/cost'
import { scan } from '../src/logs'
import { consumeCopilot, scanCopilot } from '../src/copilot'
import { range, customRange, track, inRange, inWorkspace } from '../src/periods'
import { loadCache } from '../src/cache'
import { sources, mergeSessions, readHost, detectProfiles, fillWslTitles } from '../src/hosts'

test('WSL database fills missing Codex titles without replacing indexed names', async () => {
  const rows = [{ ...session(), id: 'missing' }, { ...session(), id: 'named', title: 'Indexed' }]
  for (const server of ['wsl.localhost', 'wsl$']) {
    rows[0].title = undefined
    await fillWslTitles(`\\\\${server}\\Ubuntu-24.04\\home\\test user\\.codex`, rows, async (_file, args) => {
      assert.deepEqual(args.slice(0, 4), ['--distribution', 'Ubuntu-24.04', '--exec', '/usr/bin/python3'])
      assert.ok(args.includes('/home/test user/.codex/state_5.sqlite'))
      return JSON.stringify([['missing', '测试'], ['named', 'Old title']])
    })
    assert.equal(rows[0].title, '测试')
    assert.equal(rows[1].title, 'Indexed')
  }
})

test('blocked WSL shares produce one actionable warning and recover on retry', async context => {
  const blocked = async () => { throw new Error("UNC host 'wsl.localhost' access is not allowed") }
  const index = context.mock.method(fs, 'readFile', blocked)
  const directories = context.mock.method(fs, 'readdir', blocked)
  const host = { name: 'WSL', roots: ['codex', 'copilot'], cache: Object.assign(new Map(), { save: async () => {} }) }
  const result = await readHost(host)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /security\.allowedUNCHosts/)
  assert.equal(result.uncBlocked, true)
  index.mock.restore()
  directories.mock.mockImplementation(async () => [])
  const retry = await readHost(host)
  assert.equal(retry.uncBlocked, false)
  assert.deepEqual(retry.warnings, [])
})

test('WSL maps the current Windows profile without scanning logs', async () => {
  const commands = []
  const paths = await detectProfiles('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, async (file, args) => {
    commands.push(file)
    if (file.endsWith('cmd.exe')) return 'C:\\Users\\Test User'
    assert.deepEqual(args, ['-u', 'C:\\Users\\Test User'])
    return '/mnt/c/Users/Test User'
  })
  assert.deepEqual(paths, ['/mnt/c/Users/Test User'])
  assert.equal(commands.length, 2)
  assert.deepEqual(await detectProfiles('linux', {}, assert.fail), [])
})

test('Windows only suggests accessible running WSL profiles', async () => {
  const paths = await detectProfiles('win32', { SystemRoot: 'C:\\Windows' }, async (file, args) => {
    if (args[0] === '--list') {
      assert.deepEqual(args, ['--list', '--running', '--quiet'])
      return 'Ubuntu-24.04\r\ndocker-desktop\r\nUnavailable'
    }
    if (args[1] === 'Unavailable') throw new Error('Stopped')
    return '/home/test'
  })
  assert.deepEqual(paths, ['\\\\wsl.localhost\\Ubuntu-24.04\\home\\test'])
})

test('a second profile is opt-in and must be absolute', () => {
  const config = (extra: string) => ({ get: (key: string) => key === 'extraHome' ? extra : undefined })
  assert.equal(sources(config('')).length, 1)
  assert.equal(sources(config('relative')).length, 1)
  assert.deepEqual(sources(config(os.homedir()))[1].roots,
    ['.codex', '.copilot'].map(folder => path.join(os.homedir(), folder)))
})

test('deduplicate by harness and session ID, preferring the newest file and local ties', () => {
  const row = { ...session(), id: 'shared', source: 'Copilot', time: 10, usd: 0.5 }
  const local = { name: 'Local', rows: [row, { ...row, source: 'Codex' }] }
  const other = { name: 'Windows', rows: [{ ...row, time: 12, usd: 1 }] }
  const merged = mergeSessions([local, other])
  assert.equal(merged.length, 2)
  assert.equal(merged[0].host, 'Windows')
  assert.equal(merged[0].usd, 1)
  other.rows[0].time = 10
  assert.ok(mergeSessions([local, other]).every(item => item.host === 'Local'))
})

test('Agents can open the dashboard without a status bar', () => {
  const { contributes } = require('../../package.json')
  assert.ok(contributes.menus?.['editor/title']?.some((item: { command: string; when: string }) =>
    item.command === 'gh-cost.sessions' && item.when === 'isSessionsWindow'))
})

test('custom periods accept inclusive calendar dates only', () => {
  assert.equal(customRange('2024-02-29', '2024-02-29')?.last, '2024-02-29')
  assert.equal(customRange('2025-02-29', '2025-03-01'), undefined)
  assert.equal(customRange('2026-02-01', '2026-01-31'), undefined)
  assert.equal(customRange('', ''), undefined)
})

const event = (type: string, payload: unknown) => JSON.stringify({ type, payload }) + '\n'
const model = (name: string) => event('turn_context', { model: name })
const usage = (total: number, input: number, read = 0, write = 0, output = 0) => event('event_msg', {
  type: 'token_count', info: { total_token_usage: { total_tokens: total },
    last_token_usage: { input_tokens: input, cached_input_tokens: read,
      cache_write_input_tokens: write, output_tokens: output, total_tokens: input + output } }
})

test('deduplicates snapshots, separates cache and switches model', () => {
  const row = session()
  consume(row, model('gpt-6.3-astra'))
  consume(row, usage(1100, 1000, 600, 300, 100))
  consume(row, usage(1100, 1000, 600, 300, 100))
  consume(row, model('gpt-6.2-sol'))
  consume(row, usage(1200, 100))
  assert.deepEqual(row.tokens, [200, 600, 300, 100])
  assert.ok(Math.abs(row.usd - 0.00824) < 1e-10)
  assert.match(price(row), /0.82 AI Credits/)
})

test('applies long pricing per request, not cumulative tokens', () => {
  const row = session()
  consume(row, model('gpt-6.2-astra'))
  consume(row, usage(272000, 272000))
  consume(row, usage(544000, 272000))
  consume(row, usage(816011, 272001, 0, 0, 10))
  assert.equal(row.long, 1)
  assert.ok(Math.abs(row.usd - 8.704616) < 1e-10)
})

test('unknown models and inconsistent cache counts are not priced as zero', () => {
  const row = session()
  consume(row, model('unknown'))
  consume(row, usage(10, 10))
  consume(row, model('gpt-6-sol'))
  consume(row, usage(20, 10, 8, 8))
  assert.equal(row.skipped, 2)
  assert.equal(row.calls, 0)
})

const copilotEvent = (type: string, data: unknown) => JSON.stringify({ type, data }) + '\n'
const start = copilotEvent('session.start', { sessionId: 'copilot-test', context: { cwd: '/demo' } })
const record = (id: string) => copilotEvent('session.usage_record', { usage: {
  accounting: { usageId: id }, model: 'sample', cost: 99, aiCreditsStatus: 'complete',
  copilotUsage: { totalNanoAiu: 2500000000, tokenDetails: [
    { tokenType: 'input', tokenCount: 25000, batchSize: 1000000, costPerBatch: 100000000000 }
  ] }
} })

test('Copilot uses reported credits, ignores repeated events and resumes after cumulative snapshots', () => {
  const row = session()
  for (const line of [start, record('first'), record('first'),
    copilotEvent('session.usage_checkpoint', { totalNanoAiu: 2500000000 }),
    copilotEvent('session.shutdown', { totalNanoAiu: 2500000000 }), record('second')]) consumeCopilot(row, line)
  assert.equal(row.usd, 0.05)
  assert.equal(row.calls, 2)
  assert.equal(row.costs[0], 0.05)
  assert.equal(row.breakdown, true)
})

test('Copilot restores missing history from checkpoints without inventing itemized costs', () => {
  const row = session()
  consumeCopilot(row, start)
  consumeCopilot(row, copilotEvent('session.usage_checkpoint', { totalNanoAiu: 10000000000 }))
  consumeCopilot(row, record('after'))
  assert.equal(row.usd, 0.125)
  assert.equal(row.breakdown, false)
  assert.equal(row.calls, null)
})

test('Copilot loads multiline titles and keeps incremental results stable', async context => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'copilot-cost-'))
  context.after(() => fs.rm(home, { recursive: true }))
  const dir = path.join(home, 'session-state', 'test')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'workspace.yaml'), 'name: |-\n  Test\n  title\nother: value\n')
  await fs.writeFile(path.join(dir, 'events.jsonl'), start + record('first'))
  const cache = new Map()
  const [row] = await scanCopilot(home, cache)
  assert.equal(row.title, 'Test title')
  assert.equal(row.cwd, '/demo')
  assert.equal((await scanCopilot(home, cache))[0].usd, 0.025)
})

test('a second profile works with Copilot alone and reports missing directories', async context => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'gh-cost-profile-'))
  context.after(() => fs.rm(profile, { recursive: true }))
  const host = sources({ get: key => key === 'extraHome' ? profile : undefined })[1]
  host.cache = await loadCache(host.roots, path.join(profile, 'cache'))
  assert.equal((await readHost(host)).warnings.length, 1)
  const dir = path.join(profile, '.copilot', 'session-state', 'test')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'events.jsonl'), start + record('first'))
  const result = await readHost(host)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.rows[0].usd, 0.025)
  assert.equal((await readHost(host)).rows[0].usd, 0.025)
})

test('incremental read handles partial lines, truncation and provider filtering', async context => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-cost-'))
  context.after(() => fs.rm(home, { recursive: true }))
  const cache = new Map()
  await fs.mkdir(path.join(home, 'sessions'))
  const file = path.join(home, 'sessions', 'rollout-test.jsonl')
  const header = event('session_meta', { id: 'test', model_provider: 'vscode-proxy' }) + model('gpt-6-sol')
  await fs.writeFile(file, header + usage(10, 10) + usage(20, 10).slice(0, 8))
  assert.equal((await scan(home, cache))[0].calls, 1)
  await fs.appendFile(file, usage(20, 10).slice(8))
  assert.equal((await scan(home, cache))[0].calls, 2)
  await fs.writeFile(file, header.replace('vscode-proxy', 'openai') + usage(10, 10))
  assert.deepEqual(await scan(home, cache), [])
})

test('calendar periods cover Monday through Sunday, month ends and leap days', () => {
  const sunday = new Date(2026, 0, 4)
  assert.equal(range('week', 0, sunday).first, '2025-12-29')
  assert.equal(range('week', 0, sunday).last, '2026-01-04')
  assert.equal(range('week', 0, new Date(2026, 0, 5)).first, '2026-01-05')
  assert.equal(range('month', -1, new Date(2024, 2, 31)).last, '2024-02-29')
  assert.equal(range('day', -1, new Date(2026, 0, 1)).first, '2025-12-31')
})

test('split usage across months and do not count a repeated checkpoint on another day', () => {
  const row = session()
  consumeCopilot(row, start)
  const dated = (line: string, timestamp: string) => JSON.stringify({ ...JSON.parse(line), timestamp })
  track(row, dated(record('first'), '2026-11-30T23:59:59'), consumeCopilot)
  track(row, dated(copilotEvent('session.shutdown', { totalNanoAiu: 2500000000 }), '2026-12-01T00:00:00'), consumeCopilot)
  const month = range('month', 0, new Date(2026, 11, 14))
  assert.equal(inRange(row, month), undefined)
  track(row, dated(record('second'), '2026-12-01T00:00:01'), consumeCopilot)
  assert.equal(inRange(row, month)?.usd, 0.025)
  assert.equal(inRange(row, month)?.tokens[0], 25000)
  assert.equal(inRange(row, range('all'))?.usd, 0.05)
  const codex = session()
  consume(codex, model('gpt-6-sol'))
  track(codex, dated(usage(10, 10), '2026-11-30T23:59:59'), consume)
  track(codex, dated(usage(30, 20), '2026-12-01T00:00:00'), consume)
  assert.deepEqual(inRange(codex, month)?.tokens, [20, 0, 0, 0])
})

test('workspaces match multiple roots and descendants, not sibling prefixes', () => {
  assert.ok(inWorkspace('/repo/child', ['/other', '/repo']))
  assert.ok(!inWorkspace('/repo-copy', ['/repo']))
  assert.ok(inWorkspace('/repo-copy', []))
})

test('another window restores offsets, per-day usage and deduplication state', async context => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gh-cost-'))
  context.after(() => fs.rm(home, { recursive: true }))
  const dir = path.join(home, 'session-state', 'sample')
  await fs.mkdir(dir, { recursive: true })
  const file = path.join(dir, 'events.jsonl')
  const dated = (id: string) => JSON.stringify({ ...JSON.parse(record(id)), timestamp: '2026-12-14T12:00:00' }) + '\n'
  await fs.writeFile(file, start + dated('first'))
  const first = await loadCache([home], home)
  await scanCopilot(home, first)
  await first.save()
  const second = await loadCache([home], home)
  assert.equal(second.get(file)?.offset, (await fs.stat(file)).size)
  await fs.appendFile(file, dated('first') + dated('second'))
  const [row] = await scanCopilot(home, second)
  assert.equal(row.days?.['2026-12-14'].calls, 2)
  assert.equal(row.usd, 0.05)
  assert.ok(row.models.has('sample'))
})
