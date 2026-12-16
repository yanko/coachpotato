/**
 * AUTH-3 Users page (admins only): roles, disable/enable, invite and password-reset links.
 * Links are shown once for the admin to copy; Coach Potato sends no email.
 */
import { ROLE_DESCRIPTIONS, Role } from "@coachpotato/schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Link2, UserPlus, X } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { type Col, DataTable } from "@/components/data-table";
import { LoadError, Loading } from "@/components/empty";
import { PageHeader } from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { api, type InviteRow, type UserRow } from "@/lib/api";
import { fmtWhen } from "@/lib/format";
import { q, queryClient } from "@/lib/queries";

const ROLES = Role.options;
type LinkShown = { kind: "invite" | "reset"; username: string; url: string; expiresAt: string };

const refresh = () => queryClient.invalidateQueries({ queryKey: ["users"] });
const onError = (e: Error) => toast.error(e.message);

/** The one-time link, shown once. The token is in the fragment, so it never reaches a server log. */
function LinkDialog({ link, onClose }: { link: LinkShown; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  /**
   * The async clipboard API only exists in secure contexts (HTTPS or localhost); over plain http
   * on a LAN address it's undefined. Fall back to selecting the text and the legacy copy command.
   */
  async function copy() {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      return;
    }
    input.current?.focus();
    input.current?.select();
    if (document.execCommand("copy")) setCopied(true);
    else toast.info("The link is selected: copy it with Ctrl+C or ⌘C.");
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        link.kind === "invite"
          ? `Invite link for ${link.username}`
          : `Password-reset link for ${link.username}`
      }
      description={`Send this link to ${link.username} yourself (Coach Potato sends no email). It works once and expires ${fmtWhen(link.expiresAt)}. It won't be shown again.`}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="flex gap-2">
        <Input
          ref={input}
          readOnly
          value={link.url}
          aria-label="One-time link"
          onFocus={(e) => e.target.select()}
        />
        <Button variant="outline" onClick={copy} aria-label="Copy link">
          {copied ? <Check /> : <Copy />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </Dialog>
  );
}

