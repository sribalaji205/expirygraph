import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "tests/**/*.test.ts"],
    environment: "node",
    // No real timers, network or clock: tests inject clocks explicitly.
    restoreMocks: true,
  },
});
