/** Glossary: every metric's explanation, from the same file as the ⓘ tooltips. */
import { useLocation } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { GLOSSARY, GLOSSARY_GROUPS, type GlossaryEntry, TERMS, type Term } from "@/lib/glossary";
import { cn } from "@/lib/utils";

const ENTRIES: [Term, GlossaryEntry][] = TERMS.map((t) => [t, GLOSSARY[t]]);

export function GlossaryPage() {
  const [filter, setFilter] = useState("");
  const hash = useLocation({ select: (l) => l.hash });
  const needle = filter.trim().toLowerCase();
  const shown = useMemo(
    () =>
      ENTRIES.filter(
        ([, e]) => !needle || `${e.term} ${e.short} ${e.long ?? ""}`.toLowerCase().includes(needle),
      ),
    [needle],
  );

  // Arriving from an ⓘ's "More in the glossary": scroll to and highlight that entry.
  useEffect(() => {
    if (hash) document.getElementById(hash)?.scrollIntoView({ block: "center" });
  }, [hash]);

  return (
    <>
      <PageHeader
        title="Glossary"
        description="What each number in Coach Potato means and how it's worked out. The ⓘ next to a metric shows the same text."
      />
      <Input
        type="search"
        placeholder="Filter, e.g. coverage or HST"
        aria-label="Filter the glossary"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        className="mb-6 max-w-sm"
      />
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nothing matches “{filter}”.</p>
      ) : null}
      <div className="grid gap-6">
        {GLOSSARY_GROUPS.map((g) => {
          const items = shown.filter(([, e]) => e.group === g);
          if (!items.length) return null;
          return (
            <Card key={g}>
              <CardHeader>
                <CardTitle>{g}</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="grid gap-4 sm:grid-cols-[minmax(10rem,16rem)_1fr]">
                  {items.map(([key, e]) => (
                    <div
                      key={key}
                      className={cn(
                        "contents",
                        // The target's two cells both get the highlight.
                        hash === key && "[&>*]:bg-accent [&>*]:rounded-sm",
                      )}
                    >
                      <dt
                        id={key}
                        data-glossary-entry={key}
                        className="scroll-mt-24 font-medium sm:px-1"
                      >
                        {e.term}
                      </dt>
                      <dd className="text-muted-foreground text-sm sm:px-1">
                        <p className="text-foreground">{e.short}</p>
                        {e.long ? <p className="mt-1">{e.long}</p> : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </>
  );
}
