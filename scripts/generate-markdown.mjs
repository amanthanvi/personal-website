import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NodeHtmlMarkdown } from 'node-html-markdown';

// Reuse the converter's parser without adding another dependency.
export const { parse } = createRequire(import.meta.resolve('node-html-markdown'))('node-html-parser');
const distRoot = join(import.meta.dirname, '..', 'dist');
const markdownRoot = join(distRoot, 'agent-markdown');

export function pageMetadata(page, fallbackUrl) {
  const canonical = page.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? fallbackUrl;
  if (!canonical) throw new Error('Built page does not contain a canonical URL.');
  return {
    description: page.querySelector('meta[name="description"]')?.getAttribute('content'),
    title: page.querySelector('title')?.textContent,
    image: page.querySelector('meta[property="og:image"]')?.getAttribute('content'),
    url: new URL(canonical).href,
  };
}

function frontmatter(metadata) {
  const lines = Object.entries(metadata).flatMap(([name, value]) =>
    value ? [`${name}: ${JSON.stringify(value)}`] : [],
  );
  return `---\n${lines.join('\n')}\n---\n\n`;
}

function jsonLd(page) {
  return page.querySelectorAll('script[type="application/ld+json"]')
    // Parsed so the \u003c escapes that keep it safe in HTML do not reach the Markdown.
    .map((script) => `\n\n\`\`\`json\n${JSON.stringify(JSON.parse(script.textContent))}\n\`\`\``)
    .join('');
}

/** The `url=` of an Astro meta-refresh redirect stub, or undefined for a real page. */
export function redirectTarget(page) {
  return page.querySelector('meta[http-equiv="refresh"]')?.getAttribute('content')?.match(/url=(.+)$/)?.[1];
}

export function markdownBody(html, canonical) {
  const page = parse(html);
  const main = page.querySelector('main');
  if (!main) throw new Error('Built page does not contain a <main> element.');

  for (const hidden of main.querySelectorAll('.sr-only, [aria-hidden="true"]')) {
    hidden.remove();
  }
  // The converter drops a heading inside a link, so turn <a><h3> into <h3><a>.
  for (const heading of main.querySelectorAll('a > h3')) {
    const link = heading.parentNode;
    if (link.textContent.trim() !== heading.textContent.trim()) continue;
    link.innerHTML = heading.innerHTML;
    link.replaceWith(`<h3>${link.outerHTML}</h3>`);
  }
  // Flex/grid layouts can separate element siblings without any HTML whitespace.
  for (const element of main.querySelectorAll('h3, time, span, p, a, div')) {
    if (element.nextSibling?.nodeType === 1 && !element.closest('pre, code')) {
      element.insertAdjacentHTML('afterend', ' ');
    }
  }
  for (const element of main.querySelectorAll('[href], [src]')) {
    for (const attribute of ['href', 'src']) {
      const value = element.getAttribute(attribute);
      // Leave fragments, protocol-relative URLs and anything with a scheme (https:, mailto:, data:).
      if (value && !/^(#|\/\/|[a-z][a-z\d+.-]*:)/i.test(value)) {
        element.setAttribute(attribute, new URL(value, canonical).href);
      }
    }
  }

  return NodeHtmlMarkdown.translate(main.innerHTML, {
    bulletMarker: '-',
  });
}

async function generateMarkdown() {
  const pages = [];
  const htmlFiles = (await readdir(distRoot, { recursive: true })).filter((file) => file.endsWith('.html')).sort();
  const homepageDocument = parse(await readFile(join(distRoot, 'index.html'), 'utf8'));
  const homepage = pageMetadata(homepageDocument);
  if (new URL(homepage.url).pathname !== '/') throw new Error('Built site does not contain a canonical homepage.');
  for (const sourcePath of htmlFiles) {
    const html = await readFile(join(distRoot, sourcePath), 'utf8');
    const page = parse(html);
    const markdownPath = sourcePath.slice(0, -5) + '.md';
    const destination = join(markdownRoot, markdownPath);
    await mkdir(dirname(destination), { recursive: true });
    const target = redirectTarget(page);
    if (target !== undefined) {
      // The Worker advertises a Markdown alternate for every HTML page, redirect stubs
      // included, so give each stub a one-line Markdown twin instead of a dead link.
      const href = new URL(target, homepage.url).href;
      await writeFile(destination, `${frontmatter({ url: href })}This page moved to <${href}>.\n`, 'utf8');
      continue;
    }
    // Noindex pages such as 404 intentionally omit a canonical link.
    const fallbackUrl = new URL(sourcePath.replace(/index\.html$/, ''), homepage.url).href;
    const metadata = pageMetadata(page, fallbackUrl);
    const body = markdownBody(html, metadata.url);
    if (!body.trim()) {
      throw new Error(`Generated empty Markdown for ${sourcePath}.`);
    }
    await writeFile(destination, `${frontmatter(metadata)}${body}${jsonLd(page)}\n`, 'utf8');
    const noindex = page.querySelector('meta[name="robots"]')?.getAttribute('content')?.toLowerCase().split(/[\s,]+/).includes('noindex');
    pages.push({ ...metadata, noindex, markdownPath: `/agent-markdown/${markdownPath}` });
  }

  const siteName = homepageDocument.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ?? homepage.title;
  const links = pages.filter((page) => !page.noindex).map((page) =>
    `- [${page.title}](<${page.url}>): [Markdown](<${new URL(page.markdownPath, homepage.url).href}>)`,
  );
  await writeFile(join(distRoot, 'llms.txt'),
    `# ${siteName}\n\n> ${homepage.description ?? ''}\n\n## Pages\n\n${links.join('\n')}\n`, 'utf8');
  console.log(`Generated ${pages.length} Markdown page(s) in dist/agent-markdown and dist/llms.txt.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await generateMarkdown();
}
