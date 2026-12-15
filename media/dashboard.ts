type Dashboard = import('../src/types').Dashboard
type DashboardRow = Dashboard['rows'][number]
type Filters = Partial<Record<'search' | 'workspace' | 'source' | 'host' | 'sort' | 'selected', string>>

declare function acquireVsCodeApi(): {
  postMessage(message: import('../src/types').RequestMessage): void
  getState(): Filters | undefined
  setState(state: Filters): void
}

function get(id: 'search' | 'first' | 'last' | 'extraHome'): HTMLInputElement
function get(id: 'profile' | 'workspace' | 'source' | 'host' | 'sort' | 'priority' | 'defaultSource' | 'defaultWorkspace'): HTMLSelectElement
function get(id: 'prev' | 'next'): HTMLButtonElement
function get(id: 'preferences' | 'periodDialog'): HTMLDialogElement
function get(id: 'search' | 'workspace' | 'source' | 'host' | 'sort'): HTMLInputElement | HTMLSelectElement
function get(id: string): HTMLElement
function get(id: string) {
  const control = document.getElementById(id)
  if (!control) throw new Error('Missing control: ' + id)
  return control
}

const host = acquireVsCodeApi()
const locale = document.documentElement.lang
for (const [id, label] of Object.entries({ prev: 'Previous period', next: 'Next period',
  refresh: 'Refresh', settings: 'Settings', workspace: 'Workspace',
  sort: 'Sort', search: 'Search sessions, models or IDs' })) {
  get(id).title = label
  get(id).setAttribute('aria-label', label)
}
get('search').placeholder = get('search').title
const format = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 4 })
const credits = (value: number | null) => value === null ? '—' : format.format(value * 100)
const money = (value: number | null) => value === null ? '—' : currency.format(value)
const primary = (value: number | null) => data.defaults.priority === 'usd' ? money(value) : credits(value)
const secondary = (value: number | null) => value === null ? 'Unpriced' : data.defaults.priority === 'usd' ? `${credits(value)} cr` : money(value)
const amount = (row: DashboardRow) => `${row.usd !== null && row.source === 'Codex' ? '≈ ' : ''}${primary(row.usd)}${row.skipped ? ' *' : ''}`
const sum = (rows: DashboardRow[]) => rows.reduce((total, row) => total + (row.usd || 0), 0)
const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
const date = (time: number) => dateFormat.format(time)
const state = host.getState() || {}
let data: Dashboard
let lastView: string | undefined

function element(tag: string, text?: string | number, className?: string) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = String(text)
  if (className) node.className = className
  return node
}

function showDetails(row?: DashboardRow) {
  const box = get('details')
  box.replaceChildren()
  if (!row) { box.append(element('p', 'Select a session for details')); return }
  const kind = row.source === 'Codex' ? 'Estimated' : 'Reported'
  box.append(element('b', row.source, `tag ${row.source}`), element('h2', row.title), element('small', row.cwd),
    element('strong', amount(row)), element('small', `${get('unit').textContent} · ${secondary(row.usd)} · ${kind}`))
  if (row.skipped) box.append(element('p', '* Incomplete or unpriced records', 'warning'))
  if (row.costs && row.usd !== null) {
    const bar = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    bar.setAttribute('viewBox', '0 0 100 6')
    bar.setAttribute('preserveAspectRatio', 'none')
    bar.classList.add('breakdown')
    const colors = ['#61b4fa', '#41c6a0', '#a58cf4', '#f2ac62']
    let offset = 0
    box.append(bar)
    row.costs.forEach((cost, index) => {
      const width = row.usd ? cost / row.usd * 100 : 0
      const rect = document.createElementNS(bar.namespaceURI, 'rect')
      for (const [key, value] of Object.entries({ x: offset, width, height: 6, fill: colors[index] })) rect.setAttribute(key, String(value))
      bar.append(rect)
      offset += width
      const line = element('div', undefined, 'line charge')
      const label = element('span', ['Input', 'Cache read', 'Cache write', 'Output'][index])
      label.prepend(element('i', undefined, `color${index}`))
      line.append(label, element('small', row.tokens?.[index].toLocaleString(locale) ?? '—'), element('span', primary(cost)))
      box.append(line)
    })
  } else if (row.usd !== null) box.append(element('p', 'Only the total is available.'))
  for (const [label, value] of [['Models', row.models.join(' / ') || '—'], ['Calls', row.calls ?? '—'], ['Updated', date(row.time)], ['Session ID', row.id]]) {
    box.append(element('label', label, 'meta'), element('div', value, 'value'))
  }
}

