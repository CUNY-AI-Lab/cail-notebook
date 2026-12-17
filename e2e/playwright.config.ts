// Browser acceptance against the real Worker under `wrangler dev` (scripts/dev.mjs): the identity
// test issuer signs both legs and a scripted Gateway double answers. No real model calls.
import { defineConfig, devices } from "@playwright/test";

const port = process.env.E2E_PORT ?? "8797";

export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node scripts/dev.mjs --build`,
    cwd: "..",
    env: { PORT: port, CAIL_API_KEY: "" },
    url: `http://127.0.0.1:${port}/notebook/api/session`,
    timeout: 180_000,
    reuseExistingServer: false,
  },
});
