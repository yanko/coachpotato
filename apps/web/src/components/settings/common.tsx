import type * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** A settings card: title, help, a "default"/"changed" badge and a reset button. */
export function SettingCard({
  title,
  description,
  isDefault,
  updated,
  onReset,
  children,
  id,
}: {
  title: string;
  description?: React.ReactNode;
  isDefault?: boolean;
  updated?: string | null;
  onReset?: () => void;
  children: React.ReactNode;
  id?: string;
}) {
  return (
    <Card id={id}>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{title}</CardTitle>
            {description ? <CardDescription className="mt-1">{description}</CardDescription> : null}
          </div>
          {isDefault === undefined ? null : isDefault ? (
            <Badge variant="outline">Default</Badge>
          ) : (
            <span className="flex items-center gap-2">
              <Badge variant="secondary" title={updated ? `Changed by ${updated}` : undefined}>
                Changed
              </Badge>
              {onReset ? (
                <Button size="sm" variant="ghost" onClick={onReset}>
                  Restore default
                </Button>
              ) : null}
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export const field = "grid gap-1.5";
export const hint = "text-muted-foreground text-xs";
