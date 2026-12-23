import { defineConfig } from "vitest/config";

// Leave room for both gateways, six demo services and the storage containers.
export default defineConfig({
  test: { include: ["tests/**/*.test.ts"], minWorkers: 1, maxWorkers: 2 },
});
