/**
 * Pages refresh when data arrives without them: a file dropped in the inbox, or an import by
 * someone else. Checks the newest import every 10 s (only while the tab is in front) and, when
 * it changes, refreshes every data view. Your own uploads refresh on their own, without a toast.
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { invalidateData, q, queryClient } from "@/lib/queries";

export function ImportWatcher() {
  const latest = useQuery(q.latestImport());
  const me = useQuery(q.me());
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!latest.data) return;
    const f = latest.data.latest;
    const order = f?.importOrder ?? 0;
    if (seen.current === null || order <= seen.current) {
      seen.current = Math.max(seen.current ?? 0, order);
      return;
    }
    seen.current = order;
    void invalidateData();
    void queryClient.invalidateQueries({ queryKey: ["inbox"] });
    if (f && f.importedBy !== me.data?.user?.username)
      toast.success("New data imported — updated", {
        id: "import-refresh",
        description: f.importedBy === "inbox" ? `${f.filename}, from the inbox` : f.filename,
      });
  }, [latest.data, me.data]);
  return null;
}
