import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "relative w-full rounded-lg border px-4 py-3 text-sm grid has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] grid-cols-[0_1fr] has-[>svg]:gap-x-3 gap-y-0.5 items-start [&>svg]:size-4 [&>svg]:translate-y-0.5",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        warning: "bg-status-warning/10 border-status-warning/50",
        destructive: "bg-status-critical/10 border-status-critical/50",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return <div role="alert" className={cn(alertVariants({ variant }), className)} {...props} />;
}
export const AlertTitle = ({ className, ...props }: React.ComponentProps<"div">) => (
  <div className={cn("col-start-2 font-medium", className)} {...props} />
);
export const AlertDescription = ({ className, ...props }: React.ComponentProps<"div">) => (
  <div
    className={cn("text-muted-foreground col-start-2 grid gap-1 text-sm", className)}
    {...props}
  />
);
