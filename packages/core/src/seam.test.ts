import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CORE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = join(CORE_DIR, 'src');
const ENTRY = join(SRC_DIR, 'index.ts');
const PACKAGE_JSON = JSON.parse(readFileSync(join(CORE_DIR, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const IMPORT_RE = /\bfrom\s+(['"])(.+?)\1|\bimport\s*\(\s*(['"])(.+?)\3\s*\)/g;

function resolveLocalModule(baseDir: string, spec: string): string | null {
  const candidates = [join(baseDir, spec)];
  if (!/\.(ts|tsx|js|mjs|cjs|json)$/.test(spec)) {
    candidates.push(join(baseDir, spec) + '.ts');
    candidates.push(join(baseDir, spec) + '.tsx');
    candidates.push(join(baseDir, spec, 'index.ts'));
  }
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function walkImports(entry: string): { files: string[]; externals: string[] } {
  const files = new Set<string>();
  const externals = new Set<string>();
  const queue = [entry];
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i]!;
    if (files.has(file)) continue;
    files.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(IMPORT_RE)) {
      const spec = match[2] ?? match[4];
      if (!spec || spec.startsWith('node:')) continue;
      if (spec.startsWith('.')) {
        const resolved = resolveLocalModule(dirname(file), spec);
        if (resolved) queue.push(resolved);
      } else {
        externals.add(spec);
      }
    }
  }
  return { files: [...files], externals: [...externals] };
}

describe('core seam (ADR-0006)', () => {
  it('keeps the entire import graph inside the core package', () => {
    const { files } = walkImports(ENTRY);
    for (const file of files) {
      const rel = relative(CORE_DIR, file);
      expect(rel.startsWith('..') || resolve(rel).startsWith('..')).toBe(false);
    }
  });

  it('resolves with no DOM or server imports', () => {
    const { externals } = walkImports(ENTRY);
    expect(externals).toEqual([]);
  });

  it('declares no runtime dependencies in its manifest', () => {
    expect(PACKAGE_JSON.dependencies).toBeUndefined();
    expect(PACKAGE_JSON.peerDependencies).toBeUndefined();
  });
});