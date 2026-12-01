---
description: forgein — teach your AI once, use it everywhere. Subcommands: login, who, ctx, mem, sync, promote, export, setup, optimize, sec.
---

Parse `$ARGUMENTS` — the first word is the subcommand. Route to the matching section below. No argument or an unknown one:
print the usage table and stop.

**Rules for every subcommand**
- forgein's work is done by the `forgein` command line tool. Run it with Bash and show its output. Never read, print or
  pass `~/.config/forgein/token` yourself; the CLI handles the token.
- If `forgein` isn't installed (`command -v forgein` fails), say: `Install the forgein CLI first:
  curl -fsSL https://app.forgein.ai/cli/install | bash` and stop.
- If a command says the person isn't signed in, tell them to run `! forgein login` (the `!` runs it in this session; it
  opens their browser to approve) and stop.

```
FORGEIN — your AI context, in every tool and every session

  /forgein login             Sign in (opens your browser)
  /forgein who               What your AI tools know right now
  /forgein ctx [name]        Show or switch context (work · home · family)
  /forgein mem               List this project's memories
  /forgein mem search <q>    Search them
  /forgein mem add <text>    Save a memory (add "everywhere" to share it
                             with every AI tool)
  /forgein mem prune|audit   Clean up stale or broken memories
  /forgein forget <file>     Delete a memory here and in the cloud
  /forgein promote <file>    Share a memory with every AI tool
  /forgein sync              Sync this project's memories (shows the plan
                             first)
  /forgein export <tool>     cursor · windsurf · copilot · chatgpt · gemini
  /forgein setup             Load your context into every Claude Code session
  /forgein optimize          Find skills for your workflow
  /forgein sec [path]        Security review of staged changes or a path
```

---

## How forgein decides where a memory goes

- A memory **stays with its project** unless its frontmatter has `context: work`, `context: home` or `context: family`.
- Memories with a context go to **every AI tool**: Claude Code sessions (via `forgein setup`), ChatGPT, Gemini, Cursor,
  Windsurf, Copilot and the MCP server.
- Only mark something with a context when the person wants it everywhere (their stack, how they like to work). Rules
  about one repo stay with that repo.

---

## login

Tell the person to run `! forgein login`. Don't run it yourself (it waits for a browser approval). Afterwards run
`forgein who` to confirm.

## who

Run `forgein who` and show the output.

## ctx

Run `forgein ctx` (show) or `forgein ctx <work|home|family>` (switch). Home and family need Pro; show the CLI's message
if it refuses.

---

## mem

Default (no further word): `mem list`. Subcommands: `list`, `search`, `add`, `prune`, `audit`.

**Locate the memory folder** (Claude Code keeps one per project):

```bash
SEARCH_DIR=$(pwd); MEMORY_DIR=""
while [ "$SEARCH_DIR" != "/" ]; do
  CANDIDATE="$HOME/.claude/projects/$(echo "$SEARCH_DIR" | sed 's|[^a-zA-Z0-9]|-|g')/memory"
  if [ -d "$CANDIDATE" ]; then MEMORY_DIR="$CANDIDATE"; break; fi
  SEARCH_DIR=$(dirname "$SEARCH_DIR")
done
```

If none: `No memory folder for this project. Open it in Claude Code with memory on, then try again.` and stop.

### mem list

Read MEMORY.md. For each line matching `- [<Title>](<file>) — <description>`, read the file's frontmatter for its `type` and `context` fields.

Group by context first (work → home → family → untagged), then by type within each group.

```
MEMORY — 8 entries  ·  💼 work (5)  🏠 home (2)  👨‍👩‍👧 family (1)

💼 WORK
  USER (1)
    • user-profile.md           — Who Sudhir is, working style, preferences
  FEEDBACK (2)
    • feedback-commits.md       — Commit message rules for this project
    • feedback-working-style.md — Autonomy level, post without asking
  PROJECT (1)
    • project-portfolio-sprint.md — Active OSS contribution sprint
  REFERENCE (1)
    • reference-blog-repo.md    — shadowmodder.github.io setup notes

🏠 HOME
  PROJECT (2)
    • project-forgein-evening.md — Evening work on forgein platform
    • project-rust-learning.md   — Learning Rust in spare time

👨‍👩‍👧 FAMILY
  USER (1)
    • family-kids-context.md    — Kids' schedule and school context
```

---

