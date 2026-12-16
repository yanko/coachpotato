/** Settings (SPEC §4.9 "editable everything", §4.10 data safety). Tabs live in the URL. */
import { useNavigate, useSearch } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout";
import { GeneralSettings, SensorSettings } from "@/components/settings/general";
import { HolidaySettings } from "@/components/settings/holidays";
import { MaintenanceSettings, RebuildCard } from "@/components/settings/maintenance";
import { TariffSettings } from "@/components/settings/tariffs";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useRole } from "@/lib/role";
import { cn } from "@/lib/utils";

export const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "sensors", label: "Sensors" },
  { id: "tariffs", label: "Tariffs" },
  { id: "holidays", label: "Holidays" },
  { id: "backups", label: "Backups & maintenance" },
] as const;

export function SettingsPage() {
  const { tab = "general" } = useSearch({ from: "/app/settings" });
  const navigate = useNavigate({ from: "/settings" });
  const role = useRole();
  // Viewers read settings; editors get Maintenance with Rebuild only; admins see everything.
  const tabs = SETTINGS_TABS.filter((t) => t.id !== "backups" || role !== "viewer").map((t) =>
    t.id === "backups" && role === "editor" ? { ...t, label: "Maintenance" } : t,
  );
  const readOnly = role === "viewer";
  return (
    <>
      <PageHeader
        title="Settings"
        description="Every number Coach Potato uses is here and editable. Changes are audited; “Restore default” undoes them."
      />
      <div
        role="tablist"
        aria-label="Settings sections"
        className="mb-5 flex gap-1 overflow-x-auto border-b"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => void navigate({ search: { tab: t.id } })}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap",
              tab === t.id
                ? "border-primary text-foreground"
                : "text-muted-foreground hover:text-foreground border-transparent",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={SETTINGS_TABS.find((t) => t.id === tab)?.label}>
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
          {tab === "holidays" ? <HolidaySettings /> : null}
          {tab === "backups" && role === "admin" ? <MaintenanceSettings /> : null}
          {tab === "backups" && role === "editor" ? <RebuildCard /> : null}
        </fieldset>
      </div>
    </>
  );
}
