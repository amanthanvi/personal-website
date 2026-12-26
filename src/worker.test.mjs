import assert from "node:assert/strict";
import test from "node:test";

import worker, { markdownAssetPath, prefersMarkdown } from "./worker.ts";

async function withFetch(stub, action) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stub;

  try {
    return await action();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function varyValues(response) {
  return response.headers
    .get("vary")
    ?.split(",")
    .map((value) => value.trim().toLowerCase());
}

const VALIDATORS = { "if-none-match": "*", "if-modified-since": "Mon, 26 Oct 2026 00:00:00 GMT" };

/** A missing page must stay 404, so 404.md is never fetched conditionally. */
function assertNoValidators(request) {
  for (const name of Object.keys(VALIDATORS)) assert.equal(request.headers.get(name), null);
}

test("unknown Markdown pages use the generated 404 representation", async () => {
  const paths = [];
  const response = await withFetch(
    async (request) => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path === "/agent-markdown/404.md") {
        assertNoValidators(request);
        return new Response("# Page not found");
      }
      return new Response("missing", {
        status: 404,
        headers: { "content-type": path === "/missing" ? "text/html" : "text/plain" },
      });
    },
    () => worker.fetch(new Request("https://amanthanvi.com/missing", {
      headers: { accept: "text/markdown", ...VALIDATORS },
    })),
  );

  assert.equal(response.status, 404);
  assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.deepEqual(varyValues(response), ["accept"]);
  assert.equal(await response.text(), "# Page not found");
  assert.deepEqual(paths, ["/agent-markdown/missing/index.md", "/missing", "/agent-markdown/404.md"]);
});

