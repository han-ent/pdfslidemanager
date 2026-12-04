import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.git', 'playwright-report', 'test-results', 'generated', '.omx']);
const PUBLIC_URL = 'https://han-ent.github.io/pdfslidemanager/';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (SKIP.has(entry)) return [];
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return walk(path);
    if (/\.(png|jpe?g|gif|webp|pdf|ico|woff2?|zip)$/i.test(path)) return [];
    return [path];
  });
}

describe('public site metadata', () => {
  it('points canonical, Open Graph, and Twitter URLs at the han-ent Pages site', () => {
    const html = readFileSync(join(REPO_ROOT, 'index.html'), 'utf8');
    expect(html).toContain(`rel="canonical" href="${PUBLIC_URL}"`);
    expect(html).toContain(`property="og:url" content="${PUBLIC_URL}"`);
    expect(html).toContain(`name="twitter:url" content="${PUBLIC_URL}"`);
    expect(html).toContain('property="og:title"');
    expect(html).toContain('name="twitter:card" content="summary"');
  });

  it('keeps the official blog URL empty', () => {
    const source = readFileSync(join(REPO_ROOT, 'src/ui/attribution.ts'), 'utf8');
    expect(source).toContain("OFFICIAL_BLOG_URL = ''");
  });

  it('does not mention the previous account name', () => {
    const forbidden = ['ys', 'laube'].join('-');
    const hits = walk(REPO_ROOT).flatMap((path) => {
      const text = readFileSync(path, 'utf8');
      return text.toLowerCase().includes(forbidden) ? [relative(REPO_ROOT, path)] : [];
    });
    expect(hits).toEqual([]);
  });
});
