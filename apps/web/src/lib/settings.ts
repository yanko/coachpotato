import type { SettingKey, SettingValue } from "@coachpotato/schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import { invalidateData, q, queryClient } from "./queries";

/** One setting: its value, whether it's the default, and save/reset (both audited server-side). */
export function useSetting<K extends SettingKey>(key: K) {
  const r = useQuery(q.settings());
  const m = useMutation({
    mutationFn: (value: SettingValue<K> | null) => api.put(`/api/settings/${key}`, { value }),
    onSuccess: async (_d, value) => {
      toast.success(value === null ? "Restored the default" : "Saved");
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      await invalidateData();
    },
    onError: (e) => toast.error(e.message),
  });
  const view = r.data?.settings[key];
  return {
    loaded: r.isSuccess,
    value: view?.value as SettingValue<K> | undefined,
    isDefault: view?.isDefault ?? true,
    updated: view?.updatedAt ? `${view.updatedBy}, ${view.updatedAt.slice(0, 10)}` : null,
    save: (v: SettingValue<K>) => m.mutateAsync(v),
    reset: () => m.mutateAsync(null),
    saving: m.isPending,
  };
}
