import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (name: string): string => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    // Tests run against workspace sources, so no build is needed first.
    alias: {
      "@expirygraph/core": src("core"),
      "@expirygraph/sdk": src("sdk"),
      "@expirygraph/adapter-aws": src("adapter-aws"),
      "@expirygraph/adapter-jwt": src("adapter-jwt"),
      "@expirygraph/adapter-redis": src("adapter-redis"),
      "@expirygraph/mcp-server": src("mcp-server"),
      "@expirygraph/analyzer-typescript": src("analyzer-typescript"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "tests/**/*.test.ts"],
    environment: "node",
    // No real timers, network or clock: tests inject clocks explicitly.
    restoreMocks: true,
  },
});
