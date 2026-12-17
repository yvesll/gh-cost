import type { ScanCache } from './cache'
import type { Session } from './types'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { session, consume, details } from './cost'
import { track } from './periods'

const defaultHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
export const titleQuery = 'SELECT id, substr(title,1,140) AS title FROM threads WHERE archived=0 AND title IS NOT NULL'

async function update(file: string, cache: ScanCache, parse = consume) {
  const stat = await fs.stat(file)
  if (!stat.size) return session()
  let entry = cache.get(file)
  if (!entry || entry.ino !== stat.ino || stat.size < entry.size ||
      (entry.size === stat.size && entry.time !== stat.mtimeMs)) {
    entry = { ino: stat.ino, offset: 0, size: 0, state: session() }
  }
  if (entry.size === stat.size) return entry.state
  const handle = await fs.open(file, 'r')
  try {
    const stream = handle.createReadStream({ start: entry.offset, end: stat.size - 1, encoding: 'utf8', autoClose: false })
    let pending = ''
    for await (const chunk of stream) {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        track(entry.state, line, parse)
        entry.offset += Buffer.byteLength(line) + 1
      }
    }
  } finally { await handle.close() }
  entry.size = stat.size
  entry.time = stat.mtimeMs
  entry.state.time = entry.time
  cache.set(file, entry)
  cache.dirty = true
  return entry.state
}

function titles(home: string, names: Map<string, string>) {
  let database
  try {
    const { DatabaseSync } = require('node:sqlite')
    database = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true })
    for (const row of database.prepare(titleQuery).all()) {
      if (row.title && !names.has(row.id)) names.set(row.id, row.title)
    }
  } catch {} finally { database?.close() }
}

async function scan(home = defaultHome, cache: ScanCache = new Map(), readDatabase = true) {
  const root = path.join(home, 'sessions')
  const names = new Map<string, string>()
  try {
    const index = await fs.readFile(path.join(home, 'session_index.jsonl'), 'utf8')
    for (const line of index.split('\n')) {
      try {
        const row = JSON.parse(line)
        names.set(row.id, row.thread_name)
      } catch {}
    }
  } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
  if (readDatabase) titles(home, names)
  const files = await fs.readdir(root, { recursive: true, withFileTypes: true })
  const rows: Session[] = []
  for (const file of files) {
    if (!file.isFile() || !/^rollout-.*\.jsonl$/.test(file.name)) continue
    try {
      const row = await update(path.join(file.parentPath, file.name), cache)
      if (!row.id || (!row.calls && !row.skipped)) continue
      row.title = names.get(row.id)
      row.source = 'Codex'
      rows.push(row)
    } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
  }
  return rows.sort((left, right) => right.time - left.time)
}

if (require.main === module) {
  scan().then(rows => {
    const id = process.argv[2] || process.env.CODEX_THREAD_ID
    const row = id ? rows.find(item => item.id === id) : rows[0]
    if (!row) throw new Error('No matching Codex session')
    console.log(details(row))
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
}

export { scan, defaultHome, update }
