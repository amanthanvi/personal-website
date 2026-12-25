interface MediaRange {
  type: string;
  subtype: string;
  quality: number;
  index: number;
}

function parseAccept(header: string): MediaRange[] {
  return header.split(",").flatMap((entry, index) => {
    const [mediaType, ...parameters] = entry.toLowerCase().split(";");
    const [type, subtype] = mediaType.trim().split("/");

    if (!type || !subtype) {
      return [];
    }

    const qualityParameter = parameters.find((parameter) =>
      parameter.trim().startsWith("q="),
    );
    const parsedQuality = qualityParameter
      ? Number.parseFloat(qualityParameter.trim().slice(2))
      : 1;
    const quality = Number.isFinite(parsedQuality)
      ? Math.min(1, Math.max(0, parsedQuality))
      : 0;

    return [{ type, subtype, quality, index }];
  });
}

function bestMatch(ranges: MediaRange[], subtype: string): (MediaRange & { specificity: number }) | undefined {
  const matches = ranges.flatMap((range) => {
    if (range.type !== "*" && range.type !== "text") {
      return [];
    }

    if (range.subtype !== "*" && range.subtype !== subtype) {
      return [];
    }

    const specificity =
      range.type === "*" ? 0 : range.subtype === "*" ? 1 : 2;
    return [{ ...range, specificity }];
  });

  return matches.sort((left, right) => right.specificity - left.specificity)[0];
}

export function prefersMarkdown(header: string | null): boolean {
  if (!header) {
    return false;
  }

  const ranges = parseAccept(header);
  const markdown = bestMatch(ranges, "markdown");
  const html = bestMatch(ranges, "html");

  if (!markdown || markdown.quality === 0) {
    return false;
  }

  if (!html || html.quality === 0) {
    return true;
  }

  // A bare */* does not ask for Markdown, so it never beats HTML.
  if (markdown.specificity === 0) {
    return false;
  }

  if (markdown.quality !== html.quality) {
    return markdown.quality > html.quality;
  }

  // Same quality: the first listed wins. A lone text/* matches both and gets Markdown.
  return markdown.index <= html.index;
}

function isHtml(response: Response): boolean {
  return response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() === "text/html";
}

function isPagePath(pathname: string): boolean {
  return !pathname.split("/").pop()?.includes(".") || pathname.endsWith(".html");
}

function canonicalUrl(request: Request, assetPath: string): string {
  const url = new URL(request.url);
  url.pathname = assetPath.slice("/agent-markdown".length)
    .replace(/\/index\.md$/, "/")
    .replace(/\.md$/, ".html");
  url.search = "";
  return url.href;
}

const NOT_FOUND_ASSET = "/agent-markdown/404.md";

function markdownResponse(request: Request, asset: Response, assetPath: string): Response {
  const headers = new Headers(asset.headers);
  headers.set("content-type", "text/markdown; charset=utf-8");
  if (assetPath !== NOT_FOUND_ASSET) {
    headers.set("link", `<${canonicalUrl(request, assetPath)}>; rel="canonical"`);
  }
  headers.set("x-robots-tag", "noindex");
  headers.append("vary", "Accept");
  return new Response(request.method === "HEAD" ? null : asset.body, {
    status: assetPath === NOT_FOUND_ASSET ? 404 : asset.status,
    headers,
  });
}

const CONDITIONAL_HEADERS = ["if-none-match", "if-modified-since", "if-match", "if-unmodified-since"];

async function fetchMarkdown(request: Request, assetPath: string): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = assetPath;
  const headers = new Headers(request.headers);
  // Always fetch the whole file: a partial 404.md, or a 416 that falls back to HTML, would be wrong.
  headers.delete("range");
  headers.delete("if-range");
  // 404.md existing does not make the requested URL exist, so a missing page must never revalidate to 304.
  if (assetPath === NOT_FOUND_ASSET) {
    for (const name of CONDITIONAL_HEADERS) headers.delete(name);
  }
  return fetch(new Request(url, { headers, method: request.method }));
}

export function markdownAssetPath(pathname: string): string {
  if (pathname === "/404" || pathname === "/404/" || pathname === "/404.html") {
    return NOT_FOUND_ASSET;
  }
  if (pathname.endsWith(".html")) {
    return `/agent-markdown${pathname.slice(0, -5)}.md`;
  }
  return `/agent-markdown${pathname.replace(/\/$/, "")}/index.md`;
}

async function negotiate(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const negotiable = (request.method === "GET" || request.method === "HEAD") &&
    !url.pathname.startsWith("/agent-markdown/") && isPagePath(url.pathname);
  const wantsMarkdown = negotiable && prefersMarkdown(request.headers.get("accept"));
  const assetPath = markdownAssetPath(url.pathname);

  if (wantsMarkdown) {
    const asset = await fetchMarkdown(request, assetPath);
    if (asset.ok || asset.status === 304) {
      return markdownResponse(request, asset, assetPath);
    }
  }

  const response = await fetch(request);
  if (wantsMarkdown && response.status === 404 && isHtml(response)) {
    const asset = await fetchMarkdown(request, NOT_FOUND_ASSET);
    if (asset.ok) {
      return markdownResponse(request, asset, NOT_FOUND_ASSET);
    }
  }

  // Fetched responses have read-only headers, so work on a copy.
  const page = new Response(request.method === "HEAD" ? null : response.body, response);
  // GitHub Pages sends no content-type on a 304, so recognise a revalidated page by its path.
  const isPage = isHtml(response) || (negotiable && response.status === 304);
  if ((request.method === "GET" || request.method === "HEAD") && isPage) {
    page.headers.append("vary", "Accept");
    // Every built page has a Markdown twin and every 404 has 404.md, so advertise the
    // negotiated URL without probing upstream: a probe would cost every visitor a round trip.
    if (negotiable && !wantsMarkdown && (response.ok || response.status === 404 || response.status === 304)) {
      page.headers.append("link", `<${url.href}>; rel="alternate"; type="text/markdown"`);
    }
  }
  return page;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const response = await negotiate(request);
    const { headers } = response;
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    headers.set("x-frame-options", "DENY");
    headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
    headers.set("strict-transport-security", "max-age=31536000");
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/_astro/") && (response.ok || response.status === 304)) {
      headers.set("cache-control", "public, max-age=31536000, immutable");
    }
    if (pathname.startsWith("/agent-markdown/")) {
      headers.set("x-robots-tag", "noindex");
      if (pathname.endsWith(".md") && pathname !== NOT_FOUND_ASSET && (response.ok || response.status === 304)) {
        headers.set("link", `<${canonicalUrl(request, pathname)}>; rel="canonical"`);
      }
    }
    return response;
  },
};
