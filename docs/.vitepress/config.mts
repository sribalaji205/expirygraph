import { defineConfig } from "vitepress";

const REPO = "https://github.com/sribalaji205/expirygraph";
const SITE = "https://sribalaji205.github.io/expirygraph";

/** Meta descriptions per page (Markdown files stay free of front matter so they read cleanly on GitHub). */
const DESCRIPTIONS: Record<string, string> = {
  "index.md":
    "Documentation for ExpiryGraph: find operations that may need a signed URL, credential, token or cache entry after it has expired.",
  "getting-started.md":
    "Build ExpiryGraph from source, create an example configuration, run the check, read the first finding and fix it in five minutes.",
  "troubleshooting.md":
    "What ExpiryGraph's exit codes 2 and 3 mean, how to fix invalid configurations, unknown results, cycles and analyzer gaps.",
  "cli.md":
    "Reference for the expirygraph command-line tool: commands, flags, exit codes, configuration and JSON report schema.",
  "sdk.md":
    "Runtime SDK guide: register resource lifetimes, validate operations and workflows, cache verdicts and refresh through callbacks.",
  "adapters.md":
    "Adapters that read lifetimes from S3 presigned URLs, AWS temporary credentials, JWTs and Redis TTLs without storing secrets.",
  "mcp.md":
    "Local stdio MCP server that lets AI agents check resource lifetimes: tools, Claude configuration, limits, errors and security.",
  "analyzer.md":
    "TypeScript source analyzer: supported patterns, explicit versus inferred facts and UNKNOWN coverage limitations.",
  "rules.md": "Reference for ExpiryGraph validation rules EG001 to EG010: what each finding means.",
  "architecture.md":
    "ExpiryGraph architecture: domain model, expiration and consumption semantics, verdicts, complexity and threat model.",
  "security.md": "ExpiryGraph security policy: supported versions, reporting vulnerabilities and trust boundaries.",
  "benchmarks.md":
    "Measured ExpiryGraph benchmark results for 100, 1,000 and 10,000 resources, with environment and method.",
  "acceptance-tests.md": "ExpiryGraph acceptance scenarios and the automated tests that cover them.",
  "roadmap.md": "ExpiryGraph roadmap from the temporal validation engine to the stable open-source release.",
  "releasing.md": "How a maintainer releases the ExpiryGraph packages to npm.",
  "implementation-plan.md": "ExpiryGraph implementation plan and status, with measured results for every phase.",
};

/**
 * Links in the Markdown are written to work on GitHub. On the docs site, links
 * to repository Markdown that has a page here go to that page; links to other
 * repository files go to GitHub.
 */
function rewriteRepoLink(href: string): string {
  if (/^([a-z]+:|#|\/)/i.test(href)) return href;
  const [pathPart = "", hash = ""] = href.split("#");
  const anchor = hash ? `#${hash}` : "";
  const path = pathPart
    .replace(/^(\.\/)+/, "")
    .replace(/^(\.\.\/)+/, "")
    .replace(/^docs\//, "");
  const pages: Record<string, string> = {
    "ARCHITECTURE.md": "architecture.md",
    "SECURITY.md": "security.md",
    "benchmarks/RESULTS.md": "benchmarks.md",
  };
  if (pages[path]) return `./${pages[path]}${anchor}`;
  // results.json is linked from benchmarks/RESULTS.md, which is included here.
  if (path === "results.json") return `${REPO}/blob/main/benchmarks/results.json`;
  if (/^[a-z0-9-]+\.md$/.test(path) && path in DESCRIPTIONS) return `./${path}${anchor}`;
  if (path === "") return href;
  const kind = /\.[a-z0-9]+$/i.test(path) ? "blob" : "tree";
  return `${REPO}/${kind}/main/${path.replace(/\/$/, "")}${anchor}`;
}

/** GitHub-style heading anchors, so links like ARCHITECTURE.md#2-domain-model keep working. */
function githubSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/<[^>]*>/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

export default defineConfig({
  title: "ExpiryGraph",
  description: DESCRIPTIONS["index.md"],
  base: "/expirygraph/docs/",
  lang: "en",
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: ["**/README.md"],
  sitemap: { hostname: `${SITE}/docs/` },
  head: [
    ["link", { rel: "icon", type: "image/svg+xml", href: "/expirygraph/favicon.svg" }],
    ["link", { rel: "apple-touch-icon", href: "/expirygraph/apple-touch-icon.png" }],
    ["meta", { name: "theme-color", content: "#c2410c" }],
    ["meta", { property: "og:site_name", content: "ExpiryGraph" }],
    ["meta", { property: "og:image", content: `${SITE}/og-image.png` }],
    ["meta", { name: "twitter:card", content: "summary_large_image" }],
  ],
  transformPageData(pageData) {
    const description = DESCRIPTIONS[pageData.relativePath];
    if (description) pageData.description = description;
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
    pageData.frontmatter.head ??= [];
    pageData.frontmatter.head.push(["link", { rel: "canonical", href: `${SITE}/docs/${path}` }]);
    pageData.frontmatter.head.push(["meta", { property: "og:title", content: `${pageData.title} | ExpiryGraph` }]);
    if (description) pageData.frontmatter.head.push(["meta", { property: "og:description", content: description }]);
  },
  markdown: {
    anchor: { slugify: githubSlug },
    // High-contrast light theme: the default github-light keywords fall below
    // WCAG AA on the light code background.
    theme: { light: "github-light-high-contrast", dark: "github-dark" },
    config(md) {
      md.core.ruler.push("expirygraph-repo-links", (state) => {
        for (const block of state.tokens) {
          for (const token of block.children ?? []) {
            if (token.type !== "link_open") continue;
            const href = token.attrGet("href");
            if (href) token.attrSet("href", rewriteRepoLink(href));
          }
        }
      });
    },
  },
  themeConfig: {
    logo: { src: "/logo.svg", alt: "" },
    nav: [
      { text: "Guide", link: "/getting-started" },
      { text: "Reference", link: "/cli" },
      { text: "Website", link: `${SITE}/` },
    ],
    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "Getting started", link: "/getting-started" },
          { text: "Troubleshooting", link: "/troubleshooting" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "CLI", link: "/cli" },
          { text: "Runtime SDK", link: "/sdk" },
          { text: "Adapters", link: "/adapters" },
          { text: "MCP server", link: "/mcp" },
          { text: "Source analyzer", link: "/analyzer" },
          { text: "Validation rules", link: "/rules" },
        ],
      },
      {
        text: "Design",
        items: [
          { text: "Architecture", link: "/architecture" },
          { text: "Security", link: "/security" },
          { text: "Benchmarks", link: "/benchmarks" },
          { text: "Acceptance tests", link: "/acceptance-tests" },
        ],
      },
      {
        text: "Project",
        items: [
          { text: "Roadmap", link: "/roadmap" },
          { text: "Releasing", link: "/releasing" },
          { text: "Status and results", link: "/implementation-plan" },
        ],
      },
    ],
    socialLinks: [{ icon: "github", link: REPO }],
    search: { provider: "local" },
    editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: "Edit this page on GitHub" },
    footer: { message: "Released under the Apache-2.0 license.", copyright: "ExpiryGraph contributors" },
    outline: { level: [2, 3] },
  },
});
