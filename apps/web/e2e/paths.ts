// Shared by the e2e server and the specs: the inbox folder the server watches (05-inbox-refresh).
import { tmpdir } from "node:os";
import { join } from "node:path";

export const E2E_INBOX = join(tmpdir(), `coachpotato-e2e-inbox-${process.env.E2E_PORT ?? "8099"}`);
