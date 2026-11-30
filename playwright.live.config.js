import { defineConfig } from "@playwright/test";
import base from "./playwright.config.js";

export default defineConfig({
  ...base,
  testDir: "./frontend/live-tests",
  globalSetup: "./frontend/live-tests/setup.js",
  use: {...base.use, baseURL:"http://127.0.0.1:8178", trace:"off"},
  webServer: {
    command:"python -m uvicorn app.main:app --host 127.0.0.1 --port 8178 --no-proxy-headers",
    env:{APP_ENV:"test"}, url:"http://127.0.0.1:8178/health", reuseExistingServer:false,
  },
});
