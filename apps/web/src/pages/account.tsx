/** The signed-in user's own account: role and password change (any role). */
import { PASSWORD_MIN_LENGTH, ROLE_DESCRIPTIONS } from "@coachpotato/schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { q } from "@/lib/queries";

export function AccountPage() {
  const me = useQuery(q.me()).data?.user;
  const [mismatch, setMismatch] = useState(false);
  const change = useMutation({
    mutationFn: (b: { currentPassword: string; newPassword: string }) =>
      api.post<{ otherSessionsEnded: number }>("/api/auth/password", b),
    onSuccess: (r) =>
      toast.success(`Password changed. ${r.otherSessionsEnded} other session(s) signed out.`),
    onError: (e) => toast.error(e.message),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const next = String(f.get("new") ?? "");
    setMismatch(next !== f.get("confirm"));
    if (next !== f.get("confirm")) return;
    change.mutate(
      { currentPassword: String(f.get("current") ?? ""), newPassword: next },
      { onSuccess: () => form.reset() },
    );
  }
  if (!me) return null;
  return (
    <>
      <PageHeader title="Your account" description={`Signed in as ${me.username}.`} />
      <div className="grid max-w-xl gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Role <Badge variant="outline">{me.role}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            {ROLE_DESCRIPTIONS[me.role]} An admin can change it on the Users page.
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Change password</CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={submit} className="space-y-4">
              <input type="hidden" name="username" autoComplete="username" value={me.username} />
              <div className="space-y-2">
                <Label htmlFor="current">Current password</Label>
                <Input
                  id="current"
                  name="current"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new">New password</Label>
                <Input
                  id="new"
                  name="new"
                  type="password"
                  autoComplete="new-password"
                  minLength={PASSWORD_MIN_LENGTH}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirm">Repeat new password</Label>
                <Input
                  id="confirm"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  minLength={PASSWORD_MIN_LENGTH}
                  required
                />
                {mismatch ? (
                  <p className="text-status-critical text-xs">The two passwords don't match.</p>
                ) : null}
              </div>
              <Button type="submit" disabled={change.isPending}>
                Change password
              </Button>
              <p className="text-muted-foreground text-xs">
                Your other sessions are signed out. Forgot it? Ask an admin for a reset link.
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
