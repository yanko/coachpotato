import { ToggleGroup as TG } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** Single-choice segmented control (shadcn ToggleGroup, type="single"). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: React.ReactNode }[];
  label: string;
  className?: string;
}) {
  return (
    <TG.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      className={cn("bg-muted inline-flex rounded-md p-0.5", className)}
    >
      {options.map((o) => (
        <TG.Item
          key={o.value}
          value={o.value}
          className="data-[state=on]:bg-card data-[state=on]:shadow-xs text-muted-foreground data-[state=on]:text-foreground rounded px-2.5 py-1 text-xs font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {o.label}
        </TG.Item>
      ))}
    </TG.Root>
  );
}
