/**
 * First-run wizard (BUILD-PROMPT §9): create admin → upload files → review data health →
 * dashboard. Plan / rate class / bill steps arrive with the bill calculator (Phase 6).
 */
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowRight, Loader2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { HealthSummary } from "@/components/health-summary";
import { ImportPanel } from "@/components/import-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type AuthResponse, api, setCsrf } from "@/lib/api";
import { q, queryClient } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { AuthShell } from "./auth-shell";

const STEPS = ["Create admin", "Upload files", "Review data health"];

function Steps({ step }: { step: number }) {
  return (
    <ol className="mb-6 flex flex-wrap gap-2 text-sm" aria-label="Setup steps">
      {STEPS.map((s, i) => (
        <li
          key={s}
          aria-current={step === i + 1 ? "step" : undefined}
          className={cn(
            "flex items-center gap-2 rounded-full border px-3 py-1",
            step === i + 1
              ? "bg-primary text-primary-foreground border-primary"
              : step > i + 1
                ? "text-foreground"
                : "text-muted-foreground",
          )}
        >
          <span className="tabular-nums">{i + 1}</span>
          {s}
        </li>
      ))}
    </ol>
  );
}

function CreateAdmin({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const password = String(f.get("password"));
    if (password !== String(f.get("confirm"))) return setError("The passwords don't match.");
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<AuthResponse>("/api/setup", {
        username: f.get("username"),
        password,
      });
      setCsrf(r.csrfToken);
      queryClient.setQueryData(["me"], r);
      queryClient.setQueryData(["setup"], { needsSetup: false });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mx-auto max-w-md">
      <CardHeader className="flex-col">
        <CardTitle className="text-xl">Create the admin account</CardTitle>
        <CardDescription>
          There are no default credentials. This account manages imports, settings and users.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="username">Username</Label>
            <Input
              id="username"
              name="username"
              autoComplete="username"
              required
              pattern="[A-Za-z0-9._@\-]+"
              maxLength={64}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              aria-describedby="pw-hint"
            />
            <p id="pw-hint" className="text-muted-foreground text-xs">
              At least 12 characters. A passphrase works well.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm">Confirm password</Label>
            <Input
              id="confirm"
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
            />
          </div>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription className="text-foreground">{error}</AlertDescription>
            </Alert>
          ) : null}
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Create admin
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Review({ onDone }: { onDone: () => void }) {
  const qs = useQuery(q.quality());
  if (qs.isPending) return <p className="text-muted-foreground">Analysing…</p>;
  if (!qs.data?.overview || !qs.data.groups) {
    return (
      <Card>
        <CardContent>
          <p>No hourly data yet. You can import files later from the Imports page.</p>
          <Button className="mt-4" onClick={onDone}>
            Go to the dashboard
          </Button>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader className="flex-col">
        <CardTitle className="text-xl">Data health</CardTitle>
        <CardDescription>
          What the import found. Every issue is listed on the Data Health page.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <HealthSummary overview={qs.data.overview} groups={qs.data.groups} />
        <Button onClick={onDone}>
          Go to the dashboard <ArrowRight />
        </Button>
      </CardContent>
    </Card>
  );
}

export function SetupPage() {
  const { step = 1 } = useSearch({ from: "/setup" });
  const navigate = useNavigate();
  const [imported, setImported] = useState(false);
  const go = (s: number) => navigate({ to: "/setup", search: { step: s } });
  return (
    <AuthShell wide>
      <h1 className="mb-1 text-2xl font-semibold tracking-tight">Set up Coach Potato</h1>
      <p className="text-muted-foreground mb-4 text-sm">
        Three short steps. You can change everything later.
      </p>
      <Steps step={step} />
      {step === 1 ? <CreateAdmin onDone={() => void go(2)} /> : null}
      {step === 2 ? (
        <Card>
          <CardHeader className="flex-col">
            <CardTitle className="text-xl">Upload your Efergy exports</CardTitle>
            <CardDescription>
              HH.CSV (hourly) is the important one; DD and MM add daily and monthly history.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ImportPanel onCommitted={() => setImported(true)} />
            <div className="flex gap-2">
              <Button onClick={() => void go(3)} disabled={!imported}>
                Continue <ArrowRight />
              </Button>
              <Button variant="ghost" onClick={() => void navigate({ to: "/" })}>
                Skip for now
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
      {step === 3 ? <Review onDone={() => void navigate({ to: "/" })} /> : null}
    </AuthShell>
  );
}