test("non-negotiated methods pass through unchanged", async () => {
  const response = await withFetch(
    async () =>
      new Response("<!doctype html>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    () =>
      worker.fetch(
        new Request("https://amanthanvi.com/", {
          method: "POST",
          headers: { accept: "text/markdown" },
        }),
      ),
  );

  assert.equal(response.headers.get("vary"), null);
});

for (const [accept, expected] of [
  ["text/markdown", true],
  ["*/*", false],
  ["text/html;q=0", false],
  ["text/markdown;q=0.9, text/html", false],
  ["text/markdown, text/html", true],
  ["text/html, text/markdown", false],
  ["text/markdown;q=0", false],
  ["text/*", true],
  ["*/*, text/html", false],
  ["text/html;q=0.9, */*", false],
  ["text/html;q=0, */*", true],
  [null, false],
]) {
  test(`prefersMarkdown(${JSON.stringify(accept)}) is ${expected}`, () => {
    assert.equal(prefersMarkdown(accept), expected);
  });
}

for (const [path, asset] of [
  ["/", "/agent-markdown/index.md"],
  ["/x/", "/agent-markdown/x/index.md"],
  ["/x", "/agent-markdown/x/index.md"],
  ["/x.html", "/agent-markdown/x.md"],
]) {
  test(`Markdown path for ${path}`, () => {
    assert.equal(markdownAssetPath(path), asset);
  });
}

for (const method of ["GET", "HEAD"]) {
  test(`Markdown ${method} serves the representation and discovery headers`, async () => {
    const response = await withFetch(
      async (request) => {
        assert.equal(new URL(request.url).pathname, "/agent-markdown/x/index.md");
        assert.equal(request.method, method);
        return new Response("# Example", {
          headers: { etag: 'W/"markdown"', vary: "Accept-Encoding" },
        });
      },
      () => worker.fetch(new Request("https://amanthanvi.com/x?source=agent", {
        method, headers: { accept: "text/markdown" },
      })),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(response.headers.get("link"), '<https://amanthanvi.com/x/>; rel="canonical"');
    assert.equal(response.headers.get("x-robots-tag"), "noindex");
    assert.equal(response.headers.get("etag"), 'W/"markdown"');
    assert.deepEqual(varyValues(response), ["accept-encoding", "accept"]);
    assert.equal(await response.text(), method === "HEAD" ? "" : "# Example");
  });
}

test("Markdown revalidation preserves a bodyless 304 and validators", async () => {
  let calls = 0;
  const validators = {
    etag: 'W/"markdown"',
    "last-modified": "Mon, 26 Oct 2026 12:00:00 GMT",
    "cache-control": "public, max-age=0, must-revalidate",
  };
  const response = await withFetch(
    async (request) => {
      calls++;
      assert.equal(new URL(request.url).pathname, "/agent-markdown/index.md");
      assert.equal(request.headers.get("if-none-match"), validators.etag);
      return new Response(null, { status: 304, headers: validators });
    },
    () => worker.fetch(new Request("https://amanthanvi.com/", {
      headers: { accept: "text/markdown", "if-none-match": validators.etag },
    })),
  );
  assert.equal(calls, 1);
  assert.equal(response.status, 304);
  assert.equal(response.body, null);
  for (const [name, value] of Object.entries(validators)) {
    assert.equal(response.headers.get(name), value);
  }
  assert.deepEqual(varyValues(response), ["accept"]);
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
  assert.equal(response.headers.get("link"), '<https://amanthanvi.com/>; rel="canonical"');
});

test("Markdown fallback preserves an origin redirect", async () => {
  let calls = 0;
  const response = await withFetch(
    async () => ++calls === 1
      ? new Response("missing", { status: 404 })
      : new Response(null, { status: 301, headers: { location: "/" } }),
    () => worker.fetch(new Request("https://amanthanvi.com/old-page", {
      headers: { accept: "text/markdown" },
    })),
  );
  assert.equal(response.status, 301);
  assert.equal(response.headers.get("location"), "/");
  assert.equal(calls, 2);
  assert.equal(response.headers.get("x-robots-tag"), null);
});

test("a non-HTML asset passes through with Markdown Accept", async () => {
  let calls = 0;
  const response = await withFetch(
    async () => {
      calls++;
      return new Response("image", { headers: { "content-type": "image/png", vary: "Accept-Encoding" } });
    },
    () => worker.fetch(new Request("https://amanthanvi.com/avatar.png", {
      headers: { accept: "text/markdown" },
    })),
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "image");
  assert.deepEqual(varyValues(response), ["accept-encoding"]);
  assert.equal(calls, 1);
});

for (const [status, cacheControl] of [
  [200, "public, max-age=31536000, immutable"],
  [304, "public, max-age=31536000, immutable"],
  [404, "max-age=14400"],
]) {
  test(`Astro asset ${status} is cached as "${cacheControl}"`, async () => {
    const response = await withFetch(
      async () => new Response(null, { status, headers: { "content-type": "text/css", "cache-control": "max-age=14400" } }),
      () => worker.fetch(new Request("https://amanthanvi.com/_astro/index.hash.css")),
    );
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), cacheControl);
    assert.equal(response.headers.get("vary"), null);
    assert.equal(response.headers.get("link"), null);
  });
}

for (const [path, method, accept, status, type] of [
  ["/", "GET", "text/markdown", 200, "text/plain"],
  ["/", "GET", "text/markdown", 304, "text/plain"],
  ["/", "GET", "text/html", 200, "text/html"],
  ["/", "POST", "text/markdown", 200, "text/html"],
  ["/missing.png", "GET", "image/png", 404, "text/plain"],
  ["/old", "GET", "text/html", 301, "text/plain"],
]) {
  test(`security headers cover ${method} ${path} ${status} ${accept}`, async () => {
    const response = await withFetch(
      async () => new Response(null, { status, headers: { "content-type": type } }),
      () => worker.fetch(new Request(`https://amanthanvi.com${path}`, { method, headers: { accept } })),
    );
    for (const [name, value] of Object.entries({
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "x-frame-options": "DENY",
      "permissions-policy": "camera=(), microphone=(), geolocation=()",
      "strict-transport-security": "max-age=31536000",
    })) assert.equal(response.headers.get(name), value);
    assert.equal(response.headers.get("content-security-policy"), null);
  });
}

