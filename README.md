# forgein

**Teach your AI once, use it everywhere.** Your stack, conventions and preferences live in one place; every Claude Code
session starts with them, and the same context exports to ChatGPT, Gemini, Cursor, Windsurf and Copilot.

→ [forgein.ai](https://forgein.ai) · [app.forgein.ai](https://app.forgein.ai)

---

## Install

```bash
curl -fsSL https://app.forgein.ai/cli/install | bash
forgein login     # approve in your browser
forgein setup     # load your context into every Claude Code session
```

The installer downloads the `forgein` binary for your Mac or Linux machine from this repo's
[releases](https://github.com/forgeinai/forgein/releases), checks it against `SHA256SUMS`, puts it in `~/.forgein/bin`
(linked from `~/.local/bin`), and installs the `/forgein` skill for Claude Code. No sudo, no Node or Python needed.
Source: [`cli/`](cli/) (MIT).

---

## How it works

- **Memories stay with their project by default.** Claude Code already keeps per-project memories; `forgein sync`
  backs them up and brings them to your other machines.
- **Mark a memory with a context to share it everywhere**: `forgein promote stack.md --ctx work` (or `context: work` in
  its frontmatter, or `/forgein mem add … everywhere`). Contexts: work, home, family (home and family are Pro).
- **Every Claude Code session starts with your context**: `forgein setup` adds a SessionStart hook that runs
  `forgein inject`. Works offline from a local copy.
- **Other tools** get the same context, two ways:

| Tool | How | Kind |
|---|---|---|
| **Claude Code** | SessionStart hook (`forgein setup`) | Live: every new session |
| **MCP apps** (Claude, ChatGPT, Claude Code, Cursor…) | `https://api.forgein.ai/mcp`: sign in with forgein (OAuth), no token to copy. Tools: get_context, search_memory, save_memory ([how to connect](https://app.forgein.ai/docs/mcp)) | Live: read and save on request |
| **Cursor** | `.cursorrules` | Export: `forgein export cursor` |
| **Windsurf** | `.windsurfrules` | Export: `forgein export windsurf` |
| **GitHub Copilot** | `.github/copilot-instructions.md` | Export: `forgein export copilot` |
| **ChatGPT** | Custom Instructions text to paste | Export: `forgein export chatgpt` |
| **Gemini** | Gem instructions text to paste | Export: `forgein export gemini` |

Exports are snapshots: run them again after your context changes.

---

## Commands

```
forgein login | logout          Sign in (browser approval) / sign out and revoke this machine's token
forgein who                     What your AI tools know right now
forgein ctx [work|home|family]  Show or switch the active context
forgein sync [--dry-run]        Sync this project's memories (the first sync only shows the plan)
forgein promote <file> --ctx X  Share a memory with every AI tool (--project to undo)
forgein forget <file>           Delete a memory here and in the cloud
forgein inject                  Print your context (what the Claude Code hook loads)
forgein export <tool>           cursor · windsurf · copilot · chatgpt · gemini
forgein setup [--remove]        Add or remove the Claude Code SessionStart hook
```

Inside Claude Code, `/forgein` wraps the same commands and adds `mem list|search|add|prune|audit`, `optimize` (skill
recommendations) and `sec` (security review of staged changes). The skill never reads your token; the CLI does.

**Free:** one machine, the work context, all exports. **Pro ($4.99/month):** more machines, home and family contexts,
team sharing.

---

### `/forgein optimize` — algorithm

```
1. FETCH REGISTRY
   gh api repos/forgeinai/forgein/contents/registry.json | base64 -d
   → fallback: WebFetch raw.githubusercontent.com

2. INVENTORY INSTALLED
   ls ~/.claude/commands/
   → set of already-installed skill names (exclude from results)

3. GATHER CONTEXT SIGNALS
   cat ~/.claude/CLAUDE.md          (global instructions)
   cat CLAUDE.md                    (project instructions)
   find ~/.claude/projects -name MEMORY.md | xargs cat  (memory index)
   git log --oneline -20            (recent commit topics)
   → single context string

4. SCORE SKILLS (word-boundary matching)
   for each skill not installed:
     score = 0
     for term in (skill.signals + skill.tags):
       if term matches as a whole word in context (case-insensitive):
         score += 1
   
   Whole-word rule: char before and after match must be non-alphanumeric.
   "pr" does NOT match "sprint". "git" does NOT match "digital".

5. RANK + RECOMMEND
   sort by score desc → take top 5
   show: skill name, score, description, matched terms

6. INTERACTIVE INSTALL
   default: Enter = install all
   or pick by number: "1,3"
   or "none" to cancel
   
   install: gh api .../contents/<file> | base64 -d → write to ~/.claude/commands/
```

---

### `/forgein mem` — architecture

Claude Code's auto-memory system stores context across sessions as markdown files. `MEMORY.md` is the index; each linked file is one memory with frontmatter:

```markdown
---
name: feedback-commits
description: Commit message rules — no Claude/AI attribution
metadata:
  type: feedback        # user | feedback | project | reference
context: work           # optional: share with every AI tool (work | home | family)
---

Commit messages must not mention Claude, AI, or any collaboration.

**Why:** commits must appear as the user's own organic work.
**How to apply:** never add Co-Authored-By lines. Write messages in first person.
```

**Operations:**

| Subcommand | What it does |
|-----------|-------------|
| `list` | Read MEMORY.md, fetch each file's type from frontmatter, group and display |
| `search <q>` | Read all linked files, return whole-word matches in body |
| `add <type> <content>` | Write new file with frontmatter, append pointer to MEMORY.md |
| `prune` | For each memory, verify referenced artifacts still exist (PRs, files, functions). Flag stale. |
| `audit` | Structural checks: broken links, duplicates, missing frontmatter, lines > 150 chars |
| `sync` | `forgein sync`: back up and bring this project's memories to your other machines; memories with a `context:` go to every AI tool. Sign in first with `forgein login`. |

Memory types:
- **user** — who the user is, expertise, working style
- **feedback** — how Claude should behave (corrections AND confirmed approaches)
- **project** — active work, goals, deadlines
- **reference** — where to find things (Linear boards, dashboards, docs)

---

### `/forgein sec` — scan algorithm

```
1. GET CODE
   git diff --staged          (default)
   <path>                     (if argument given)
   
   If staged diff is empty → ask user for a path. Never silently scan.

2. SCAN 8 VULNERABILITY CLASSES
   
   Class              Severity  What to look for
   ─────────────────────────────────────────────────────────────────
   Secrets            critical  Long string literals in key/secret/token vars
   Command injection  critical  User input in subprocess/eval/shell=True
   SQL injection      high      User input concatenated into SQL strings
   Path traversal     high      User input in open()/join() without realpath
   SSRF               high      User-controlled URLs fetched server-side
   XSS                medium    User input in innerHTML/unescaped templates
   Insecure deser.    medium    pickle.loads / yaml.load / eval on external data
   Hardcoded creds    medium    Literal passwords/tokens in source or config

3. OUTPUT
   Sort: critical → high → medium → low
   Each finding: severity, file:line, class, snippet (≤80 chars), attack scenario
   
   If no findings: "✓ Clean"
   Always: remind user to run a real SAST tool for production
```

---

## Registry format

`registry.json` is the skill index. Each entry:

```json
{
  "id": "commit",
  "command": "commit",
  "name": "Smart Commit",
  "description": "Generates conventional commit messages from staged changes.",
  "tags": ["git", "productivity", "conventional commits"],
  "signals": ["commits", "commit messages", "changelog", "semantic versioning"],
  "author": "forgein-ai",
  "version": "1.0.0",
  "file": "skills/commit.md",
  "install_as": "commit.md"
}
```

- **`tags`** — broad categories (used in scoring)
- **`signals`** — specific phrases that indicate a user needs this skill (used in scoring)
- **`file`** — path to the skill `.md` file in this repo
- **`install_as`** — filename written to `~/.claude/commands/`

**Scoring weight:** `tags` and `signals` are treated equally. A skill with 3 tag matches and 2 signal matches scores 5.

---

## Skills in the registry

| Skill | Command | Description |
|-------|---------|-------------|
| Forgein | `/forgein` | Auth, memory sync, multi-tool export, security check, skill optimizer |
| Vibe Sec | `/sec` | Standalone security check |
| Claude Mem | `/mem` | Standalone memory manager |
| Code Review | `/review` | Bugs, perf, security, style — parallel passes |
| Smart Commit | `/commit` | Conventional commit messages from staged diff |
| Standup | `/standup` | Daily standup from git log + open PRs |
| PR Monitor | `/pr-monitor` | CI status across all open PRs |
| Test Gen | `/test-gen` | Generate tests — auto-detects pytest/jest/go |
| Explain Codebase | `/explain` | Architecture map for new contributors |
| Changelog | `/changelog` | CHANGELOG.md from git log between tags |

---

## Submit a skill

1. Add your `.md` file to `skills/`
2. Add an entry to `registry.json`
3. Open a PR

**Skill file format:** A markdown file with a YAML frontmatter `description` field. The body is instructions to Claude — what to do, what tools to use, what output to produce. Written in second person imperative. See any existing skill file as a template.

Good signals are specific phrases that appear in someone's CLAUDE.md or git log when they *need* your skill. Bad signals are things everyone has ("code", "files", "project").

---

## How Claude skills work

Skills are markdown files in `~/.claude/commands/`. When you type `/forgein`, Claude reads `forgein.md` and follows its instructions — using your local shell, files, and APIs. No server. No telemetry. Runs entirely in your Claude Code session.

The skill file is the product. It tells Claude: what the user wants, what tools to call, what output format to use.

---

## Free vs. Pro

| | Free | Pro ($4.99/mo) | Team |
|---|---|---|---|
| All exports + MCP server + Claude Code hook | ✓ | ✓ | ✓ |
| Machines (signed-in CLIs / API tokens) | 1 | 10 | 10 |
| Contexts (Work/Home/Family) | Work only | All 3 | All 3 |
| Private skills | — | ✓ | ✓ |
| Team memory sharing | — | — | ✓ |
| Org baseline templates | — | — | ✓ |
| AI adoption analytics | — | — | ✓ |

The portability mechanism — every adapter, the full MCP server — is free. Pro adds machines and contexts. Team gates organizational features.

---

## License

MIT — CLI and skill files in this repo ([forgeinai/forgein](https://github.com/forgeinai/forgein))

The hosted sync service at [app.forgein.ai](https://app.forgein.ai) is separate and not MIT-licensed.

## Labs

Hands-on labs for the [SAGE7 FDE and Head of AI bootcamp](https://sage7.ai/learn/fde-ai-leadership):

- [`labs/evals`](labs/evals): Day 4, an eval that fails the build. Results open in [app.forgein.ai/labs/evals](https://app.forgein.ai/labs/evals).
