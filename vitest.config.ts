import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Several tests run git, node children and whole shifts; under a loaded machine the 5 s default is too tight.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    include: ["test/**/*.test.ts"],
    exclude: ["test/.tmp/**", "test/fixtures/**", "node_modules/**"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
    },
  },
});
