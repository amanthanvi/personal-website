import { defineConfig } from 'astro/config';
import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const blogDir = new URL('./src/content/blog/', import.meta.url);

/** Reads `draft` from the frontmatter block only, never from the post body. */
export function isDraft(source) {
  const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
  return /^draft:\s*(true|True|TRUE)\s*(#.*)?$/m.test(frontmatter);
}

/** Expects slug-style file names (lowercase, hyphens). Read once, so restart `npm run dev` after publishing. */
function draftPostRedirects() {
  // Git drops empty folders, so this one is missing once the last post is deleted.
  if (!existsSync(blogDir)) return {};
  return Object.fromEntries(
    readdirSync(blogDir, { recursive: true })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => /\.mdx?$/.test(file))
      .filter((file) => isDraft(readFileSync(new URL(file, blogDir), 'utf8')))
      .map((file) => [`/blog/${file.replace(/(\/index)?\.mdx?$/, '')}`, '/']),
  );
}

export default defineConfig({
  site: 'https://amanthanvi.com',
  // Avoid a render-blocking request on the single-page site. Revisit shared CSS caching as the blog grows.
  build: { inlineStylesheets: 'always' },
  // There is no blog index, and a draft post's URL may already have been shared:
  // send both home instead of a 404. Redirects are derived from `draft: true`, so
  // publishing a post removes its redirect (a leftover one would shadow the post).
  redirects: {
    '/blog': '/',
    ...draftPostRedirects(),
  },
  integrations: [mdx(), sitemap()],
  // Shiki paints its own dark background in both themes. Plain code follows DESIGN.md
  // (one chromatic value) and keeps the language name for the Markdown copies.
  markdown: { syntaxHighlight: false },
  vite: {
    plugins: [tailwindcss()],
  },
});
