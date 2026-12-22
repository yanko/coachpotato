import { useQuery } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/layout";
import { q } from "@/lib/queries";

export function AuthShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  // Version only: the commit and build details are for signed-in users (About dialog).
  const version = useQuery(q.health()).data?.version;
  return (
    <div className="flex min-h-dvh flex-col">
      <div className="flex items-center justify-between px-4 py-3">
        <span className="flex items-center gap-2 font-semibold">
          <span className="grid size-7 place-items-center rounded-md bg-teal-700 text-white">
            <Zap className="size-4" />
          </span>
          Coach Potato
        </span>
        <ThemeToggle />
      </div>
      <main className={`mx-auto w-full flex-1 px-4 pt-6 pb-16 ${wide ? "max-w-6xl" : "max-w-md"}`}>
        {children}
      </main>
      {version ? (
        <footer className="text-muted-foreground pb-4 text-center text-xs">v{version}</footer>
      ) : null}
    </div>
  );
}
