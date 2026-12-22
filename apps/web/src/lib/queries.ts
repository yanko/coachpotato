import type { AboutResponse } from "@coachpotato/schema";
import { QueryClient, queryOptions } from "@tanstack/react-query";
import {
  ApiError,
  type AuthResponse,
  api,
  type Bill,
  type ChangesResponse,
  type CoachReport,
  type CostsResponse,
  type DailyResponse,
  type HeatmapResponse,
  type HolidayRow,
  type HourlyResponse,
  type InboxStatus,
  type InviteRow,
  type LatestImport,
  type MaintenanceResponse,
  type MeterCheck,
  type OverridesResponse,
  type OverviewResponse,
  type QualitySummaryResponse,
  type RateSourceView,
  type SensorView,
  type SettingsMap,
  type SourceFile,
  setCsrf,
  type TariffRow,
  type UserRow,
} from "./api";
import type { Layer } from "./layer";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Client errors aren't retried; server/network errors a few times with backoff, after
      // which pages show "Server unavailable, retrying…" (which keeps polling /api/health).
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 3,
      retryDelay: (n) => Math.min(1000 * 2 ** n, 8000),
    },
  },
});

export const q = {
  /** Public: the version on the sign-in pages. */
  health: () =>
    queryOptions({
      queryKey: ["health"],
      queryFn: () => api.get<{ ok: boolean; version: string }>("/api/health"),
      staleTime: 5 * 60_000,
    }),
  about: () =>
    queryOptions({
      queryKey: ["about"],
      queryFn: () => api.get<AboutResponse>("/api/about"),
      staleTime: 5 * 60_000,
    }),
  setup: () =>
    queryOptions({
      queryKey: ["setup"],
      queryFn: () => api.get<{ needsSetup: boolean }>("/api/setup"),
      staleTime: 0,
    }),
  me: () =>
    queryOptions({
      queryKey: ["me"],
      queryFn: async () => {
        try {
          const r = await api.get<AuthResponse>("/api/auth/me");
          setCsrf(r.csrfToken);
          return r;
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) return null;
          throw e;
        }
      },
      staleTime: 60_000,
    }),
  overview: (layer: Layer) =>
    queryOptions({
      queryKey: ["data", "overview", layer],
      queryFn: () => api.get<OverviewResponse>(`/api/analytics/overview?layer=${layer}`),
    }),
  hourly: (layer: Layer, from?: string, to?: string) =>
    queryOptions({
      queryKey: ["data", "hourly", layer, from ?? null, to ?? null],
      queryFn: () => {
        const p = new URLSearchParams({ layer });
        if (from) p.set("from", from);
        if (to) p.set("to", to);
        return api.get<HourlyResponse>(`/api/analytics/hourly?${p}`);
      },
    }),
  daily: (layer: Layer) =>
    queryOptions({
      queryKey: ["data", "daily", layer],
      queryFn: () => api.get<DailyResponse>(`/api/analytics/daily?layer=${layer}`),
    }),
  heatmap: (layer: Layer) =>
    queryOptions({
      queryKey: ["data", "heatmap", layer],
      queryFn: () => api.get<HeatmapResponse>(`/api/analytics/heatmap?layer=${layer}`),
    }),
  costs: (
    layer: Layer,
    basis: "measured" | "cleaned",
    prices: "current" | "historical",
    sensor?: number,
  ) =>
    queryOptions({
      queryKey: ["data", "costs", layer, basis, prices, sensor ?? null],
      queryFn: () =>
        api.get<CostsResponse>(
          `/api/analytics/costs?layer=${layer}&basis=${basis}&prices=${prices}${sensor ? `&sensor=${sensor}` : ""}`,
        ),
    }),
  coach: (by: "month" | "bill") =>
    queryOptions({
      queryKey: ["data", "coach", by],
      queryFn: () => api.get<CoachReport>(`/api/coach?by=${by}`),
    }),
  bills: () =>
    queryOptions({
      queryKey: ["data", "bills"],
      queryFn: () => api.get<{ bills: Bill[] }>("/api/bills"),
    }),
  meterCheck: () =>
    queryOptions({
      queryKey: ["data", "meter-check"],
      queryFn: () => api.get<MeterCheck>("/api/analytics/meter-check"),
      retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 3,
    }),
  quality: () =>
    queryOptions({
      queryKey: ["data", "quality"],
      queryFn: () => api.get<QualitySummaryResponse>("/api/quality/summary"),
    }),
  imports: () =>
    queryOptions({
      queryKey: ["data", "imports"],
      queryFn: () => api.get<{ files: SourceFile[] }>("/api/imports"),
    }),
  settings: () =>
    queryOptions({
      queryKey: ["settings"],
      queryFn: () => api.get<{ settings: SettingsMap }>("/api/settings"),
    }),
  rateSources: () =>
    queryOptions({
      queryKey: ["rate-sources"],
      queryFn: () => api.get<{ sources: RateSourceView[] }>("/api/rates/sources"),
    }),
  tariffs: () =>
    queryOptions({
      queryKey: ["data", "tariffs"],
      queryFn: () => api.get<{ rows: TariffRow[] }>("/api/tariffs"),
    }),
  holidays: (from: number, to: number) =>
    queryOptions({
      queryKey: ["data", "holidays", from, to],
      queryFn: () => api.get<{ holidays: HolidayRow[] }>(`/api/holidays?from=${from}&to=${to}`),
    }),
  sensors: () =>
    queryOptions({
      queryKey: ["data", "sensors"],
      queryFn: () => api.get<{ sensors: SensorView[] }>("/api/sensors"),
    }),
  overrides: () =>
    queryOptions({
      queryKey: ["data", "overrides"],
      queryFn: () => api.get<OverridesResponse>("/api/overrides"),
    }),
  changes: () =>
    queryOptions({
      queryKey: ["data", "changes"],
      queryFn: () => api.get<ChangesResponse>("/api/analytics/changes"),
    }),
  users: () =>
    queryOptions({
      queryKey: ["users"],
      queryFn: () => api.get<{ users: UserRow[] }>("/api/users"),
    }),
  invites: () =>
    queryOptions({
      queryKey: ["users", "invites"],
      queryFn: () => api.get<{ invites: InviteRow[] }>("/api/invites"),
    }),
  maintenance: () =>
    queryOptions({
      queryKey: ["maintenance"],
      queryFn: () => api.get<MaintenanceResponse>("/api/maintenance"),
    }),
  /** Not under "data": refreshing the data views mustn't refetch it in a loop. */
  latestImport: () =>
    queryOptions({
      queryKey: ["imports-latest"],
      queryFn: () => api.get<LatestImport>("/api/imports/latest"),
      refetchInterval: 10_000,
    }),
  inbox: () =>
    queryOptions({
      queryKey: ["inbox"],
      queryFn: () => api.get<InboxStatus>("/api/inbox"),
      refetchInterval: 10_000,
    }),
};

/** After an import, every data view is stale. */
export const invalidateData = () => queryClient.invalidateQueries({ queryKey: ["data"] });
