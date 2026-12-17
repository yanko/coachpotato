/** Every test removes the temp folders (and closes the apps) it made, pass or fail. */
import { afterAll, afterEach } from "vitest";
import { cleanupTemp } from "./helpers.ts";

afterEach(() => cleanupTemp("test"));
afterAll(() => cleanupTemp("file"));
