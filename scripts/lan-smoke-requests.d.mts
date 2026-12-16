export declare const CANCELLED: string[];
export declare const EXPECTED: { path: string; status: number }[];
export declare function judgeRequests(
  responses: { url: string; status: number }[],
  failures: { url: string; error: string }[],
): { ok: boolean; problems: string[]; ignored: string[]; retryable: boolean };
