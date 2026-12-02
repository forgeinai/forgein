import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const VERSION = '0.5.1';
export const API = (process.env['FORGEIN_API_URL'] ?? 'https://api.forgein.ai').replace(/\/$/, '');
// HOME first: it's what users and tests expect to control; os.homedir() is the fallback.
export const HOME = process.env['HOME'] || os.homedir();
export const CONFIG_DIR = path.join(HOME, '.config', 'forgein');
export const TOKEN_FILE = path.join(CONFIG_DIR, 'token');
export const STATE_FILE = path.join(CONFIG_DIR, 'state.json');
export const FORGEIN_DIR = path.join(HOME, '.forgein');
export const CONTEXTS_DIR = path.join(FORGEIN_DIR, 'contexts');
export const CLAUDE_DIR = path.join(HOME, '.claude');
export const CONTEXTS = ['work', 'home', 'family'] as const;
export type Context = (typeof CONTEXTS)[number];

/** The token never goes to stdout: commands read it from here (or FORGEIN_TOKEN) and send it as a header only. */
export function readToken(): string | null {
  const env = process.env['FORGEIN_TOKEN'];
  if (env) return env.trim();
  try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim() || null; } catch { return null; }
}

export function writeToken(token: string) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(TOKEN_FILE, token + '\n', { mode: 0o600 });
  fs.chmodSync(TOKEN_FILE, 0o600);
}

/** A random id per install, so two machines with the same hostname ("MacBook-Pro") get separate tokens and signing in
 *  on one never signs the other out. */
export function deviceId(): string {
  const file = path.join(CONFIG_DIR, 'device-id');
  try { const id = fs.readFileSync(file, 'utf8').trim(); if (/^[a-f0-9]{6}$/.test(id)) return id; } catch { /* new install */ }
  const id = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0');
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, id + '\n');
  return id;
}

export function readState(): { syncedProjects?: string[] } {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}

export function writeState(s: object) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + '\n');
}
