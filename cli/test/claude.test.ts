import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// `bun run test` sets HOME to a fresh temp dir before the process starts. Refuse to run against anything else: this
// test writes settings.json and CLAUDE.md.
const home = process.env['HOME'] ?? '';
const { installHook, hookStatus, removeHook, SETTINGS_PATH } = await import('../src/claude.js');
const settings = path.join(home, '.claude', 'settings.json');
const tmp = fs.realpathSync(os.tmpdir());
if (!home || !fs.realpathSync(home).startsWith(tmp) || SETTINGS_PATH !== settings) {
  throw new Error(`Refusing to run: HOME (${home}) must be a temp dir and setup must target it (${SETTINGS_PATH}). Use \`bun run test\`.`);
}

test('setup migrates the old install, keeps other hooks, and is idempotent', () => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ model: 'opus', hooks: { PreToolUse: [
    { matcher: '.*', hooks: [{ type: 'command', command: 'bash "$HOME/.forgein/bin/auto-inject.sh"' }] },
    { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep-me' }] },
  ] } }));
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '@~/.forgein/active-context.md\n\n# Mine\n');
  expect(hookStatus()).toEqual({ installed: false, legacy: true });
  installHook();
  installHook();
  const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
  expect(s.model).toBe('opus');
  expect(s.hooks.PreToolUse).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo keep-me' }] }]);
  expect(s.hooks.SessionStart).toHaveLength(1);
  expect(s.hooks.SessionStart[0].hooks[0].command).toContain('inject --hook');
  expect(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8')).toBe('# Mine\n');
  expect(hookStatus()).toEqual({ installed: true, legacy: false });
  expect(removeHook()).toBe(true);
  expect(hookStatus().installed).toBe(false);
});

test('setup refuses to overwrite a settings file that is not valid JSON', () => {
  fs.writeFileSync(settings, '{ not json');
  expect(() => installHook()).toThrow(/isn't valid JSON/);
  expect(fs.readFileSync(settings, 'utf8')).toBe('{ not json');
});
