import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** shadcn-style dialog on Radix: focus trap, Esc to close, labelled by its title. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  closeIcon = true,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  /** The corner ✕. Leave it off when the footer already has the only "Close" button. */
  closeIcon?: boolean;
  /**
   * Where focus goes when it closes. Radix returns it to its own Trigger; a dialog opened from
   * an ordinary button (no Trigger) would otherwise leave focus on the page body.
   */
  returnFocus?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <D.Content
          onCloseAutoFocus={(e) => {
            if (!returnFocus?.current) return;
            e.preventDefault();
            returnFocus.current.focus();
          }}
          className={cn(
            "bg-card text-card-foreground fixed top-1/2 left-1/2 z-50 grid max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-lg border p-5 shadow-lg",
            className,
          )}
        >
          <div className="pr-6">
            <D.Title className="text-lg font-semibold">{title}</D.Title>
            {description ? (
              <D.Description className="text-muted-foreground mt-1 text-sm">
                {description}
              </D.Description>
            ) : (
              <D.Description className="sr-only">{title}</D.Description>
            )}
          </div>
          {children}
          {footer ? <div className="flex flex-wrap justify-end gap-2">{footer}</div> : null}
          {closeIcon ? (
            <D.Close
              className="text-muted-foreground hover:text-foreground absolute top-4 right-4 rounded-sm"
              aria-label="Close"
            >
              <X className="size-4" />
            </D.Close>
          ) : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