test("successful HTML pages advertise Markdown without an extra upstream request", async () => {
  let calls = 0;
  const response = await withFetch(
    async () => {
      calls++;
      return new Response("<main>Hello</main>", {
        headers: { "content-type": "text/html; charset=utf-8", vary: "Accept-Encoding" },
      });
    },
    () => worker.fetch(new Request("https://amanthanvi.com/", { headers: { accept: "text/html" } })),
  );
  assert.equal(calls, 1);
  assert.equal(response.headers.get("link"), '<https://amanthanvi.com/>; rel="alternate"; type="text/markdown"');
  assert.deepEqual(varyValues(response), ["accept-encoding", "accept"]);
});

test("HTTP redirects do not advertise Markdown", async () => {
  const redirect = await withFetch(
    async () => new Response(null, { status: 301, headers: { location: "https://amanthanvi.com/blog/", "content-type": "text/html" } }),
    () => worker.fetch(new Request("https://amanthanvi.com/blog", { headers: { accept: "text/html" } })),
  );
  assert.equal(redirect.headers.get("link"), null);
});

test("direct Markdown assets are noindex and do not negotiate recursively", async () => {
  let calls = 0;
  const response = await withFetch(
    async (request) => {
      calls++;
      assert.equal(new URL(request.url).pathname, "/agent-markdown/index.md");
      return new Response("# Homepage", { headers: { "content-type": "text/markdown" } });
    },
    () => worker.fetch(new Request("https://amanthanvi.com/agent-markdown/index.md", {
      headers: { accept: "text/markdown" },
    })),
  );
  assert.equal(calls, 1);
  assert.equal(response.headers.get("x-robots-tag"), "noindex");
  assert.equal(response.headers.get("link"), '<https://amanthanvi.com/>; rel="canonical"');
});

for (const [method, path] of [["GET", "/404"], ["HEAD", "/404/"], ["GET", "/404.html"]]) {
  test(`explicit 404 Markdown ${method} ${path} keeps the error status`, async () => {
    const response = await withFetch(
      async (request) => {
        assert.equal(new URL(request.url).pathname, "/agent-markdown/404.md");
        assertNoValidators(request);
        return new Response("# Not found");
      },
      () => worker.fetch(new Request(`https://amanthanvi.com${path}`, {
        method, headers: { accept: "text/markdown", ...VALIDATORS },
      })),
    );
    assert.equal(response.status, 404);
    assert.equal(await response.text(), method === "HEAD" ? "" : "# Not found");
    assert.equal(response.headers.get("link"), null);
  });
}

test("HTML revalidation without a content type keeps Accept variance and discovery", async () => {
  const response = await withFetch(
    async () => new Response(null, { status: 304, headers: { vary: "Accept-Encoding" } }),
    () => worker.fetch(new Request("https://amanthanvi.com/", {
      headers: { accept: "text/html", "if-none-match": '"page"' },
    })),
  );
  assert.equal(response.status, 304);
  assert.deepEqual(varyValues(response), ["accept-encoding", "accept"]);
  assert.match(response.headers.get("link"), /rel="alternate"/);
});

test("Range never reaches the Markdown file", async () => {
  const response = await withFetch(
    async (request) => {
      assert.equal(request.headers.get("range"), null);
      assert.equal(request.headers.get("if-range"), null);
      return new Response("# Example");
    },
    () => worker.fetch(new Request("https://amanthanvi.com/", {
      headers: { accept: "text/markdown", range: "bytes=0-3", "if-range": '"old"' },
    })),
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "# Example");
});

for (const [path, status] of [["/agent-markdown/nope.md", 404], ["/agent-markdown/404.md", 200]]) {
  test(`${path} gets no canonical link`, async () => {
    const response = await withFetch(
      async () => new Response("missing", { status }),
      () => worker.fetch(new Request(`https://amanthanvi.com${path}`)),
    );
    assert.equal(response.headers.get("link"), null);
    assert.equal(response.headers.get("x-robots-tag"), "noindex");
  });
}

test("the HTML 404 page advertises its generated Markdown representation", async () => {
  const response = await withFetch(
    async () => new Response("<main>Not found</main>", { status: 404, headers: { "content-type": "text/html" } }),
    () => worker.fetch(new Request("https://amanthanvi.com/404.html", { headers: { accept: "text/html" } })),
  );
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("link"), '<https://amanthanvi.com/404.html>; rel="alternate"; type="text/markdown"');
});
