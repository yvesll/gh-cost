import type { Dashboard, Period, Preferences, RequestMessage, Session, ViewRow } from './types'
import type { Host } from './hosts'
import * as vscode from 'vscode'
import path from 'node:path'
import fs from 'node:fs'
import { randomBytes } from 'node:crypto'
import { sources, mergeSessions, readHost, detectProfiles } from './hosts'
import { range, customRange, inRange, inWorkspace } from './periods'

const locale = vscode.env.language
const all = 'All workspaces'
const current = 'Current workspace'

function preferences(): Preferences {
  const config = vscode.workspace.getConfiguration('gh-cost')
  return { harness: config.get('harness', 'all'), workspace: config.get<string>('workspace') || '@local', priority: config.get('priority', 'credits') }
}

function summary(rows: ViewRow[], priority: string) {
  const priced = rows.filter(row => row.usd !== null)
  if (!priced.length) return '—'
  const total = priced.reduce((sum, row) => sum + (row.usd ?? 0), 0)
  const usd = priority === 'usd'
  const value = (usd ? total : total * 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: usd ? 4 : 2 })
  return `${priced.some(row => row.source === 'Codex') ? '≈' : ''}${usd ? `$${value}` : `${value} cr`}${rows.some(row => row.skipped || row.usd === null) ? ' *' : ''}`
}

function viewRow(row: Session & { host: string }): ViewRow {
  const { source, id, cwd, time, usd, skipped, calls, tokens, costs, breakdown, models } = row
  return { id, source, host: row.host, cwd: cwd || 'Unknown workspace', time, skipped, calls,
    title: row.title?.replace(/\s+/g, ' ').trim().slice(0, 140) || `Untitled session · ${id.slice(-8)}`,
    models: [...models], usd: calls || row.reported ? usd : null,
    tokens: breakdown === false ? null : tokens, costs: breakdown === false ? null : costs }
}

