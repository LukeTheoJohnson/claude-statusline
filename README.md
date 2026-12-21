# statusline

A compact status line for Claude Code and Codex CLI. Both integrations share the statusline name and design, and install independently.

- [Claude Code installation](#install-for-claude-code)
- [Codex CLI installation](#install-for-codex)

Example output rendered from each integration with sample session data:

![Claude Code statusline showing turn count and context tokens](assets/statusline.png)

![Codex CLI statusline showing turn count and context tokens](assets/statusline-codex.png)

## Design notes

- **information must be relevant:** Each piece of displayed info has direct impact on the next prompt. 
- **No extra bloat:** Renders from one payload. Nothing to install
- **Half screen width considered:** The line is kept deliberately short so it stays readable in split pane terminals. Running several panes side by side (Windows Terminal `Ctrl+Shift+D`, tmux splits) shouldn't lose info.
- **Density->Clarity:** Segments are encoded in the fewest characters that stay unambiguous. e.g `label:value`, glyphs and arrows over words (`→2h14m`, not "resets in 2h 14m").  Density serves clarity
- **Colour coding:** Text colour carries meaning as well. The traffic light thresholds on context and rate limits are readable. Main branch is red.

## Details

| Segment | Meaning |
| --- | --- |
| `main` / `feature-x` | Current git branch. **Red on `main`/`master`** as a commit guard. |
| `Opus 4.8` | Active model (`display_name`, straight from the payload). |
| `E:high` | Reasoning effort level. |
| `turns:12` | User prompts in the local conversation transcript; tool results excluded. Hidden when the transcript is unavailable. |
| `+120/-34` | Lines added / removed this session (keep grounded with code changes). |
| `$0.42` | Estimated session cost in USD, hidden when rate limits are present. |
| `ctx:38% 76k/200k` | Context used, calculated from tokens against the active model?s CLI-reported window when available, with used/total tokens when supplied by the CLI (including cached input for Claude Code). Green below 15%, amber from 15% and red from 50%. |
| `5h:61%████│░░░→2h14m` | Five-hour quota used, elapsed time marker and countdown to reset. |
| `7d:41%███░│░░░→2d23h` | Weekly quota used, elapsed time marker and countdown to reset. |

## Claude Code requirements

- `bash`
- `node` on your `PATH`

## Install for Claude Code

1. Copy `statusline-command.sh` to `~/.claude/statusline-command.sh`.
2. Point Claude Code at it in `~/.claude/settings.json`:

   ```json
   {
     "statusLine": {
       "type": "command",
       "command": "bash ~/.claude/statusline-command.sh",
       "refreshInterval": 10
     }
   }
   ```

   `refreshInterval` (seconds) re-runs the script on a timer as well as on events — without it the reset countdowns freeze while the session sits idle.

3. Restart Claude Code.

### Windows

Claude Code runs the command through `bash` (Git Bash / WSL). `~` isn't always expanded, so use an absolute path with forward slashes:

```json
{
  "statusLine": {
    "type": "command",
    "command": "bash C:/Users/YOU/.claude/statusline-command.sh",
    "refreshInterval": 10
  }
}
```

## Astra for Codex CLI

[`astra-statusline.cjs`](astra-statusline.cjs) runs as a local stdio MCP provider. It follows the displayed thread, including when you switch models. It needs Node.js 18+ and a Codex CLI with custom status line providers (tested on 0.179.0). Git enables the repository fields.

```text
main|Astra|E:high|+12/-3|ctx:38%|5h:61%████│░░░→2h14m|7d:41%███░│░░░→2d23h
```

- Codex supplies the model, reasoning effort, context and usage limits. Unavailable fields stay hidden. Each bar shows usage against elapsed time (`│`). Red warns when usage is high or on course to run out early.
- `+12/-3` counts tracked changes against `HEAD`, including staged and unstaged edits from any session. Untracked files are excluded. Linked worktrees show `wt:<folder>`. Git refreshes every five seconds.
- The provider reads Codex snapshots and runs local Git commands. Turn counts read the active thread?s local session log under `CODEX_HOME` (normally `~/.codex`), refreshed every five seconds. Remote or unavailable logs leave the count hidden. It needs no API key or npm packages.

### Install for Codex

1. Copy `astra-statusline.cjs` to your Codex home (normally `~/.codex/`).
2. Add the following settings to `~/.codex/config.toml`. If you already have a `[tui]` section, put the `status_line_provider` line inside it. Replace the example path with the **absolute** path to your copy. On Windows, use forward slashes such as `C:/Users/YOU/.codex/astra-statusline.cjs`.

   ```toml
   [tui]
   status_line_provider = { server = "astra-statusline", tool = "statusline" }

   [mcp_servers.astra-statusline]
   command = "node"
   args = ["/home/YOU/.codex/astra-statusline.cjs"]
   ```

3. Restart Codex CLI. Run `codex mcp get astra-statusline` to check registration. You can also select **Astra statusline** from `/statusline` → **Choose a status line provider**.

To revert, select **Default status line** in the same menu and run `codex mcp remove astra-statusline`.

Run `node --test test/astra.test.cjs` from this repository to check rendering, Git integration and MCP discovery offline.

## Licence

MIT — see [LICENSE](LICENSE).
