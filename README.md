# GH Cost

See GitHub Copilot credits and estimated Codex costs by workspace, session and date. GH Cost reads local logs without uploading them or connecting to your billing account.

Run **GH Cost: Open Dashboard** or click the monthly total in the status bar. In the Agents window, use **Ctrl+Alt+G** (**Cmd+Alt+G** on macOS).

- Select a session to inspect model usage and available token costs.
- Choose a calendar period or an inclusive date range. Weeks start on Monday in the extension host's time zone.
- Use **Settings** to choose the default harness, workspace and display unit. Dashboard filters are temporary.

## Data sources

Install the extension where your sessions run. With Remote SSH or WSL, that usually means the remote host.

| Source | Default location | Override |
| --- | --- | --- |
| Copilot | `~/.copilot/session-state` | `gh-cost.copilotHome` |
| Codex via `vscode-proxy` | `$CODEX_HOME/sessions` or `~/.codex/sessions` | `gh-cost.home` |

Set overrides to the parent directory of `session-state` or `sessions`. The local index in `~/.cache/gh-cost` stores usage totals, session IDs, paths and file offsets, not conversation text.

### Second host (experimental)

In **Settings → Include usage from another host**, choose a profile and save. WSL looks up the signed-in Windows user's home. Windows checks the default user of each running WSL distribution. Detection only suggests paths; it does not read session logs. Saving a profile starts the first scan. Subsequent scans reuse the index and read appended records. Select **This host only** and save to stop.

If detection fails, choose **Enter a path…** or set `gh-cost.extraHome` to `/mnt/c/Users/<user>` from WSL or `\\wsl.localhost\<distro>\home\<user>` from Windows. Use a trusted home directory, not its `.copilot` or `.codex` subdirectory. Reading a saved WSL path may start that distribution.

Choose **All workspaces** and **All hosts** for combined usage. Paths are shown as logged, not translated between operating systems. When both hosts have the same harness and session ID, the more recently modified log wins. The footer shows raw session counts and scan times before merging. Local logs refresh every five seconds, the second profile about every 30 seconds. Refresh scans both immediately unless already running.

If Windows VS Code blocks `wsl.localhost`, click **Open UNC Settings**. In Windows **User** settings, add `wsl.localhost` (no backslashes) to `security.allowedUNCHosts` if you trust it. Keep existing entries and restart VS Code. This permits access to the host, not just one profile. GH Cost does not change this setting.

For Codex titles missing from the session index, Windows runs `/usr/bin/python3` in the selected WSL distribution to query its SQLite database read-only. If unavailable, usage still appears with fallback titles.

## Reading the totals

Copilot reports credits directly. Codex estimates (`≈`) use a [GitHub rate snapshot](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing) from December 14, 2026. One credit represents $0.01. An asterisk marks incomplete usage. Totals exclude plan allowances, discounts and missing logs. They are not invoices.

## Development

Use Node.js 22 or later. Run `npm ci` to install development dependencies, `npm test` to compile and run the tests, and `npm run package` to build the VSIX.

Released under the [MIT License](./LICENSE).
