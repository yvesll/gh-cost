import type { ScanCache } from './cache'
import type { Session } from './types'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { update } from './logs'

interface Snapshot {
  currentModel?: string
  totalNanoAiu?: number
  aiCreditsStatus?: string
  modelMetrics?: Record<string, { requests?: { count: number } }>
}

interface CopilotEvent {
  type: string
  timestamp?: string
  id?: string
  data?: Snapshot & {
    sessionId?: string
    context?: { cwd?: string }
    accountingSnapshot?: Snapshot
    usage?: {
      model?: string
      isByok?: boolean
      apiCallId?: string
      accounting?: { usageId?: string }
      aiCreditsStatus?: string
      copilotUsage?: {
        totalNanoAiu: number
        tokenDetails?: { tokenType: string; batchSize: number; costPerBatch: number; tokenCount: number }[]
      }
    }
  }
}

const defaultCopilot = path.join(os.homedir(), '.copilot')
const types = ['input', 'cache_read', 'cache_write', 'output']

function consumeCopilot(row: Session, line: string) {
  if (!/"type"\s*:\s*"session\.(start|usage_record|usage_checkpoint|shutdown)"/.test(line.slice(0, 300))) return
  let event: CopilotEvent
  try { event = JSON.parse(line) } catch { row.skipped++; return }
  const data = event.data
  if (!data) return
  if (event.type === 'session.start') {
    row.source = 'Copilot'
    row.id = data.sessionId || ''
    row.cwd = data.context?.cwd
    row.seen = new Set()
    row.nano = 0
    row.breakdown = true
    return
  }
  if (!row.id) return
  row.usageTime = event.timestamp
  if (event.type === 'session.usage_record') {
    const usage = data.usage
    if (!usage || usage.isByok) return
    const key = usage.accounting?.usageId || usage.apiCallId || event.id
    if (key && row.seen.has(key)) return
    if (key) row.seen.add(key)
    const amount = usage.copilotUsage?.totalNanoAiu
    if (amount === undefined || !Number.isFinite(amount) || amount < 0) { row.skipped++; return }
    if (usage.aiCreditsStatus && usage.aiCreditsStatus !== 'complete') row.skipped++
    row.nano += amount
    if (row.calls !== null) row.calls++
    if (usage.model) row.models.add(usage.model)
    row.model = usage.model
    let subtotal = 0
    for (const item of usage.copilotUsage?.tokenDetails || []) {
      const index = types.indexOf(item.tokenType)
      if (index < 0 || !(item.batchSize > 0) || !Number.isFinite(item.costPerBatch) || !Number.isFinite(item.tokenCount)) continue
      const charge = item.tokenCount * item.costPerBatch / item.batchSize
      row.tokens[index] += item.tokenCount
      row.costs[index] += charge / 1e11
      subtotal += charge
    }
    if (Math.abs(subtotal - amount) > 5) row.breakdown = false
  } else if (['session.shutdown', 'session.usage_checkpoint'].includes(event.type)) {
    const snapshot = data.accountingSnapshot || data
    row.model = snapshot.currentModel || row.model
    const total = snapshot.totalNanoAiu ?? data.totalNanoAiu
    if (total === undefined || !Number.isFinite(total) || total < 0) return
    if (total !== row.nano) {
      row.breakdown = false
      row.nano = total
      row.calls = null
      const counts = Object.values(snapshot.modelMetrics || {}).map(metric => metric.requests?.count)
      if (counts.length && counts.every((count): count is number => Number.isInteger(count))) {
        row.calls = counts.reduce((sum, count) => sum + count, 0)
      }
    }
    for (const name of Object.keys(snapshot.modelMetrics || {})) row.models.add(name)
    if (snapshot.aiCreditsStatus && snapshot.aiCreditsStatus !== 'complete') row.skipped++
  } else return
  row.usd = row.nano / 1e11
  row.reported = true
}

async function scanCopilot(home = defaultCopilot, cache: ScanCache = new Map()) {
  const root = path.join(home, 'session-state')
  const rows: Session[] = []
  const folders = await fs.readdir(root, { withFileTypes: true })
  async function readFolder(folder: import('node:fs').Dirent) {
    if (!folder.isDirectory()) return
    const dir = path.join(root, folder.name)
    try {
      const row = await update(path.join(dir, 'events.jsonl'), cache, consumeCopilot)
      if (!row.reported || !row.id) return
      const yaml = await fs.readFile(path.join(dir, 'workspace.yaml'), 'utf8').catch(() => '')
      const field = (name: string) => {
        const match = yaml.match(new RegExp(`^${name}:[ \\t]*(.+)((?:\\r?\\n[ \\t]+[^\\n]*)*)`, 'm'))
        if (!match) return
        if (/^[|>]/.test(match[1])) return match[2].trim().replace(/\s+/g, ' ')
        return match[1].trim().replace(/^['"]|['"]$/g, '')
      }
      row.title = field('name') || field('summary')
      row.cwd ||= field('cwd')
      rows.push(row)
    } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error }
  }
  for (let index = 0; index < folders.length; index += 8) {
    await Promise.all(folders.slice(index, index + 8).map(readFolder))
  }
  return rows
}

export { consumeCopilot, scanCopilot, defaultCopilot }
