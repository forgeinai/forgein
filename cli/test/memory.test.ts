import { describe, expect, test } from 'bun:test';
import { scopeOf, withScope, projectKey } from '../src/memory.js';

const mem = (fm: string) => `---\n${fm}\n---\n\nbody text\n`;

describe('scope', () => {
  test('no context line means project-only', () => {
    expect(scopeOf(mem('name: a\nmetadata:\n  type: feedback'))).toBeNull();
    expect(scopeOf('no frontmatter at all')).toBeNull();
  });
  test('context at top level or under metadata', () => {
    expect(scopeOf(mem('name: a\ncontext: work'))).toBe('work');
    expect(scopeOf(mem('name: a\nmetadata:\n  type: user\n  context: home'))).toBe('home');
    expect(scopeOf(mem('context: "family"'))).toBe('family');
  });
  test('unknown contexts are ignored', () => {
    expect(scopeOf(mem('context: office'))).toBeNull();
  });
  test('"context" in the body never counts', () => {
    expect(scopeOf(`---\nname: a\n---\ncontext: work\n`)).toBeNull();
  });
  test('withScope adds, replaces and removes', () => {
    const a = withScope(mem('name: a'), 'work');
    expect(scopeOf(a)).toBe('work');
    expect(a).toContain('body text');
    expect(scopeOf(withScope(a, 'home'))).toBe('home');
    expect(scopeOf(withScope(a, null))).toBeNull();
    expect(scopeOf(withScope('plain body', 'work'))).toBe('work');
  });
});

test('projectKey matches Claude Code (every non-alphanumeric → "-")', () => {
  expect(projectKey('/Users/sid/code/my app_v2')).toBe('-Users-sid-code-my-app-v2');
});