function activate(context: vscode.ExtensionContext) {
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50)
  bar.name = 'gh-cost'
  bar.command = 'gh-cost.sessions'
  let unit = 'month', offset = 0
  let custom: Period = { label: '' }
  let rows: ReturnType<typeof mergeSessions> = []
  let hosts: Host[] = []
  let panel: vscode.WebviewPanel | undefined

  function render() {
    const roots = (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.fsPath)
    const defaults = preferences()
    const { harness, workspace, priority } = defaults
    const month = range('month', 0)
    const monthly = rows.filter(row => harness === 'all' || row.source === harness)
      .map(row => inRange(row, month)).filter(item => item !== undefined).map(viewRow)
    const local = monthly.filter(row => inWorkspace(row.cwd, roots))
    const selected = workspace === '@local' ? local : workspace === '@all' ? monthly : monthly.filter(row => row.cwd === workspace)
    const scope = workspace === '@local' ? (roots.length ? current : all) : workspace === '@all' ? all : workspace
    const name = harness === 'all' ? 'gh-cost' : harness
    bar.text = `$(graph) ${name} ${summary(selected, priority)}`
    const lines = [`${name} · ${month.label}`, `${scope}: ${summary(selected, priority)}`]
    if (roots.length && workspace !== '@local') lines.push(`${current}: ${summary(local, priority)}`)
    if (roots.length) lines.push(roots.join(', '))
    lines.push('Open dashboard')
    bar.tooltip = lines.join('\n')
    bar.show()
    if (!panel) return
    const period = unit === 'custom' ? custom : range(unit, offset)
    const visible = rows.map(item => inRange(item, period)).filter(item => item !== undefined).map(item => ({
      ...viewRow(item), local: inWorkspace(item.cwd, roots)
    })).sort((left, right) => right.time - left.time)
    const stats = hosts.map(host => `${host.name}: ${host.ms === undefined ? 'reading…' : `${host.rows.length} sessions, ${host.ms} ms`}`)
    const warnings = hosts.flatMap(host => host.warnings)
    const extraHome = vscode.workspace.getConfiguration('gh-cost').get('extraHome', '')
    if (extraHome && !path.isAbsolute(extraHome)) warnings.push('Use an absolute path for the second profile.')
    panel.webview.postMessage({ rows: visible, updated: Math.max(0, ...hosts.map(host => host.updated || 0)), warnings, defaults, stats, extraHome,
      uncBlocked: hosts.some(host => host.uncBlocked),
      hosts: hosts.map(host => host.name), workspaces: [...new Set(rows.map(row => row.cwd).filter(item => item !== undefined))].sort(),
      scoped: roots.length > 0, unit, offset, ...period } satisfies Dashboard)
  }

  function refresh(force = false) {
    for (const host of hosts) {
      if (host.pending || (!force && host.paused)) continue
      if (!force && host.name !== 'Local' && Date.now() - (host.updated ?? 0) < 30000) continue
      host.pending = readHost(host).then(result => { Object.assign(host, result) }).catch(error => {
        host.warnings = [`${host.name}: ${error.message}`]
      }).finally(() => {
        host.pending = undefined
        if (!hosts.includes(host)) return
        rows = mergeSessions(hosts)
        render()
      })
    }
  }

  function configure() {
    hosts = sources(vscode.workspace.getConfiguration('gh-cost')).map(source =>
      hosts.find(host => host.name === source.name && host.roots.every((root, index) => root === source.roots[index])) ||
      { ...source, rows: [], warnings: [] })
    rows = mergeSessions(hosts)
    render()
    refresh(true)
  }

  function open() {
    if (panel) { panel.reveal(); return }
    const scripts = vscode.Uri.joinPath(context.extensionUri, 'dist', 'media')
    const root = vscode.Uri.joinPath(context.extensionUri, 'media')
    unit = 'month'
    offset = 0
    panel = vscode.window.createWebviewPanel('gh-cost.dashboard', 'gh-cost', vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [root, scripts] })
    const webview = panel.webview
    panel.onDidDispose(() => { panel = undefined })
    webview.onDidReceiveMessage(async (message: RequestMessage) => {
      if (message.type === 'ready') render()
      if (message.type === 'detectProfiles') {
        const profiles = await detectProfiles().catch(() => [])
        if (panel?.webview === webview) webview.postMessage({ type: 'profiles', profiles })
      }
      if (message.type === 'refresh') refresh(true)
      if (message.type === 'uncSettings' && hosts.some(host => host.uncBlocked)) {
        await vscode.commands.executeCommand('workbench.action.openSettings', '@id:security.allowedUNCHosts')
      }
      if (message.type === 'period' && ['day', 'week', 'month', 'all'].includes(message.unit) &&
          Number.isInteger(message.offset) && message.offset <= 0 && message.offset >= -10000) {
        unit = message.unit
        offset = message.offset
        render()
      }
      if (message.type === 'custom') {
        const period = customRange(message.first, message.last)
        if (!period) return
        custom = period
        unit = 'custom'
        offset = 0
        render()
      }
      if (message.type === 'settings' && ['all', 'Codex', 'Copilot'].includes(message.harness) &&
          ['credits', 'usd'].includes(message.priority) && typeof message.workspace === 'string' && message.workspace) {
        const config = vscode.workspace.getConfiguration('gh-cost')
        try {
          const home = message.extraHome?.trim() || ''
          if (home && !path.isAbsolute(home)) throw new Error('Use an absolute path for the second profile.')
          if (home !== config.get('extraHome', '')) await config.update('extraHome', home, vscode.ConfigurationTarget.Global)
          for (const key of ['harness', 'workspace', 'priority'] as const) {
            if (config.get(key) !== message[key]) await config.update(key, message[key], vscode.ConfigurationTarget.Global)
          }
          render()
        } catch (error) { vscode.window.showErrorMessage(`gh-cost: ${error instanceof Error ? error.message : String(error)}`) }
      }
    })
    const resource = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(name === 'dashboard.js' ? scripts : root, name)).toString()
    webview.html = fs.readFileSync(path.join(context.extensionPath, 'media', 'index.html'), 'utf8')
      .replace('{{locale}}', locale)
      .replaceAll('{{nonce}}', randomBytes(20).toString('hex')).replace('{{origin}}', webview.cspSource)
      .replace('{{css}}', resource('style.css')).replace('{{js}}', resource('dashboard.js'))
  }

  const timer = setInterval(refresh, 5000)
  context.subscriptions.push(bar, { dispose() { clearInterval(timer); panel?.dispose() } },
    vscode.workspace.onDidChangeWorkspaceFolders(render),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['home', 'copilotHome', 'extraHome'].some(key => event.affectsConfiguration(`gh-cost.${key}`))) configure()
      else if (event.affectsConfiguration('gh-cost')) render()
    }),
    vscode.commands.registerCommand('gh-cost.sessions', open))
  configure()
}

export { activate }
