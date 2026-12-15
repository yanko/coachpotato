import type * as React from "react";
import { cn } from "@/lib/utils";

/** Native select styled like Input: keyboard and screen-reader behaviour for free. */
export function Select({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "border-input bg-card h-9 w-full min-w-0 rounded-md border px-2.5 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}
