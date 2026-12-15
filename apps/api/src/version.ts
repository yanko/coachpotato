import { readFileSync } from "node:fs";

/** The app version (from apps/api/package.json), shown in /api/health, the OpenAPI doc, backups and exports. */
export const APP_VERSION: string = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    version: string;
  }
).version;
