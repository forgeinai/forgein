#!/usr/bin/env node
// forgein CLI — sign in, keep your AI context in one place, and load it into every session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { VERSION, TOKEN_FILE, CONFIG_DIR, readToken, writeToken, readState, writeState, deviceId, type Context } from './config.js';
import { api, ApiError } from './api.js';
import { locateProject, localFiles, withScope, ctxProjectPath, isContext, mirrorDir, type LocalFile } from './memory.js';
import { installHook, removeHook, hookStatus } from './claude.js';

const HELP = `forgein ${VERSION} — teach your AI once, use it everywhere

  forgein login                 Sign in (opens your browser to approve)
  forgein logout                Sign out and revoke this machine's token
  forgein who                   What your AI tools will know right now
  forgein sync [--dry-run] [--yes]
                                Sync this project's memories; memories marked
                                with a context go to every AI tool
  forgein promote <file> [--ctx work|home|family]
                                Make a memory cross-tool (or --project to undo)
  forgein forget <file>         Delete a memory here and in the cloud
  forgein inject [--hook]       Print your context (Claude Code runs this at
                                session start once 'forgein setup' is done)
  forgein export <cursor|windsurf|copilot|chatgpt|gemini> [--stdout] [--force]
                                Write your context in that tool's format
  forgein ctx [work|home|family] Show or switch the active context
  forgein setup                 Load your context into every Claude Code session
  forgein setup --remove        Undo setup

Environment: FORGEIN_API_URL (default https://api.forgein.ai), FORGEIN_TOKEN,
FORGEIN_NO_TELEMETRY=1`;

type Flags = Record<string, string | boolean>;
function parse(argv: string[]): { cmd: string; args: string[]; flags: Flags } {
  const args: string[] = []; const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      const next = argv[i + 1];
      if (v !== undefined) flags[k!] = v;
      else if (k === 'ctx' && next && !next.startsWith('--')) { flags[k] = next; i++; }
      else flags[k!] = true;
    } else args.push(a);
  }
  return { cmd: args.shift() ?? 'help', args, flags };
}

const out = (s = '') => process.stdout.write(s + '\n');
const err = (s: string) => process.stderr.write(s + '\n');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stripFrontmatter = (s: string) => s.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();

// ── login / logout ───────────────────────────────────────────────────────────

async function login(flags: Flags) {
  const host = os.hostname().replace(/\.local$/, '').slice(0, 60) || 'forgein CLI';
  const clientName = `${host} (${deviceId()})`;
  const start = await api<any>('/api/auth/device/code', { method: 'POST', auth: false, body: JSON.stringify({ clientName }) });
  out(`To sign in, open ${start.verification_uri}`);
  out(`and confirm this code:  ${start.user_code}`);
  if (!flags['no-browser']) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    try { spawn(opener, [start.verification_uri_complete], { stdio: 'ignore', detached: true }).unref(); } catch { /* print only */ }
  }
  out('Waiting for approval…');
  let interval = (start.interval ?? 5) * 1000;
  const deadline = Date.now() + (start.expires_in ?? 600) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    try {
      const res = await api<any>('/api/auth/device/token', { method: 'POST', auth: false, body: JSON.stringify({ device_code: start.device_code }) });
      writeToken(res.access_token);
      const me = await api<any>('/api/auth/user');
      out(`✓ Signed in as ${me.email}. Token saved to ${TOKEN_FILE} (only this user can read it).`);
      if (!hookStatus().installed) out('Next: `forgein setup` loads your context into every Claude Code session.');
      return;
    } catch (e) {
      const code = e instanceof ApiError ? e.body?.error : undefined;
      if (code === 'authorization_pending') continue;
      if (code === 'slow_down') { interval += 5000; continue; }
      if (code === 'expired_token') throw new Error('The code expired before it was approved. Run `forgein login` again.');
      if (code === 'access_denied') throw new Error(e instanceof ApiError && e.body?.error_description ? e.body.error_description : 'Sign-in was denied in the browser.');
      throw e;
    }
  }
  throw new Error('Timed out waiting for approval. Run `forgein login` again.');
}

