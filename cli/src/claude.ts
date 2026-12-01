import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, FORGEIN_DIR } from './config.js';

const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const CLAUDE_MD = path.join(CLAUDE_DIR, 'CLAUDE.md');
const LEGACY_IMPORT = '@~/.forgein/active-context.md';

/** Where setup writes (exported so tests can prove they're pointed at a temp home before touching anything). */
export const SETTINGS_PATH = SETTINGS;

/** The command a hook should run: the installed binary if present (hooks don't always inherit the login PATH). */
export function forgeinCommand(): string {
  const installed = path.join(FORGEIN_DIR, 'bin', 'forgein');
  return fs.existsSync(installed) ? `"${installed}"` : 'forgein';
}

function readSettings(): any {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch (e: any) {
    if (e?.code === 'ENOENT') return {};
    throw new Error(`${SETTINGS} isn't valid JSON; fix it first (forgein won't overwrite it).`);
  }
}

const isOurs = (h: any) => typeof h?.command === 'string' && /forgein(["\s]|$).*inject|auto-inject\.sh/.test(h.command);

export function hookStatus(): { installed: boolean; legacy: boolean } {
  const s = readSettings();
  const start = (s.hooks?.SessionStart ?? []) as any[];
  const pre = (s.hooks?.PreToolUse ?? []) as any[];
  const installed = start.some((g) => (g.hooks ?? []).some(isOurs));
  const legacy = pre.some((g) => (g.hooks ?? []).some(isOurs))
    || (fs.existsSync(CLAUDE_MD) && fs.readFileSync(CLAUDE_MD, 'utf8').includes(LEGACY_IMPORT));
  return { installed, legacy };
}

/** Adds a SessionStart hook that runs `forgein inject --hook`, so every Claude Code session starts with your context.
 *  Removes the pre-0.5 setup (PreToolUse auto-inject.sh and the CLAUDE.md import). Idempotent; other hooks untouched. */
export function installHook(): string[] {
  const done: string[] = [];
  const s = readSettings();
  s.hooks ??= {};
  const strip = (groups: any[] | undefined) => (groups ?? [])
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h: any) => !isOurs(h)) }))
    .filter((g) => g.hooks.length > 0);
  const hadLegacy = (s.hooks.PreToolUse ?? []).some((g: any) => (g.hooks ?? []).some(isOurs));
  s.hooks.PreToolUse = strip(s.hooks.PreToolUse);
  if (s.hooks.PreToolUse.length === 0) delete s.hooks.PreToolUse;
  if (hadLegacy) done.push('removed the old per-tool auto-inject hook');
  s.hooks.SessionStart = strip(s.hooks.SessionStart);
  s.hooks.SessionStart.push({
    matcher: 'startup|resume|clear|compact',
    hooks: [{ type: 'command', command: `${forgeinCommand()} inject --hook`, timeout: 10 }],
  });
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  if (fs.existsSync(SETTINGS)) fs.copyFileSync(SETTINGS, SETTINGS + '.forgein-backup');
  fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n');
  done.push(`SessionStart hook in ${SETTINGS}`);
  if (fs.existsSync(CLAUDE_MD)) {
    const md = fs.readFileSync(CLAUDE_MD, 'utf8');
    if (md.includes(LEGACY_IMPORT)) {
      fs.writeFileSync(CLAUDE_MD, md.split('\n').filter((l) => l.trim() !== LEGACY_IMPORT).join('\n').replace(/^\n+/, ''));
      done.push(`removed the old ${LEGACY_IMPORT} line from ${CLAUDE_MD}`);
    }
  }
  return done;
}

export function removeHook(): boolean {
  const s = readSettings();
  if (!s.hooks?.SessionStart) return false;
  const before = JSON.stringify(s.hooks.SessionStart);
  s.hooks.SessionStart = (s.hooks.SessionStart as any[])
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h: any) => !isOurs(h)) }))
    .filter((g) => g.hooks.length > 0);
  if (s.hooks.SessionStart.length === 0) delete s.hooks.SessionStart;
  if (JSON.stringify(s.hooks.SessionStart) === before) return false;
  fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2) + '\n');
  return true;
}
