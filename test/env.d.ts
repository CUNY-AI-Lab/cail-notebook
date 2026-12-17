/// <reference types="vite/client" />
import type { D1Migration } from "cloudflare:test";
import type { NotebookStore } from "../worker/src/store/NotebookStore";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      FILES: R2Bucket;
      NOTEBOOKS: DurableObjectNamespace<NotebookStore>;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
export {};
