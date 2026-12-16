/**
 * AUTH-3: accepting an invite (/invite#<token>) or a password-reset link (/reset#<token>).
 * The token is in the URL fragment, which browsers never send to the server; it is read once,
 * removed from the address bar, and posted in a request body.
 */
import { PASSWORD_MIN_LENGTH } from "@coachpotato/schema";
import { useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type AuthResponse, api, setCsrf } from "@/lib/api";
import { queryClient } from "@/lib/queries";
import { AuthShell } from "./auth-shell";

type Kind = "invite" | "reset";
const URLS: Record<Kind, { preview: string; submit: string }> = {
  invite: { preview: "/api/auth/invite/preview", submit: "/api/auth/invite/accept" },
  reset: { preview: "/api/auth/reset/preview", submit: "/api/auth/reset" },
};

/** Read the token from the fragment once, then drop it from the address bar and history. */
function takeToken(): string {
  const t = decodeURIComponent(location.hash.slice(1));
  if (t) history.replaceState(null, "", location.pathname);
  return t;
}

export function LinkPage({ kind }: { kind: Kind }) {
  const navigate = useNavigate();
  const [token] = useState(takeToken);
  const [info, setInfo] = useState<{ username: string; role?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) {
      setError("This link is incomplete. Open the whole link you were sent.");
      return;
    }
    api
      .post<{ username: string; role?: string }>(URLS[kind].preview, { token })
      .then(setInfo)
      .catch((e: Error) => setError(e.message));
  }, [kind, token]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const password = String(f.get("password") ?? "");
    if (password !== f.get("confirm")) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<AuthResponse>(URLS[kind].submit, { token, password });
      setCsrf(r.csrfToken);
      queryClient.clear();
      queryClient.setQueryData(["me"], r);
      await navigate({ to: "/" });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const title = kind === "invite" ? "Create your account" : "Choose a new password";
  return (
    <AuthShell>
      <Card>
        <CardHeader className="flex-col">
          <CardTitle className="text-xl">{title}</CardTitle>
          <CardDescription>
            {info
              ? kind === "invite"
                ? `You're invited to Coach Potato as ${info.username} (${info.role}).`
                : `New password for ${info.username}. This signs you out everywhere else.`
              : "Checking the link…"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {info ? (
            <form onSubmit={submit} className="space-y-4">
              <input type="hidden" name="username" autoComplete="username" value={info.username} />
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={PASSWORD_MIN_LENGTH}
                  required
                  autoFocus
                />
                <p className="text-muted-foreground text-xs">
                  At least {PASSWORD_MIN_LENGTH} characters.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm">Repeat password</Label>
                <Input
                  id="confirm"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  minLength={PASSWORD_MIN_LENGTH}
                  required
                />
              </div>
              {error ? (
                <Alert variant="destructive">
                  <AlertDescription className="text-foreground">{error}</AlertDescription>
                </Alert>
              ) : null}
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                {kind === "invite" ? "Create account" : "Set password"}
              </Button>
            </form>
          ) : error ? (
            <Alert variant="destructive">
              <AlertDescription className="text-foreground">{error}</AlertDescription>
            </Alert>
          ) : (
            <Loader2
              className="text-muted-foreground animate-spin"
              aria-label="Checking the link"
            />
          )}
        </CardContent>
      </Card>
    </AuthShell>
  );
}
