import assert from "node:assert/strict";
import test from "node:test";

import { markdownBody, pageMetadata, parse, redirectTarget } from "../scripts/generate-markdown.mjs";

test("Markdown conversion separates layout siblings and strips generic hidden UI", () => {
  const markdown = markdownBody(`<main>
    <div><a href="mailto:hello@example.com">Email</a><a href="/github">GitHub<span class="hint sr-only">new tab</span></a></div>
    <h3><a href="/project">SynAc<span aria-hidden="true"><b>hidden icon</b></span></a></h3>
    <a href="/linked"><h3>Linked <em>title</em></h3></a>
    <p><a href="../next/">Next</a> <a href="#part">Part</a> <a href="mailto:a@b.c">Mail</a></p>
    <div><span>IEEE CAI 2025</span><span>Jun 2024 — May 2025</span></div>
    <a href="/post"><h3>Hello World</h3><time>Jan 1, 2025</time><p>Welcome to the blog.</p></a>
    <div class="sr-only"><p>hidden block</p></div>
    <custom-element aria-hidden="true">hidden custom element</custom-element>
  </main>`, "https://example.com/blog/post/");
  assert.match(markdown, /^### \[Linked _title_\]\(https:\/\/example.com\/linked\)$/m);
  assert.match(markdown, /\[Next\]\(https:\/\/example.com\/blog\/next\/\) \[Part\]\(#part\) \[Mail\]\(mailto:a@b.c\)/);
  assert.match(markdown, /\[Email\]\(mailto:hello@example.com\)\s+\[GitHub\]/);
  assert.match(markdown, /IEEE CAI 2025\s+Jun 2024 — May 2025/);
  assert.match(markdown, /Hello World\s+Jan 1, 2025\s+Welcome to the blog/);
  assert.match(markdown, /https:\/\/example.com\/project/);
  assert.doesNotMatch(markdown, /hidden|new tab/);
});

test("Markdown conversion preserves code whitespace and rejects missing main", () => {
  const markdown = markdownBody('<main><pre><code>a<span>b</span><span>c</span></code></pre><p><code>d<span>e</span><span>f</span></code></p></main>', "https://example.com/");
  assert.match(markdown, /abc/);
  assert.match(markdown, /def/);
  assert.throws(() => markdownBody('<html></html>', "https://example.com/"), /<main>/);
});

test("generator reads the target of a refresh stub", () => {
  const redirect = parse('<html><head><meta http-equiv="refresh" content="0;url=/new/"></head></html>');
  assert.equal(redirectTarget(redirect), "/new/");
  assert.equal(redirectTarget(parse('<html><head></head></html>')), undefined);
});

test("generator metadata uses the page canonical and decodes existing copy", () => {
  const metadata = pageMetadata(parse(`<head>
    <title>Research &amp; writing</title>
    <link href="https://example.org/post/" rel="canonical">
    <meta name="description" content="Projects &amp; research">
  </head>`));
  assert.equal(metadata.url, "https://example.org/post/");
  assert.equal(metadata.title, "Research & writing");
  assert.equal(metadata.description, "Projects & research");
});

test("noindex generator metadata can use the homepage-derived fallback URL", () => {
  const page = parse('<head><title>Not found</title><meta name="robots" content="noindex"></head>');
  assert.equal(pageMetadata(page, "https://example.org/404.html").url, "https://example.org/404.html");
  assert.throws(() => pageMetadata(page), /canonical URL/);
});

// astro.config.mjs derives redirects for unpublished posts from frontmatter only.
const { isDraft } = await import("../astro.config.mjs");
for (const [name, source, expected] of [
  ["published post quoting draft: true in its body", "---\ntitle: a\ndraft: false\n---\n\n```yaml\ndraft: true\n```\n", false],
  ["draft with an inline comment", "---\ntitle: a\ndraft: true # not ready\n---\nbody\n", true],
  ["plain draft", "---\ndraft: true\n---\n", true],
  ["draft with YAML's capitalised True", "---\ndraft: True\n---\n", true],
  ["draft: true only outside frontmatter", "---\ntitle: a\n---\ndraft: true\n", false],
]) {
  test(`isDraft: ${name}`, () => {
    assert.equal(isDraft(source), expected);
  });
}