### mem search \<query\>

Read all linked files. Return entries whose body contains the query as a whole word or phrase (case-insensitive). Show context tag next to each result.

```
2 matches for "commit"

[feedback-commits.md]  type: feedback  context: 💼 work
  "Commit messages must not mention Claude or AI..."

[feedback-working-style.md]  type: feedback  context: 💼 work
  "...post without asking, commit autonomously..."
```

---

### mem add \<text\> [--ctx work|home|family] [--type user|feedback|project|reference]

1. Type: from `--type`, else infer — "prefer/always/never/I like" → `feedback`; project names, versions, deadlines →
   `project`; URLs, paths, "lives in" → `reference`; otherwise `user`.
2. Scope: add `context: <ctx>` **only** if `--ctx` was given or the person said the memory should apply everywhere (all
   their projects or all their AI tools). Otherwise leave it out: the memory stays with this project.
3. Write `$MEMORY_DIR/<kebab-slug-of-first-5-words>.md`:

```markdown
---
name: <slug>
description: <one-line summary>
metadata:
  type: <type>
context: <ctx>          # only when shared everywhere
---

<the memory; for feedback/project lead with the rule or fact, then **Why:** and **How to apply:** lines>
```

4. Append `- [<Title>](<slug>.md) — <one-line hook>` to `$MEMORY_DIR/MEMORY.md`.
5. Confirm, e.g. `✓ Saved stack.md · every AI tool (work)` or `✓ Saved deploy-steps.md · this project`, then
   `Run /forgein sync to upload it.`

### mem prune

Read all files linked from MEMORY.md. Check each referenced artifact:
- File paths → `test -f <path>`
- GitHub PR/issue URLs → `gh pr view <number> --repo <repo> --json state`
- Function/class names → `grep -r "<name>" .`
- Deadlines where the date has clearly passed

Show one at a time:
```
[project-portfolio-sprint.md]
  References PR #32199 — still open ✓
  → OK

[reference-old-server.md]
  References path ~/servers/old-api/ — does not exist ✗
  Delete this memory? (y/n)
```

On `y`: delete file and remove line from MEMORY.md.

---

### mem audit

Check for structural issues and offer to auto-fix each:

| Check | Auto-fix |
|-------|----------|
| Duplicate slugs in MEMORY.md | Remove duplicate line |
| Link points to non-existent file | Remove broken line |
| Memory file has empty body | Flag for user review |
| MEMORY.md line over 150 chars | Truncate description |
| File missing frontmatter fields | Infer from body and write |

```
MEMORY AUDIT

✓ No duplicate slugs
✗ Broken link: user-expertise.md does not exist → remove? (y/n)
✓ All bodies non-empty
✓ All lines under 150 chars

2 issues found.
```

---
---

## forget

Run `forgein forget <file>` from the project folder and show the output.

## promote

Run `forgein promote <file> --ctx <work|home|family>` (default work), or `forgein promote <file> --project` to make it
project-only again. Then suggest `/forgein sync`.

## sync

1. Run `forgein sync --dry-run` and show the plan.
2. If it lists changes, ask `Sync these? [Y/n]`. On yes run `forgein sync --yes` and show the result.
3. If every memory stays with the project and the person expected them in other tools, explain the rule above and offer
   `/forgein promote <file>`.

## export