function draw() {
  if (!data) return
  const query = get('search').value.toLowerCase().trim()
  const workspace = get('workspace').value
  const rows = data.rows.filter(row => (!get('host').value || row.host === get('host').value) &&
    (get('source').value === 'all' || row.source === get('source').value) &&
    (workspace === '@local' ? row.local : workspace === '@all' || row.cwd === workspace) &&
    [row.title, row.cwd, row.id, ...row.models].join(' ').toLowerCase().includes(query))
  if (get('sort').value === 'usd') rows.sort((left, right) => (right.usd ?? -1) - (left.usd ?? -1))
  const priced = rows.filter(row => row.usd !== null)
  get('unit').textContent = data.defaults.priority === 'usd' ? 'USD' : 'AI Credits'
  get('totalLabel').textContent = `Total · ${get('unit').textContent}`
  get('total').textContent = priced.length ? primary(sum(priced)) : '—'
  get('usd').textContent = `${priced.length ? secondary(sum(priced)) : '—'} · ${priced.length}/${rows.length} priced`
  for (const source of ['Codex', 'Copilot']) {
    const group = priced.filter(row => row.source === source)
    get(source.toLowerCase()).textContent = group.length ? primary(sum(group)) : '—'
    get(`${source.toLowerCase()}Count`).textContent = `${group.length} priced · ${group.length ? secondary(sum(group)) : '—'}`
  }
  get('count').textContent = `Sessions / ${rows.length}`
  const current = rows.find(row => `${row.source}:${row.id}` === state.selected) || rows[0]
  const list = get('rows')
  const focus = list.contains(document.activeElement)
  const position = list.scrollTop
  const items = rows.map(row => {
    const button = element('button', undefined, 'row')
    button.setAttribute('aria-pressed', String(row === current))
    const info = element('div', undefined, 'info')
    const subtitle = element('div', undefined, 'subtitle')
    const tag = data.hosts.length > 1 ? `${row.host} · ${row.source}` : row.source
    subtitle.append(element('b', tag, `tag ${row.source}`), element('span', row.cwd), element('time', date(row.time)))
    info.append(element('div', row.title, 'title'), subtitle)
    const cost = element('div', amount(row), 'cost')
    cost.append(element('small', secondary(row.usd)))
    button.append(info, cost)
    button.title = `${row.title}\n${row.cwd}\n${row.id}`
    button.onclick = () => {
      list.querySelector<HTMLElement>('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false')
      button.setAttribute('aria-pressed', 'true')
      state.selected = `${row.source}:${row.id}`
      host.setState(state)
      showDetails(row)
      get('details').scrollTop = 0
    }
    return button
  })
  list.replaceChildren(...(rows.length ? items : [element('p', data.updated ? 'No matching sessions' : 'Loading…')]))
  list.scrollTop = position
  if (focus) list.querySelector<HTMLElement>('[aria-pressed=true]')?.focus({ preventScroll: true })
  showDetails(current)
}

