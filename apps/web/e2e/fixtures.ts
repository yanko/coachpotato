import { resolve } from "node:path";

export const FIXTURE_DIR = resolve(import.meta.dirname, "../../../tests/fixtures/synthetic");
export const ADMIN = { username: "admin", password: "e2e test passphrase only" };
