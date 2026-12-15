import type { Session } from './types'

interface CodexEvent {
  type: string
  timestamp?: string
  payload?: {
    id?: string
    cwd?: string
    model_provider?: string
    model?: string
    type?: string
    info?: {
      total_token_usage?: { total_tokens: number }
      last_token_usage?: {
        total_tokens: number
        input_tokens: number
        cached_input_tokens: number
        cache_write_input_tokens?: number
        output_tokens: number
      }
    }
  }
}

const rates: Record<string, number[]> = {
  'gpt-5.3-codex': [1.75, 0.175, 1.75, 14, Infinity],
  'gpt-5.4-nano': [0.20, 0.02, 0.20, 1.25, Infinity],
  'gpt-5.6-luna': [0.20, 0.02, 0.25, 1.20, 200000],
  'gpt-5.6-sol': [4, 0.40, 5, 20],
  'gpt-6-astra': [10, 1, 12.50, 50],
  'gpt-6-luna': [0.10, 0.01, 0.125, 0.50],
  'gpt-6-sol': [2, 0.20, 2.50, 10],
  'gpt-6.1-sol': [2, 0.10, 2.50, 10],
  'gpt-6.1-terra': [1, 0.05, 1.25, 5],
  'gpt-6.2-astra': [8, 0.40, 10, 40],
  'gpt-6.2-sol': [2, 0.10, 2.50, 10],
  'gpt-6.3-astra': [8, 0.40, 10, 40]
}

function session(): Session {
  return { id: '', source: 'Codex', time: 0, nano: 0, seen: new Set(), last: 0, calls: 0, long: 0, skipped: 0, usd: 0, models: new Set(),
    tokens: [0, 0, 0, 0], costs: [0, 0, 0, 0] }
}

function consume(state: Session, line: string) {
  if (!line || !/session_meta|turn_context|token_count/.test(line)) return
  let event: CodexEvent
  try { event = JSON.parse(line) } catch { state.skipped++; return }
  const data = event.payload
  if (!data) return
  if (event.type === 'session_meta') {
    if (data.model_provider === 'vscode-proxy' && data.id) {
      state.id = data.id
      state.cwd = data.cwd
    }
    return
  }
  if (event.type === 'turn_context') state.model = data.model
  if (event.type !== 'event_msg' || data.type !== 'token_count' || !data.info) return
  state.usageTime = event.timestamp
  const total = data.info.total_token_usage?.total_tokens
  const usage = data.info.last_token_usage
  if (total === undefined || !Number.isSafeInteger(total) || !usage) { state.skipped++; return }
  if (total === state.last) return
  if (total - state.last !== usage.total_tokens) state.skipped++
  state.last = total
  state.models.add(state.model || 'unknown')
  const rate = state.model && Object.hasOwn(rates, state.model) && rates[state.model]
  const { input_tokens: input, cached_input_tokens: read, output_tokens: output } = usage
  const write = usage.cache_write_input_tokens ?? (rate && rate[4] === Infinity ? 0 : NaN)
  const counts = [input - read - write, read, write, output]
  if (!rate || !counts.every(value => Number.isSafeInteger(value) && value >= 0)) {
    state.skipped++
    return
  }
  const long = input > (rate[4] ?? 272000)
  if (long) state.long++
  if (state.calls !== null) state.calls++
  counts.forEach((count, index) => {
    const amount = count * rate[index] * (long ? (index === 3 ? 1.5 : 2) : 1) / 1e6
    state.tokens[index] += count
    state.costs[index] += amount
    state.usd += amount
  })
}

function price(state: Session) {
  return state.calls ? `${state.skipped ? 'Partial ' : ''}≈ ${(state.usd * 100).toFixed(2)} AI Credits · $${state.usd.toFixed(4)}` : 'No priced usage'
}

function details(state: Session) {
  const [fresh, read, write] = state.tokens
  const input = fresh + read + write
  return [state.title, state.id, state.cwd, [...state.models].join(' / '), price(state),
    `${state.calls} calls (${state.long} long context) · ${input ? (100 * read / input).toFixed(1) : 0}% cache hit rate`,
    ...['Input', 'Cache read', 'Cache write', 'Output'].map((label, index) =>
      `${label}  ${state.tokens[index].toLocaleString()} tokens  ·  $${state.costs[index].toFixed(5)}`),
    state.skipped ? `${state.skipped} incomplete or unpriced records` : ''].filter(Boolean).join('\n')
}

export { session, consume, price, details }