for (const id of ['search', 'source', 'workspace', 'sort', 'host'] as const) {
  if (state[id]) get(id).value = state[id]
  get(id).oninput = () => {
    state[id] = get(id).value
    host.setState(state)
    get('rows').scrollTop = 0
    draw()
  }
}
get('refresh').onclick = () => host.postMessage({ type: 'refresh' })
get('uncSettings').onclick = () => host.postMessage({ type: 'uncSettings' })
function period(unit: string, offset: number) {
  host.postMessage({ type: 'period', unit, offset })
}
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-close]')) button.onclick = () => button.closest('dialog')?.close()
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-unit]')) button.onclick = () => {
  if (button.dataset.unit) period(button.dataset.unit, 0)
  get('periodDialog').close()
}
get('prev').onclick = () => period(data.unit, data.offset - 1)
get('next').onclick = () => period(data.unit, data.offset + 1)
get('periodLabel').onclick = () => {
  if (!data) return
  get('first').value = data.first || ''
  get('last').value = data.last || ''
  get('last').min = get('first').value
  get('periodDialog').showModal()
}
get('first').oninput = () => { get('last').min = get('first').value }
get('periodDialog').onsubmit = () => host.postMessage({ type: 'custom', first: get('first').value, last: get('last').value })
function showProfiles(profiles: string[], selected: string) {
  const paths = new Set([data.extraHome, ...profiles].filter(Boolean))
  get('profile').replaceChildren(new Option('This host only', ''),
    ...Array.from(paths, home => new Option(home, home)), new Option('Enter a path…', '@manual'))
  get('profile').value = selected
  toggleManualProfile()
}
get('profile').onchange = toggleManualProfile
function toggleManualProfile() {
  const manual = get('profile').value === '@manual'
  get('manualProfile').hidden = !manual
  get('extraHome').required = manual
}
get('settings').onclick = () => {
  if (!data) return
  for (const [target, source] of [['defaultSource', 'source'], ['defaultWorkspace', 'workspace']] as const) {
    get(target).replaceChildren(...Array.from(get(source).options, option => option.cloneNode(true)))
  }
  get('defaultSource').value = data.defaults.harness
  get('defaultWorkspace').value = data.defaults.workspace
  get('priority').value = data.defaults.priority
  get('extraHome').value = data.extraHome
  showProfiles([], data.extraHome)
  get('detection').textContent = 'Looking for Windows or running WSL profiles…'
  get('preferences').showModal()
  host.postMessage({ type: 'detectProfiles' })
}
get('preferences').onsubmit = () => {
  const profile = get('profile').value
  host.postMessage({ type: 'settings', harness: get('defaultSource').value, workspace: get('defaultWorkspace').value,
    priority: get('priority').value, extraHome: profile === '@manual' ? get('extraHome').value : profile })
}
window.addEventListener('message', (event: MessageEvent<Dashboard | { type: 'profiles'; profiles: string[] }>) => {
  if ('type' in event.data) {
    if (event.data.type !== 'profiles') return
    if (!get('preferences').open) return
    showProfiles(event.data.profiles, get('profile').value)
    get('detection').textContent = event.data.profiles.length ? '' : 'No profile detected. Enter a path manually or start WSL and reopen Settings.'
    return
  }
  const previous = data
  data = event.data
  if (previous?.unit !== data.unit || previous.label !== data.label) {
    get('rows').scrollTop = 0
    get('details').scrollTop = 0
  }
  const fixed = ['all', 'custom'].includes(data.unit)
  const preset = document.querySelector(`[data-unit="${data.unit}"]`)
  get('periodLabel').textContent = !data.offset && preset ? preset.textContent : data.label
  get('periodLabel').title = data.label || get('periodLabel').textContent || ''
  get('prev').disabled = fixed || data.offset <= -10000
  get('next').disabled = fixed || !data.offset
  get('updated').textContent = data.updated ? `Synced · ${new Date(data.updated).toLocaleTimeString(locale)}` : 'Reading logs…'
  get('warnings').textContent = data.warnings.join(' · ')
  get('uncSettings').hidden = !data.uncBlocked
  get('stats').textContent = data.stats.join(' · ')
  const signature = JSON.stringify([data.rows, data.defaults, data.workspaces, data.hosts, data.scoped, data.label, !!data.updated])
  if (lastView === signature) return
  lastView = signature
  get('host').hidden = data.hosts.length < 2
  get('host').replaceChildren(new Option('All hosts', ''), ...data.hosts.map(name => new Option(name, name)))
  if (get('host').hidden || !data.hosts.includes(state.host || '')) state.host = ''
  get('host').value = state.host || ''
  if (previous?.defaults && previous.defaults.harness !== data.defaults.harness) state.source = data.defaults.harness
  if (previous?.defaults && previous.defaults.workspace !== data.defaults.workspace) state.workspace = data.defaults.workspace
  const workspaces = new Set([...data.workspaces, data.defaults.workspace, state.workspace].filter((name): name is string => !!name && !name.startsWith('@')))
  const local = data.scoped ? 'Current workspace' : 'Current (all)'
  get('workspace').replaceChildren(new Option(local, '@local'), new Option('All workspaces', '@all'),
    ...Array.from(workspaces, name => new Option(name, name)))
  get('workspace').value = state.workspace || data.defaults.workspace
  get('source').value = state.source || data.defaults.harness
  host.setState(state)
  draw()
})
host.postMessage({ type: 'ready' })
