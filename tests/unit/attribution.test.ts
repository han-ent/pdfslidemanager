import { afterEach, describe, expect, it } from 'vitest';
import { resetLocaleForTests, setLocale } from '../../src/i18n';
import { OFFICIAL_BLOG_URL, REPOSITORY_URL, createAttributionFooter } from '../../src/ui/attribution';

afterEach(() => {
  resetLocaleForTests();
  document.body.replaceChildren();
});

describe('attribution footer', () => {
  it('credits han-ent with the GitHub repository and omits the blog until a URL exists', () => {
    expect(OFFICIAL_BLOG_URL).toBe('');
    const footer = createAttributionFooter();
    expect(footer.textContent).toContain('원작');
    expect(linkHrefs(footer)).toEqual([REPOSITORY_URL]);
    expect(footer.querySelector('[data-testid="attribution-repository"]')?.textContent).toBe('han-ent');
    expect(footer.querySelector('[data-testid="attribution-blog"]')).toBeNull();
  });

  it('does not render a blog link for a blank or non-http placeholder', () => {
    expect(linkHrefs(createAttributionFooter('   '))).toEqual([REPOSITORY_URL]);
    expect(linkHrefs(createAttributionFooter('NAVER_BLOG_URL'))).toEqual([REPOSITORY_URL]);
    expect(linkHrefs(createAttributionFooter('javascript:alert(1)'))).toEqual([REPOSITORY_URL]);
  });

  it('renders the official blog only for an absolute http(s) URL', () => {
    const footer = createAttributionFooter('https://blog.naver.com/example');
    expect(linkHrefs(footer)).toEqual([REPOSITORY_URL, 'https://blog.naver.com/example']);
    expect(footer.textContent).toContain('공식 블로그');
  });

  it('uses the English credit line when the locale is English', () => {
    setLocale('en');
    const footer = createAttributionFooter();
    expect(footer.textContent).toContain('By');
    expect(footer.textContent).not.toContain('원작');
    expect(footer.querySelector('[data-testid="attribution-repository"]')?.getAttribute('aria-label')).toBe('han-ent on GitHub');
  });
});

function linkHrefs(footer: HTMLElement): string[] {
  return [...footer.querySelectorAll('a')].map((anchor) => anchor.getAttribute('href') ?? '');
}