async function logout() {
  const token = readToken();
  if (!token) { out('Not signed in.'); return; }
  try {
    const tokens = await api<any[]>('/api/tokens');
    const mine = tokens.find((t) => t.tokenPrefix === token.slice(0, 8));
    if (mine) await api(`/api/tokens/${mine.id}`, { method: 'DELETE' });
  } catch { /* still remove locally */ }
  try { fs.unlinkSync(TOKEN_FILE); } catch { /* already gone */ }
  out('✓ Signed out. This machine\'s token was revoked.');
}

// ── who ──────────────────────────────────────────────────────────────────────

async function who() {
  const me = await api<any>('/api/auth/user');
  const active = await api<any>('/api/contexts/active');
  const proj = locateProject();
  const hook = hookStatus();
  out(`Signed in as   ${me.email}`);
  out(`Context        ${active.context}  (${active.files.length} cross-tool file${active.files.length === 1 ? '' : 's'})`);
  for (const f of active.files) out(`                 · ${f.filePath}`);
  if (proj) {
    const files = localFiles(proj.memoryDir);
    const cross = files.filter((f) => f.scope);
    out(`This project   ${files.length} memor${files.length === 1 ? 'y' : 'ies'} here, ${cross.length} marked cross-tool`);
  } else out('This project   no Claude Code memory folder for this directory');
  out(`Claude Code    ${hook.installed ? 'loads your context at every session start' : 'not set up — run `forgein setup`'}`);
  if (hook.legacy) out('               old auto-inject setup found — `forgein setup` replaces it');
}

// ── sync ─────────────────────────────────────────────────────────────────────

type CloudFile = { filePath: string; sha256: string; updatedAt: string };
type Op = { kind: 'push' | 'pull'; target: string; name: string; local?: LocalFile; dest?: string; label: string };

async function manifest(projectPath: string): Promise<CloudFile[]> {
  return api<CloudFile[]>(`/api/memory/files?projectPath=${encodeURIComponent(projectPath)}`);
}

