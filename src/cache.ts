import type { Session } from './types'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash, randomUUID } from 'node:crypto'

interface Entry {
  state: Session
  ino: number
  offset: number
  size: number
  time?: number
}

export type ScanCache = Map<string, Entry> & { dirty?: boolean }

async function loadCache(roots: string[], directory = path.join(os.homedir(), '.cache', 'gh-cost')) {
  const key = [require('../../package.json').version, Intl.DateTimeFormat().resolvedOptions().timeZone, ...roots]
  const file = path.join(directory, createHash('sha256').update(JSON.stringify(key)).digest('hex') + '.json')
  const cache: ScanCache = new Map()
  try {
    for (const [name, entry] of JSON.parse(await fs.readFile(file, 'utf8'))) {
      entry.state.models = new Set(entry.state.models)
      entry.state.seen = new Set(entry.state.seen)
      entry.state.nano ??= 0
      cache.set(name, entry)
    }
  } catch { cache.clear() }
  async function save() {
    if (!cache.dirty) return
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    const temp = `${file}.${randomUUID()}`
    try {
      const json = JSON.stringify([...cache], (name, value) => value instanceof Set ? [...value] : name === 'title' ? undefined : value)
      await fs.writeFile(temp, json, { mode: 0o600 })
      await fs.rename(temp, file)
      cache.dirty = false
    } finally { await fs.rm(temp, { force: true }) }
  }
  return Object.assign(cache, { save })
}

export { loadCache }
