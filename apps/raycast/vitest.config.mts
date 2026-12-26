import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // The integration tests start the real `memrynote-cli` binary.
    testTimeout: 30_000,
  },
});
