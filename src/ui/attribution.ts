import { ko } from '../i18n';
import { element } from './dom';

/** Canonical GitHub repository. The footer always links here. */
export const REPOSITORY_URL = 'https://github.com/han-ent/pdfslidemanager';

/**
 * Official blog URL (Naver Blog).
 *
 * Paste the full address when it exists, then the footer will show it:
 * export const OFFICIAL_BLOG_URL = 'https://blog.naver.com/BLOG_ID';
 *
 * Leave the empty string until then. Only an absolute http(s) URL is rendered,
 * so this placeholder never becomes a broken link.
 */
export const OFFICIAL_BLOG_URL = '';

export function createAttributionFooter(blogUrl: string = OFFICIAL_BLOG_URL): HTMLElement {
  const children: Array<Node | string> = [
    `${ko.attributionPrefix} `,
    element('a', {
      className: 'site-footer-link',
      text: 'han-ent',
      attrs: {
        href: REPOSITORY_URL,
        target: '_blank',
        rel: 'noopener noreferrer',
        'aria-label': ko.attributionRepository,
        'data-testid': 'attribution-repository',
      },
    }),
  ];

  const blogHref = absoluteHttpUrl(blogUrl);
  if (blogHref) {
    children.push(
      ' · ',
      element('a', {
        className: 'site-footer-link',
        text: ko.attributionBlog,
        attrs: {
          href: blogHref,
          target: '_blank',
          rel: 'noopener noreferrer',
          'data-testid': 'attribution-blog',
        },
      }),
    );
  }

  return element(
    'footer',
    {
      className: 'site-footer',
      attrs: { 'aria-label': ko.attributionLabel, 'data-testid': 'site-footer' },
    },
    [element('p', {}, children)],
  );
}

function absoluteHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.href;
  } catch {
    return null;
  }
}
