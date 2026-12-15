interface Usage {
  time: number
  calls: number | null
  skipped: number
  usd: number
  tokens: number[]
  costs: number[]
  breakdown?: boolean
  reported?: boolean
}

export interface Day extends Usage {
  models: string[]
}

export interface Session extends Usage {
  id: string
  source: string
  title?: string
  cwd?: string
  model?: string
  models: Set<string>
  usageTime?: string
  days?: Record<string, Day>
  last: number
  long: number
  nano: number
  seen: Set<string>
}

export interface Period {
  first?: string
  last?: string
  label: string
}

export interface Preferences {
  harness: string
  workspace: string
  priority: string
}

export type RequestMessage =
  | { type: 'ready' | 'refresh' | 'uncSettings' | 'detectProfiles' }
  | { type: 'period'; unit: string; offset: number }
  | { type: 'custom'; first: string; last: string }
  | ({ type: 'settings'; extraHome: string } & Preferences)

export interface ViewRow extends Pick<Session, 'id' | 'source' | 'time' | 'calls' | 'skipped'> {
  title: string
  cwd: string
  host: string
  models: string[]
  usd: number | null
  tokens: number[] | null
  costs: number[] | null
}

export interface Dashboard extends Period {
  rows: (ViewRow & { local: boolean })[]
  defaults: Preferences
  extraHome: string
  updated: number
  warnings: string[]
  stats: string[]
  uncBlocked: boolean
  hosts: string[]
  workspaces: string[]
  scoped: boolean
  unit: string
  offset: number
}
