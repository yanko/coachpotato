/** Settings, tariff prices and holidays (SPEC §4.9 "editable everything"). Admin only. */
import { oebHolidaySeeds } from "@coachpotato/core";
import {
  roleAtLeast,
  SETTING_KEYS,
  type SettingKey,
  settingMinRole,
  TariffPriceEdit,
} from "@coachpotato/schema";
import { eq } from "drizzle-orm";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { ZodError, z } from "zod";
import { ACCESS, audit, auditContext } from "../app.ts";
import { tariffPrices } from "../db/schema.ts";
import { allSettings, getSetting, overlapping, putSetting, tariffRows } from "../settings.ts";

const PERIODS: Record<"tou" | "ulo" | "tiered", string[]> = {
  tou: ["off", "mid", "on"],
  ulo: ["ultra_low", "off", "mid", "on"],
  tiered: ["tier1", "tier2"],
};

const tariffView = (r: ReturnType<typeof tariffRows>[number]) => ({
  id: r.id,
  plan: r.plan,
  effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo,
  prices: JSON.parse(r.pricesJson) as Record<string, number | null>,
  verified: r.verified,
  source: r.source,
  updatedAt: r.updatedAt,
  updatedBy: r.updatedBy,
});

function priceProblem(plan: keyof typeof PERIODS, e: TariffPriceEdit): string | null {
  const want = PERIODS[plan];
  const got = Object.keys(e.prices).sort();
  if (got.join() !== [...want].sort().join())
    return `A ${plan} row needs exactly these periods: ${want.join(", ")}`;
  if (e.effectiveTo !== null && e.effectiveTo < e.effectiveFrom)
    return "“Effective to” is before “effective from”";
  return null;
}

export const settingsRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;

  app.get("/api/settings", { ...ACCESS.viewer }, async () => ({
    settings: Object.fromEntries(allSettings(db).map((s) => [s.key, s])),
  }));

  app.put(
    "/api/settings/:key",
    {
      ...ACCESS.editor,
      schema: {
        params: z.object({ key: z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]) }),
        body: z.object({ value: z.unknown() }),
      },
    },
    async (req, reply) => {
      const min = settingMinRole(req.params.key);
      if (!req.user || !roleAtLeast(req.user.role, min)) {
        return reply.code(403).send({ error: `Changing ${req.params.key} needs the ${min} role` });
      }
      try {
        const value = putSetting(db, req.params.key, req.body.value ?? null, auditContext(req));
        // New log limits apply at once (LOG-1).
        if (req.params.key.startsWith("logs.")) app.logs.prune();
        return { key: req.params.key, value, isDefault: req.body.value === null };
      } catch (e) {
        if (!(e instanceof ZodError)) throw e;
        reply.code(422);
        audit(req, reply, {
          action: "setting.reject",
          entityType: "setting",
          entityId: req.params.key,
          after: { issues: e.issues.map((i) => i.message) },
        });
        return {
          error: e.issues.map((i) => `${i.path.join(".") || "value"}: ${i.message}`).join("; "),
        };
      }
    },
  );

  app.get("/api/tariffs", { ...ACCESS.viewer }, async () => ({
    rows: tariffRows(db).map(tariffView),
  }));

  app.post(
    "/api/tariffs",
    {
      ...ACCESS.editor,
      schema: { body: TariffPriceEdit.extend({ plan: z.enum(["tou", "ulo", "tiered"]) }) },
    },
    async (req, reply) => {
      const { plan, ...e } = req.body;
      const problem =
        priceProblem(plan, e) ??
        (overlapping(db, plan, e.effectiveFrom, e.effectiveTo).length
          ? "These dates overlap another price row of the same plan; end-date that row first."
          : null);
      if (problem) {
        reply.code(422);
        audit(req, reply, {
          action: "tariff.reject",
          entityType: "tariff_prices",
          after: { ...req.body, problem },
        });
        return { error: problem };
      }
      const who = req.user?.username ?? "admin";
      const row = db
        .insert(tariffPrices)
        .values({
          plan,
          effectiveFrom: e.effectiveFrom,
          effectiveTo: e.effectiveTo,
          pricesJson: JSON.stringify(e.prices),
          verified: e.verified,
          source: e.source,
          updatedAt: new Date().toISOString(),
          updatedBy: who,
        })
        .returning()
        .get();
      reply.code(201);
      audit(req, reply, {
        action: "tariff.create",
        entityType: "tariff_prices",
        entityId: row.id,
        after: tariffView(row),
      });
      return tariffView(row);
    },
  );

  app.patch(
    "/api/tariffs/:id",
    {
      ...ACCESS.editor,
      schema: {
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: TariffPriceEdit,
      },
    },
    async (req, reply) => {
      const before = db.select().from(tariffPrices).where(eq(tariffPrices.id, req.params.id)).get();
      if (!before) {
        reply.code(404);
        audit(req, reply, {
          action: "tariff.reject",
          entityType: "tariff_prices",
          entityId: req.params.id,
        });
        return { error: "No such price row" };
      }
      const e = req.body;
      const problem =
        priceProblem(before.plan, e) ??
        (overlapping(db, before.plan, e.effectiveFrom, e.effectiveTo, before.id).length
          ? "These dates overlap another price row of the same plan."
          : null);
      if (problem) {
        reply.code(422);
        audit(req, reply, {
          action: "tariff.reject",
          entityType: "tariff_prices",
          entityId: before.id,
          after: { ...e, problem },
        });
        return { error: problem };
      }
      const after = db
        .update(tariffPrices)
        .set({
          effectiveFrom: e.effectiveFrom,
          effectiveTo: e.effectiveTo,
          pricesJson: JSON.stringify(e.prices),
          verified: e.verified,
          source: e.source,
          updatedAt: new Date().toISOString(),
          updatedBy: req.user?.username ?? "admin",
        })
        .where(eq(tariffPrices.id, before.id))
        .returning()
        .get();
      audit(req, reply, {
        action: "tariff.update",
        entityType: "tariff_prices",
        entityId: before.id,
        before: tariffView(before),
        after: tariffView(after),
      });
      return tariffView(after);
    },
  );

  /** OEB holidays (observed dates) for a span of years, with removed and extra ones marked. */
  app.get(
    "/api/holidays",
    {
      ...ACCESS.viewer,
      schema: {
        querystring: z.object({
          from: z.coerce.number().int().min(2000).max(2100).optional(),
          to: z.coerce.number().int().min(2000).max(2100).optional(),
        }),
      },
    },
    async (req) => {
      const y = new Date().getFullYear();
      const from = req.query.from ?? y - 2;
      const to = req.query.to ?? y + 1;
      const removed = new Set(getSetting(db, "holidays.removed"));
      const oeb = oebHolidaySeeds(from, to).map((h) => ({
        name: h.name,
        date: h.date,
        observed: h.observed,
        source: "oeb" as const,
        removed: removed.has(h.observed),
      }));
      const extra = getSetting(db, "holidays.extra").map((h) => ({
        name: h.name,
        date: h.date,
        observed: h.date,
        source: "extra" as const,
        removed: false,
      }));
      return {
        from,
        to,
        holidays: [...oeb, ...extra].sort((a, b) => a.observed.localeCompare(b.observed)),
      };
    },
  );
};
