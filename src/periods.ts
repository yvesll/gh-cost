import type { Day, Period, Session } from './types'
import path from 'node:path'

function localDay(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function customRange(first: string, last: string) {
  const valid = (value: string) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    localDay(new Date(`${value}T00:00:00`)) === value
  if (valid(first) && valid(last) && first <= last) return { first, last, label: `${first} – ${last}` }
}

function range(unit: string, offset = 0, now = new Date()): Period {
  if (unit === 'all') return { label: '' }
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (unit === 'month') start.setMonth(start.getMonth() + offset, 1)
  else if (unit === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7 + offset * 7)
  else start.setDate(start.getDate() + offset)
  const end = new Date(start)
  if (unit === 'month') end.setMonth(end.getMonth() + 1, 0)
  if (unit === 'week') end.setDate(end.getDate() + 6)
  const first = localDay(start), last = localDay(end)
  return { first, last, label: unit === 'month' ? first.slice(0, 7) : unit === 'week' ? `${first} – ${last}` : first }
}

function track(row: Session, line: string, parse: (row: Session, line: string) => void) {
  if (!/"(?:token_count|session\.usage_record|session\.usage_checkpoint|session\.shutdown)"/.test(line.slice(0, 300))) return parse(row, line)
  const before = { ...row, tokens: row.tokens.slice(), costs: row.costs.slice() }
  parse(row, line)
  if (row.calls === before.calls && row.usd === before.usd && row.skipped === before.skipped && row.reported === before.reported) return
  const time = Date.parse(row.usageTime || '')
  if (!Number.isFinite(time)) return
  row.days ||= {}
  const day: Day = row.days[localDay(new Date(time))] ||= { time, calls: 0, skipped: 0, usd: 0, tokens: [0,0,0,0], costs: [0,0,0,0], models: [] }
  day.time = Math.max(time, day.time)
  day.skipped += row.skipped - before.skipped
  day.usd += row.usd - before.usd
  day.reported = row.reported
  if (row.breakdown === false) day.breakdown = false
  if (row.calls === null || before.calls === null || row.calls < before.calls) day.calls = null
  else if (day.calls !== null) day.calls += row.calls - before.calls
  if (row.model && !day.models.includes(row.model)) day.models.push(row.model)
  for (const key of ['tokens', 'costs'] as const) row[key].forEach((value, index) => { day[key][index] += value - before[key][index] })
}

function inRange<Row extends Session>(row: Row, { first, last }: Period): Row | undefined {
  if (!first || !last) return row
  const days = Object.entries(row.days || {}).filter(([key]) => key >= first && key <= last).map(([, day]) => day)
  if (!days.length) return
  const sum = (key: 'usd' | 'calls' | 'skipped') => days.reduce((total, day) => total + (day[key] ?? 0), 0)
  const combine = (key: 'tokens' | 'costs') => row[key].map((_, index) => days.reduce((total, day) => total + day[key][index], 0))
  return { ...row, time: Math.max(...days.map(day => day.time)), usd: sum('usd'), skipped: sum('skipped'),
    calls: days.some(day => day.calls === null) ? null : sum('calls'), models: new Set(days.flatMap(day => day.models)),
    tokens: combine('tokens'), costs: combine('costs'), breakdown: days.every(day => day.breakdown !== false) }
}

function inWorkspace(cwd: string | undefined, roots: string[]) {
  return !roots.length || !!cwd && roots.some(root => {
    const relative = path.relative(root, cwd)
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  })
}

export { range, customRange, track, inRange, inWorkspace }
