import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CLAUDE_DIR, CONTEXTS, CONTEXTS_DIR, type Context } from './config.js';

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Claude Code keys a project by its path with every non-alphanumeric character replaced by "-". */
export const projectKey = (dir: string) => dir.replace(/[^a-zA-Z0-9]/g, '-');

/** The Claude Code memory folder for `cwd` or its nearest parent that has one. */
export function locateProject(cwd = process.cwd()): { key: string; memoryDir: string } | null {
  let dir = path.resolve(cwd);
  for (;;) {
    const key = projectKey(dir);
    const memoryDir = path.join(CLAUDE_DIR, 'projects', key, 'memory');
    if (fs.existsSync(memoryDir)) return { key, memoryDir };
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Cross-tool scope from frontmatter: `context: work` at top level or under `metadata:`. Absent → project-only. */
export function scopeOf(content: string): Context | null {
  const fm = content.match(/^---\n([\s\S]*?)\n---/);
  if (!fm) return null;
  const m = fm[1]!.match(/^\s*context:\s*["']?(work|home|family)["']?\s*$/m);
  return m ? (m[1] as Context) : null;
}

/** Adds or replaces the `context:` line in a memory file's frontmatter (creating frontmatter if missing). */
export function withScope(content: string, ctx: Context | null): string {
  const fm = content.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!fm) return ctx ? `---\ncontext: ${ctx}\n---\n\n${content}` : content;
  let body = fm[1]!.replace(/^\s*context:.*\n?/m, '').replace(/\n$/, '');
  if (ctx) body += `\ncontext: ${ctx}`;
  return `---\n${body}\n---\n` + content.slice(fm[0].length);
}

export type LocalFile = { name: string; file: string; content: string; sha: string; scope: Context | null };

export function localFiles(memoryDir: string): LocalFile[] {
  return fs.readdirSync(memoryDir)
    .filter((n) => n.endsWith('.md') && n !== 'MEMORY.md')
    .map((name) => {
      const file = path.join(memoryDir, name);
      const content = fs.readFileSync(file, 'utf8');
      return { name, file, content, sha: sha256(content), scope: scopeOf(content) };
    });
}

export const ctxProjectPath = (ctx: Context) => `__ctx_${ctx}__`;
export const isContext = (s: string): s is Context => (CONTEXTS as readonly string[]).includes(s);

/** Local mirror of a cloud context, so `who` works offline and the inject hook has a fallback. */
export function mirrorDir(ctx: Context) { return path.join(CONTEXTS_DIR, ctx); }
