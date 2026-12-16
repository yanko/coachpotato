/**
 * ⓘ next to a metric: its glossary entry in a small popover.
 *
 * - Mouse: opens after HOVER_DELAY_MS of hovering; closes shortly after the pointer leaves
 *   (moving onto the popover keeps it open). A click pins it open.
 * - Keyboard: opens when the button gets focus, closes on blur or Escape.
 * - Touch: a tap toggles it; tapping outside closes it.
 *
 * Built on Radix Popover rather than Tooltip: tooltips ignore taps, so they'd be unusable on a
 * phone. The text comes only from `lib/glossary.ts`.
 */
import { Link } from "@tanstack/react-router";
import { Info } from "lucide-react";
import { Popover as P } from "radix-ui";
import { type PointerEvent, useEffect, useRef, useState } from "react";
import { GLOSSARY, type Term } from "@/lib/glossary";
import { cn } from "@/lib/utils";

export const HOVER_DELAY_MS = 400;
const LEAVE_DELAY_MS = 150;

export function InfoTip({ term, className }: { term: Term; className?: string }) {
  const entry = GLOSSARY[term];
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Opened by hover (not pinned): a click then pins it instead of closing it. */
  const byHover = useRef(false);
  const content = useRef<HTMLDivElement>(null);

  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  // Cancel a pending hover timer on unmount.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const hoverIn = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clear();
    if (open) return;
    timer.current = setTimeout(() => {
      byHover.current = true;
      setOpen(true);
    }, HOVER_DELAY_MS);
  };
  const hoverOut = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clear();
    if (!byHover.current) return;
    timer.current = setTimeout(() => {
      byHover.current = false;
      setOpen(false);
    }, LEAVE_DELAY_MS);
  };

  return (
    <P.Root
      open={open}
      onOpenChange={(o) => {
        clear();
        byHover.current = false;
        setOpen(o);
      }}
    >
      <P.Trigger asChild>
        <button
          type="button"
          aria-label={`About ${entry.term}`}
          data-term={term}
          className={cn(
            "text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex size-4 shrink-0 items-center justify-center rounded-full align-middle outline-none focus-visible:ring-[3px]",
            // A bigger hit area than the icon, for fingers.
            "relative after:absolute after:-inset-2 after:content-['']",
            className,
          )}
          onPointerEnter={hoverIn}
          onPointerLeave={hoverOut}
          onFocus={(e) => {
            // Keyboard focus only; a mouse click focuses too and is handled by onClick.
            if (e.currentTarget.matches(":focus-visible")) setOpen(true);
          }}
          onBlur={(e) => {
            // Moving focus into the popover (its link) keeps it open.
            if (content.current?.contains(e.relatedTarget as Node | null)) return;
            if (!byHover.current) setOpen(false);
          }}
          onClick={(e) => {
            if (byHover.current) {
              // Already open from hovering: pin it rather than toggling it shut.
              e.preventDefault();
              clear();
              byHover.current = false;
            }
          }}
        >
          <Info className="size-3.5" aria-hidden />
        </button>
      </P.Trigger>
      <P.Portal>
        <P.Content
          ref={content}
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          // Don't pull focus away from the page when it opens on hover or focus.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onPointerEnter={(e) => e.pointerType === "mouse" && clear()}
          onPointerLeave={hoverOut}
          data-glossary-popover={term}
          className="bg-popover text-popover-foreground z-50 max-w-xs rounded-md border px-3 py-2 text-xs leading-relaxed shadow-md"
        >
          <p className="mb-1 font-semibold">{entry.term}</p>
          <p>{entry.short}</p>
          <Link
            to="/glossary"
            hash={term}
            className="text-muted-foreground mt-1.5 inline-block underline underline-offset-2"
            onClick={() => setOpen(false)}
          >
            More in the glossary
          </Link>
        </P.Content>
      </P.Portal>
    </P.Root>
  );
}