Run `forgein export <cursor|windsurf|copilot|chatgpt|gemini>` from the project folder. Cursor, Windsurf and Copilot get a
file in the repo (the CLI won't overwrite a hand-written one without `--force`; ask first). ChatGPT and Gemini print text
to paste into their settings: show it as-is.

## setup

Run `forgein setup`. It adds a Claude Code SessionStart hook that runs `forgein inject` so every new session starts with
the person's context, and removes the old pre-0.5 setup if present. To undo: `forgein setup --remove`.

---

## optimize

Discover and install skills from the forgein public registry that match your workflow.

**Step 1 — Fetch registry**

Try in order, use first that succeeds:
```bash
gh api repos/forgeinai/forgein/contents/registry.json --jq '.content' | base64 -d
```
Fallback: WebFetch `https://raw.githubusercontent.com/forgeinai/forgein/main/registry.json`

Parse JSON. Extract `skills` array.

**Step 2 — Inventory installed skills**

```bash
ls ~/.claude/commands/ 2>/dev/null
```

Strip `.md` extensions. Store as set of installed command names. Exclude from recommendations.

**Step 3 — Gather context signals**

```bash
cat ~/.claude/CLAUDE.md 2>/dev/null
cat CLAUDE.md 2>/dev/null
find ~/.claude/projects -name "MEMORY.md" 2>/dev/null | head -3 | xargs cat 2>/dev/null
forgein inject 2>/dev/null
git log --oneline -20 2>/dev/null
```

Concatenate all output into one context string.

**Step 4 — Score skills (whole-word matching)**

For each uninstalled skill:
```
score = 0
for term in (skill.signals + skill.tags):
    if whole-word match of term in context (case-insensitive):
        score += 1
```

Whole-word: character before and after the match must be non-alphanumeric (not just whitespace). `"pr"` must NOT match inside `"sprint"` or `"improve"`.

**Step 5 — Present top 5**

```
RECOMMENDED SKILLS FOR YOUR WORKFLOW

#  Skill        Score  What it does                        Why it fits you
1  pr-monitor     6    CI status across all open PRs       Matched: "open prs", "github actions"
2  code-review    4    Multi-dimensional diff review       Matched: "pull request", "review"
3  commit         3    Smart conventional commit messages  Matched: "commits", "git"
4  vibe-sec       2    Security scan of staged changes     Matched: "security", "auth"
5  standup        0    Daily standup from git + PRs        No direct signals — ranked by registry order

All skills above are from the public registry — free to install.
```

For skills with score 0, the "Why it fits you" column must read `No direct signals — ranked by registry order` (never show `Matched:` with an empty list).

**Step 6 — Install**

Ask: `Install all 5? [Enter = yes / numbers e.g. 1,3 / none]:`

Default (Enter with no input) = install all.

For each selected skill:
```bash
gh api repos/forgeinai/forgein/contents/<file> --jq '.content' | base64 -d
```
Write to `~/.claude/commands/<install_as>`.

Confirm: `✓ /commit installed — type /commit to use it.`

If user enters `none` or `n`: exit without installing.

---

---

## sec

Security scan on your code: staged git changes by default, or any file or folder you name.

**Step 1 — Get code to scan**

If no argument or argument is `staged`:
```bash
git diff --staged 2>/dev/null
```

If output is empty: ask for a file or folder to scan instead (any path), or stop if the person cancels.

If an argument is a path (not `staged`): read that path (`find <path> -type f` for a directory, then read each file).

**Step 2 — Scan for vulnerability classes**

Check all 8 classes. Record: severity, location (file:line), class name, code snippet ≤80 chars, one-sentence attack scenario.

| Class | Severity | Pattern |
|-------|----------|---------|
| Secrets | critical | Vars named `key/secret/password/token/api_key/auth` with long alphanumeric, base64, or prefixed (`sk-`, `ghp-`, `xox-`, `AKIA`) values |
| Command injection | critical | User input in `subprocess`/`os.system`/`exec`/`eval` with `shell=True` or string concatenation |
| SQL injection | high | User input concatenated into SQL via f-string, `.format()`, or `+` instead of parameterized queries |
| Path traversal | high | User-controlled strings in `open()`/`os.path.join` without `realpath` normalization |
| SSRF | high | User-controlled URLs in `requests`/`httpx`/`fetch`/`urllib` without allowlist |
| XSS | medium | User input in `innerHTML`/`dangerouslySetInnerHTML`/unescaped template output |
| Insecure deserialization | medium | `pickle.loads`, `yaml.load` (not `safe_load`), `eval()` on external data |
| Hardcoded credentials | medium | Literal passwords/tokens in source, config, or test fixtures |

**Step 3 — Output**

Sort: critical → high → medium → low.

```
SECURITY FINDINGS — 1 critical, 1 high, 0 medium, 0 low

CRITICAL  src/auth/login.py:47   Command injection
  snippet: subprocess.run(f"convert {filename}", shell=True)
  attack:  filename="x; rm -rf /" executes arbitrary shell commands

HIGH      config/db.py:12   SQL injection
  snippet: f"SELECT * FROM users WHERE id={user_id}"
  attack:  user_id="1 OR 1=1" dumps entire users table

Summary: 1 critical, 1 high, 0 medium, 0 low
```

If no findings: `✓ Clean — no issues found in the scanned code.`

Always end with:
> Note: heuristic scan only — run Semgrep, Bandit, or CodeQL for production audits.