function InviteForm({ onLink }: { onLink: (l: LinkShown) => void }) {
  const [role, setRole] = useState<Role>("viewer");
  const create = useMutation({
    mutationFn: (body: { username: string; role: Role }) =>
      api.post<{ token: string; invite: { username: string; expiresAt: string } }>(
        "/api/invites",
        body,
      ),
    onSuccess: async (r) => {
      onLink({
        kind: "invite",
        username: r.invite.username,
        url: `${location.origin}/invite#${r.token}`,
        expiresAt: r.invite.expiresAt,
      });
      await refresh();
    },
    onError,
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    create.mutate({ username: String(f.get("username") ?? "").trim(), role });
    e.currentTarget.reset();
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
      <div className="space-y-1">
        <Label htmlFor="invite-username">Username</Label>
        <Input
          id="invite-username"
          name="username"
          required
          maxLength={64}
          pattern="[A-Za-z0-9._@\-]+"
          autoComplete="off"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="invite-role">Role</Label>
        <Select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </div>
      <Button type="submit" disabled={create.isPending}>
        <UserPlus /> Create invite link
      </Button>
      <p className="text-muted-foreground w-full text-xs">
        {ROLE_DESCRIPTIONS[role]} Links expire after 7 days.
      </p>
    </form>
  );
}

export function UsersPage() {
  const users = useQuery(q.users());
  const invites = useQuery(q.invites());
  const me = useQuery(q.me());
  const [link, setLink] = useState<LinkShown | null>(null);

  const setRole = useMutation({
    mutationFn: (x: { id: number; role: Role }) =>
      api.patch(`/api/users/${x.id}`, { role: x.role }),
    onSuccess: async () => {
      toast.success("Role changed");
      await refresh();
    },
    onError: async (e: Error) => {
      onError(e);
      await refresh();
    },
  });
  const toggle = useMutation({
    mutationFn: (x: { id: number; disable: boolean }) =>
      api.post<{ sessionsEnded?: number }>(
        `/api/users/${x.id}/${x.disable ? "disable" : "enable"}`,
      ),
    onSuccess: async (r, x) => {
      toast.success(x.disable ? `Disabled; ${r.sessionsEnded ?? 0} session(s) ended` : "Enabled");
      await refresh();
    },
    onError,
  });
  const reset = useMutation({
    mutationFn: (id: number) =>
      api.post<{ token: string; expiresAt: string; username: string }>(
        `/api/users/${id}/reset-link`,
      ),
    onSuccess: (r) =>
      setLink({
        kind: "reset",
        username: r.username,
        url: `${location.origin}/reset#${r.token}`,
        expiresAt: r.expiresAt,
      }),
    onError,
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.post(`/api/invites/${id}/revoke`),
    onSuccess: async () => {
      toast.success("Invite revoked");
      await refresh();
    },
    onError,
  });

  if (users.isPending || invites.isPending) return <Loading />;
  if (users.isError) return <LoadError error={users.error} />;
  if (invites.isError) return <LoadError error={invites.error} />;
  const myId = me.data?.user.id;

  const userCols: Col<UserRow>[] = [
    {
      id: "username",
      header: "User",
      value: (u) => u.username,
      cell: (u) => (
        <span className="font-medium">
          {u.username}
          {u.id === myId ? <span className="text-muted-foreground"> (you)</span> : null}
        </span>
      ),
    },
    {
      id: "role",
      header: "Role",
      value: (u) => u.role,
      cell: (u) => (
        <Select
          aria-label={`Role of ${u.username}`}
          value={u.role}
          disabled={setRole.isPending}
          onChange={(e) => setRole.mutate({ id: u.id, role: e.target.value as Role })}
        >
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      ),
    },
    {
      id: "status",
      header: "Status",
      value: (u) => (u.disabledAt ? "disabled" : u.lockedUntil ? "locked" : "active"),
      cell: (u) =>
        u.disabledAt ? (
          <Badge variant="critical">Disabled</Badge>
        ) : u.lockedUntil ? (
          <Badge
            variant="warning"
            title={`Locked after failed sign-ins until ${fmtWhen(u.lockedUntil)}`}
          >
            Locked
          </Badge>
        ) : (
          <Badge variant="good">Active</Badge>
        ),
    },
    {
      id: "seen",
      header: "Last seen",
      value: (u) => u.lastSeenAt,
      cell: (u) => (u.lastSeenAt ? fmtWhen(u.lastSeenAt) : "—"),
    },
    { id: "invitedBy", header: "Invited by", value: (u) => u.invitedBy ?? "—" },
    {
      id: "created",
      header: "Created",
      value: (u) => u.createdAt,
      cell: (u) => fmtWhen(u.createdAt),
    },
    {
      id: "actions",
      header: "",
      value: (u) => u.id,
      cell: (u) => (
        <span className="flex justify-end gap-1">
          {u.disabledAt ? null : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => reset.mutate(u.id)}
              aria-label={`Reset link for ${u.username}`}
            >
              <KeyRound /> Reset link
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => toggle.mutate({ id: u.id, disable: !u.disabledAt })}
          >
            {u.disabledAt ? "Enable" : "Disable"}
          </Button>
        </span>
      ),
    },
  ];

  const inviteCols: Col<InviteRow>[] = [
    { id: "username", header: "User", value: (i) => i.username },
    { id: "role", header: "Role", value: (i) => i.role },
    { id: "by", header: "Created by", value: (i) => i.createdBy ?? "—" },
    {
      id: "expires",
      header: "Expires",
      value: (i) => i.expiresAt,
      cell: (i) => (i.expired ? <Badge variant="warning">Expired</Badge> : fmtWhen(i.expiresAt)),
    },
    {
      id: "actions",
      header: "",
      value: (i) => i.id,
      cell: (i) => (
        <span className="flex justify-end">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => revoke.mutate(i.id)}
            aria-label={`Revoke invite for ${i.username}`}
          >
            <X /> Revoke
          </Button>
        </span>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Users"
        description="Admins manage everything, editors import and adjust data, viewers read. Users are disabled, never deleted. Every change here is in the audit log."
      />
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Link2 className="size-4" /> Invite someone
            </CardTitle>
          </CardHeader>
          <CardContent>
            <InviteForm onLink={setLink} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>People</CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable rows={users.data.users} cols={userCols} label="Users" />
            <p className="text-muted-foreground mt-3 text-xs">
              Disabling ends the user's sessions at once. The last active admin can't be disabled or
              demoted. A reset link lets the user choose a new password and clears a lockout.
            </p>
          </CardContent>
        </Card>
        {invites.data.invites.length ? (
          <Card>
            <CardHeader>
              <CardTitle>Open invites</CardTitle>
            </CardHeader>
            <CardContent>
              <DataTable rows={invites.data.invites} cols={inviteCols} label="Open invites" />
            </CardContent>
          </Card>
        ) : null}
      </div>
      {link ? <LinkDialog link={link} onClose={() => setLink(null)} /> : null}
    </>
  );
}
