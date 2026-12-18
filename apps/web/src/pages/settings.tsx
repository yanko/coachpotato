/** Settings (SPEC §4.9 "editable everything", §4.10 data safety). Tabs live in the URL. */

import { useNavigate, useSearch } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout";
import { DeliverySettings } from "@/components/settings/delivery";
import { GeneralSettings, SensorSettings } from "@/components/settings/general";
import { HolidaySettings } from "@/components/settings/holidays";
import { MaintenanceSettings, RebuildCard } from "@/components/settings/maintenance";
import { RateSourceSettings } from "@/components/settings/rate-sources";
import { StatementSettings } from "@/components/settings/statements";
import { TariffSettings } from "@/components/settings/tariffs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRole } from "@/lib/role";

export const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "sensors", label: "Sensors" },
  { id: "tariffs", label: "Tariffs" },
  { id: "delivery", label: "Delivery rates" },
  { id: "rates", label: "Rate sources" },
  { id: "holidays", label: "Holidays" },
  { id: "statements", label: "Statements" },
  { id: "backups", label: "Backups & maintenance" },
] as const;

export function SettingsPage() {
  const { tab = "general" } = useSearch({ from: "/app/settings" });
  const navigate = useNavigate({ from: "/settings" });
  const role = useRole();
  // Viewers read settings; editors get Maintenance with Rebuild only; admins see everything.
  // Rate sources (§4.15) fetch the web on a click: admins only.
  const tabs = SETTINGS_TABS.filter(
    (t) => (t.id !== "backups" || role !== "viewer") && (t.id !== "rates" || role === "admin"),
  ).map((t) => (t.id === "backups" && role === "editor" ? { ...t, label: "Maintenance" } : t));
  const readOnly = role === "viewer";
  return (
    <>
      <PageHeader title="Settings" description="Every number, editable and audited" />
      <Tabs value={tab} onValueChange={(v) => void navigate({ search: { tab: v as typeof tab } })}>
        <div className="mb-5 overflow-x-auto">
          <TabsList aria-label="Settings sections">
            {tabs.map((t) => (
              <TabsTrigger key={t.id} value={t.id}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value={tab}>
          {readOnly ? (
            <Alert className="mb-4">
              <AlertDescription>
                Read-only: your role is viewer. An admin can make you an editor.
              </AlertDescription>
            </Alert>
          ) : null}
          <fieldset disabled={readOnly} className="contents">
            {tab === "general" ? <GeneralSettings /> : null}
            {tab === "sensors" ? <SensorSettings /> : null}
            {tab === "tariffs" ? <TariffSettings /> : null}
            {tab === "delivery" ? <DeliverySettings /> : null}
            {tab === "rates" && role === "admin" ? <RateSourceSettings /> : null}
            {tab === "holidays" ? <HolidaySettings /> : null}
            {tab === "statements" ? <StatementSettings /> : null}
            {tab === "backups" && role === "admin" ? <MaintenanceSettings /> : null}
            {tab === "backups" && role === "editor" ? <RebuildCard /> : null}
          </fieldset>
        </TabsContent>
      </Tabs>
    </>
  );
}