function ensureIndexed(memoryDir: string, name: string, content: string) {
  const index = path.join(memoryDir, 'MEMORY.md');
  if (!fs.existsSync(index)) return;
  const md = fs.readFileSync(index, 'utf8');
  if (md.includes(`(${name})`)) return;
  const desc = content.match(/^description:\s*["']?(.+?)["']?\s*$/m)?.[1] ?? '';
  fs.appendFileSync(index, `${md.endsWith('\n') ? '' : '\n'}- [${name.replace(/\.md$/, '')}](${name})${desc ? ` — ${desc}` : ''}\n`);
}

async function sync(flags: Flags) {
  const proj = locateProject();
  if (!proj) throw new Error('No Claude Code memory folder for this directory. Open it in Claude Code first (memory must be on).');
  const local = localFiles(proj.memoryDir);
  const active = (await api<any>('/api/contexts/active')).context as Context;
  const ctxs = new Set<Context>([active, ...local.flatMap((f) => (f.scope ? [f.scope] : []))]);
  const targets = [proj.key, ...[...ctxs].map(ctxProjectPath)];
  const clouds = new Map<string, CloudFile[]>();
  for (const t of targets) clouds.set(t, await manifest(t));

  const ops: Op[] = [];
  for (const f of local) {
    const target = f.scope ? ctxProjectPath(f.scope) : proj.key;
    const where = f.scope ? `${f.scope} — every AI tool` : 'this project';
    const c = clouds.get(target)!.find((x) => x.filePath === f.name);
    if (!c) ops.push({ kind: 'push', target, name: f.name, local: f, label: `↑ ${f.name}  → ${where}` });
    else if (c.sha256 !== f.sha) {
      const localNewer = fs.statSync(f.file).mtime > new Date(c.updatedAt);
      ops.push(localNewer
        ? { kind: 'push', target, name: f.name, local: f, label: `↑ ${f.name}  → ${where} (changed here)` }
        : { kind: 'pull', target, name: f.name, dest: f.file, label: `↓ ${f.name}  ← ${where} (newer in the cloud)` });
    }
  }
  // Project memories saved on another machine.
  for (const c of clouds.get(proj.key)!) {
    if (!local.some((f) => f.name === c.filePath)) {
      ops.push({ kind: 'pull', target: proj.key, name: c.filePath, dest: path.join(proj.memoryDir, c.filePath), label: `↓ ${c.filePath}  ← this project (from another machine)` });
    }
  }

  const state = readState();
  const firstRun = !(state.syncedProjects ?? []).includes(proj.key);
  out(`forgein sync · project ${proj.key} · context ${active}`);
  if (ops.length === 0) out('✓ Already in sync.');
  for (const o of ops) out('  ' + o.label);
  const applying = !flags['dry-run'] && (flags['yes'] || !firstRun);
  if (ops.length && !applying) {
    out(firstRun && !flags['dry-run']
      ? '\nFirst sync for this project: nothing was changed. Check the list, then run `forgein sync --yes`.'
      : '\nDry run: nothing was changed.');
  }
  if (applying) {
    for (const o of ops) {
      if (o.kind === 'push') {
        await api('/api/memory/files', { method: 'PUT', body: JSON.stringify({ projectPath: o.target, filePath: o.name, content: o.local!.content }) });
      } else {
        const r = await api<any>(`/api/memory/files/${encodeURIComponent(o.name)}?projectPath=${encodeURIComponent(o.target)}`);
        fs.writeFileSync(o.dest!, r.content);
        ensureIndexed(proj.memoryDir, o.name, r.content);
      }
    }
    if (ops.length) out(`✓ Synced: ${ops.filter((o) => o.kind === 'push').length} up, ${ops.filter((o) => o.kind === 'pull').length} down.`);
    writeState({ ...state, syncedProjects: [...new Set([...(state.syncedProjects ?? []), proj.key])] });
  }
  // Refresh the local mirror of the cross-tool context (used by `inject` when offline).
  if (!flags['dry-run']) await refreshMirror().catch(() => {});
  const unmarked = local.filter((f) => !f.scope).length;
  if (unmarked && local.every((f) => !f.scope)) {
    out(`\nAll ${unmarked} memories here stay with this project. To share one with every AI tool: forgein promote <file> --ctx ${active}`);
  }
}

// ── promote ──────────────────────────────────────────────────────────────────

function promote(args: string[], flags: Flags) {
  const proj = locateProject();
  if (!proj) throw new Error('No Claude Code memory folder for this directory.');
  const name = args[0];
  if (!name) throw new Error('Usage: forgein promote <file.md> [--ctx work|home|family] | --project');
  const file = path.join(proj.memoryDir, name.endsWith('.md') ? name : `${name}.md`);
  if (!fs.existsSync(file)) throw new Error(`No memory named ${path.basename(file)} in this project.`);
  const ctx = flags['project'] ? null : (typeof flags['ctx'] === 'string' ? flags['ctx'] : 'work');
  if (ctx !== null && !isContext(ctx)) throw new Error('--ctx must be work, home or family.');
  fs.writeFileSync(file, withScope(fs.readFileSync(file, 'utf8'), ctx));
  out(ctx ? `✓ ${path.basename(file)} now goes to every AI tool (${ctx}). Run \`forgein sync\` to upload it.`
          : `✓ ${path.basename(file)} now stays with this project.`);
}

// ── forget ───────────────────────────────────────────────────────────────────

async function forget(args: string[]) {
  const proj = locateProject();
  if (!proj) throw new Error('No Claude Code memory folder for this directory.');
  const raw = args[0];
  if (!raw) throw new Error('Usage: forgein forget <file.md>');
  const name = raw.endsWith('.md') ? path.basename(raw) : `${path.basename(raw)}.md`;
  const file = path.join(proj.memoryDir, name);
  const scope = fs.existsSync(file) ? localFiles(proj.memoryDir).find((f) => f.name === name)?.scope ?? null : null;
  const targets = [proj.key, ...(scope ? [ctxProjectPath(scope)] : [])];
  let removed = 0;
  for (const t of targets) {
    try { await api(`/api/memory/files/${encodeURIComponent(name)}?projectPath=${encodeURIComponent(t)}`, { method: 'DELETE' }); removed++; }
    catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
  }
  if (fs.existsSync(file)) fs.unlinkSync(file);
  const index = path.join(proj.memoryDir, 'MEMORY.md');
  if (fs.existsSync(index)) {
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').split('\n').filter((l) => !l.includes(`(${name})`)).join('\n'));
  }
  out(`✓ Forgot ${name}${removed ? ' (removed here and from the cloud)' : ' (removed here; it was not in the cloud)'}.`);
}

// ── inject ───────────────────────────────────────────────────────────────────

async function refreshMirror(): Promise<{ context: string; files: { filePath: string; content: string }[] }> {
  const active = await api<any>('/api/contexts/active', { timeoutMs: 4000 });
  const dir = mirrorDir(active.context);
  fs.mkdirSync(dir, { recursive: true });
  const keep = new Set<string>();
  for (const f of active.files) {
    const safe = path.basename(f.filePath);
    keep.add(safe);
    fs.writeFileSync(path.join(dir, safe), f.content);
  }
  for (const n of fs.readdirSync(dir)) if (n.endsWith('.md') && !keep.has(n)) fs.unlinkSync(path.join(dir, n));
  fs.writeFileSync(path.join(path.dirname(dir), '.active'), active.context);
  return active;
}

function readMirror(): { context: string; files: { filePath: string; content: string }[] } | null {
  try {
    const context = fs.readFileSync(path.join(path.dirname(mirrorDir('work')), '.active'), 'utf8').trim();
    if (!isContext(context)) return null;
    const dir = mirrorDir(context);
    return { context, files: fs.readdirSync(dir).filter((n) => n.endsWith('.md')).map((n) => ({ filePath: n, content: fs.readFileSync(path.join(dir, n), 'utf8') })) };
  } catch { return null; }
}

/**
 * Claude Code runs this at session start (SessionStart hook). It prints the governed context from the server: the
 * org's baseline and policies, teammates' shared conventions for this project, and the user's own cross-tool context.
 * The user's own project memory is left out (`own=0`) because Claude Code already loads it. The last result is cached
 * for offline sessions; with no cache, it falls back to the local mirror of the user's own context.
 */
const INJECT_CACHE = path.join(CONFIG_DIR, 'inject-cache.md');
const EMPTY = /No context files synced yet/;
// Memory-file frontmatter (name:/description:/metadata: …) is noise in a session.
const stripAllFrontmatter = (s: string) => s.replace(/(^|\n)---\n(?:name|description|metadata|type|context):[\s\S]*?\n---\n/g, '$1');

async function inject() {
  let body: string | null = null;
  if (readToken()) {
    const proj = locateProject();
    const q = new URLSearchParams(proj ? { projectPath: proj.key, own: '0' } : {});
    try {
      const qs = q.toString();
      body = String(await api<string>(`/api/adapters/claude-code${qs ? `?${qs}` : ''}`, { timeoutMs: 4000 }));
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(INJECT_CACHE, body, { mode: 0o600 });
    } catch {
      try { body = fs.readFileSync(INJECT_CACHE, 'utf8'); } catch { body = null; }
    }
  }
  if (body !== null) {
    if (EMPTY.test(body) && !body.includes('## Org Policy')) return; // nothing to load; stay silent in the session
    out('# Your forgein context');
    out("The user's standing preferences, plus their organization's baseline and policies, synced by forgein. Follow them like CLAUDE.md; org policies take precedence.\n");
    out(stripAllFrontmatter(body.replace(/^# forgein — .*\n+(> Auto-synced[^\n]*\n+)?/m, '')).trim());
    return;
  }
  // Signed out (or never signed in): the local mirror of the user's own context, if any.
  const ctx = readMirror();
  if (!ctx || ctx.files.length === 0) return;
  out(`# Your forgein context (${ctx.context})`);
  out('These are the user\'s own standing preferences and conventions, synced by forgein. Follow them like CLAUDE.md.');
  for (const f of ctx.files) {
    out(`\n## ${f.filePath.replace(/\.md$/, '')}\n`);
    out(stripFrontmatter(f.content));
  }
}

// ── export ───────────────────────────────────────────────────────────────────

const EXPORTS: Record<string, { file?: string; kind: 'text' | 'chatgpt' | 'gemini' }> = {
  cursor: { file: '.cursorrules', kind: 'text' },
  windsurf: { file: '.windsurfrules', kind: 'text' },
  copilot: { file: path.join('.github', 'copilot-instructions.md'), kind: 'text' },
  chatgpt: { kind: 'chatgpt' },
  gemini: { kind: 'gemini' },
};
const MARK = 'generated by forgein';

async function exportTo(args: string[], flags: Flags) {
  const target = args[0] ?? '';
  const spec = EXPORTS[target];
  if (!spec) throw new Error(`Usage: forgein export <${Object.keys(EXPORTS).join('|')}>`);
  const proj = locateProject();
  const q = proj ? `?projectPath=${encodeURIComponent(proj.key)}` : '';
  const body = await api<any>(`/api/adapters/${target}${q}`);
  if (spec.kind === 'chatgpt') {
    out('Paste into ChatGPT → Settings → Personalization → Custom instructions.\n');
    out('— What should ChatGPT know about you? —\n' + body.whatToKnow + '\n');
    out('— How should ChatGPT respond? —\n' + body.howToRespond);
    return;
  }
  if (spec.kind === 'gemini') {
    out('Paste into a Gem\'s instructions at gemini.google.com/gems.\n');
    out(body.systemPrompt);
    return;
  }
  const text = `<!-- ${MARK}: \`forgein export ${target}\` rewrites this file -->\n` + String(body);
  if (flags['stdout']) { out(text); return; }
  const dest = path.join(process.cwd(), spec.file!);
  if (fs.existsSync(dest) && !fs.readFileSync(dest, 'utf8').includes(MARK) && !flags['force']) {
    throw new Error(`${spec.file} already exists and wasn't written by forgein. Use --stdout to compare, or --force to replace it.`);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
  out(`✓ Wrote ${spec.file}`);
}

// ── ctx ──────────────────────────────────────────────────────────────────────

async function ctx(args: string[]) {
  const name = args[0];
  if (!name) {
    const a = await api<any>('/api/contexts/active');
    out(`Active context: ${a.context} (${a.files.length} file${a.files.length === 1 ? '' : 's'}). Switch with: forgein ctx work|home|family`);
    return;
  }
  if (!isContext(name)) throw new Error('Context must be work, home or family.');
  await api('/api/contexts/switch', { method: 'POST', body: JSON.stringify({ context: name }) });
  await refreshMirror().catch(() => {});
  out(`✓ Switched to ${name}. New sessions load your ${name} context.`);
}

// ── setup ────────────────────────────────────────────────────────────────────

function setup(flags: Flags) {
  if (flags['remove']) {
    out(removeHook() ? '✓ Removed the forgein SessionStart hook.' : 'No forgein hook was installed.');
    return;
  }
  for (const line of installHook()) out(`✓ ${line}`);
  out('New Claude Code sessions now start with your forgein context. Check with `forgein who`.');
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main() {
  const { cmd, args, flags } = parse(process.argv.slice(2));
  switch (cmd) {
    case 'login': return login(flags);
    case 'logout': return logout();
    case 'who': case 'whoami': case 'status': return who();
    case 'sync': return sync(flags);
    case 'promote': return promote(args, flags);
    case 'forget': return forget(args);
    case 'inject': return inject();
    case 'export': return exportTo(args, flags);
    case 'ctx': case 'context': return ctx(args);
    case 'setup': return setup(flags);
    case 'version': case '--version': case '-v': return out(VERSION);
    default: return out(HELP);
  }
}

main().catch((e) => {
  // Inside a Claude Code hook, never fail the session start.
  if (process.argv.includes('--hook')) process.exit(0);
  err(`✗ ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});

