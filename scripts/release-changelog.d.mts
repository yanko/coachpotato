export declare const KEEP_UNRELEASED: string[];
export declare function releaseChangelog(
  changelog: string,
  opts: { version: string; current: string; tag: string; date: string },
):
  | { next: string; released: string; error?: undefined }
  | { error: string; next?: undefined; released?: undefined };
