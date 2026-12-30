import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["test/**/*.test.ts"], globalSetup: "karobar-core/testing/postgres", testTimeout: 20_000, hookTimeout: 60_000 } });
