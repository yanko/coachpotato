import {
  createRootRoute,
  createRoute,
  createRouter,
  ErrorComponent,
  type ErrorComponentProps,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { z } from "zod";
import { AppLayout } from "./components/layout";
import { isUnavailable, ServerUnavailable } from "./components/server-status";
import { q, queryClient } from "./lib/queries";
import { AccountPage } from "./pages/account";
import { ActivityPage } from "./pages/activity";
import { AdjustmentsPage } from "./pages/adjustments";
import { CoachPage } from "./pages/coach";
import { CostsPage } from "./pages/costs";
import { DashboardPage } from "./pages/dashboard";
import { GlossaryPage } from "./pages/glossary";
import { GuidePage } from "./pages/guide";
import { HealthPage } from "./pages/health";
import { ImportsPage } from "./pages/imports";
import { LinkPage } from "./pages/link";
import { LoginPage } from "./pages/login";
import { SETTINGS_TABS, SettingsPage } from "./pages/settings";
import { SetupPage } from "./pages/setup";
import { StatementsPage } from "./pages/statements";
import { UsagePage } from "./pages/usage";
import { UsersPage } from "./pages/users";

const rootRoute = createRootRoute({ component: Outlet });

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/setup",
  validateSearch: z.object({ step: z.coerce.number().int().min(1).max(3).optional() }),
  beforeLoad: async () => {
    const { needsSetup } = await queryClient.fetchQuery(q.setup());
    if (!needsSetup) {
      // The wizard's later steps need the admin who just signed in.
      const me = await queryClient.fetchQuery(q.me());
      if (!me) throw redirect({ to: "/login" });
    }
  },
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  validateSearch: z.object({ redirect: z.string().optional() }),
  beforeLoad: async () => {
    const { needsSetup } = await queryClient.fetchQuery(q.setup());
    if (needsSetup) throw redirect({ to: "/setup" });
  },
  component: LoginPage,
});

// AUTH-3 one-time links: public pages; the token is in the URL fragment.
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/invite",
  component: () => <LinkPage kind="invite" />,
});
const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset",
  component: () => <LinkPage kind="reset" />,
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  beforeLoad: async ({ location }) => {
    const { needsSetup } = await queryClient.fetchQuery(q.setup());
    if (needsSetup) throw redirect({ to: "/setup" });
    const me = await queryClient.fetchQuery(q.me());
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    return { user: me.user };
  },
  component: AppLayout,
});

const dashboardRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: DashboardPage,
});
const usageRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/usage",
  component: UsagePage,
});
const healthRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/health",
  component: HealthPage,
});
const importsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/imports",
  component: ImportsPage,
});
const coachRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/coach",
  component: CoachPage,
});
const statementsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/statements",
  component: StatementsPage,
});
const costsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/costs",
  component: CostsPage,
});
const hourText = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  .optional()
  .catch(undefined);
const adjustmentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/adjustments",
  validateSearch: z.object({ from: hourText, to: hourText }),
  component: AdjustmentsPage,
});
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings",
  validateSearch: z.object({
    tab: z
      .enum(SETTINGS_TABS.map((t) => t.id) as [string, ...string[]])
      .optional()
      .catch(undefined),
  }),
  component: SettingsPage,
});
const usersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/users",
  // The API refuses non-admins anyway; this only avoids showing an empty page.
  beforeLoad: ({ context }) => {
    if (context.user.role !== "admin") throw redirect({ to: "/" });
  },
  component: UsersPage,
});
// Activity (admin). A non-admin sees a 403 notice rather than a redirect, so a shared link
// explains itself; the API refuses them anyway.
const activityRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/activity",
  beforeLoad: () => {
    throw redirect({ to: "/activity/audit" });
  },
});
const activityAuditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/activity/audit",
  component: () => <ActivityPage tab="audit" />,
});
const activityLogsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/activity/logs",
  validateSearch: z.object({ requestId: z.uuid().optional().catch(undefined) }),
  component: function ActivityLogs() {
    const { requestId } = activityLogsRoute.useSearch();
    return <ActivityPage tab="logs" requestId={requestId} />;
  },
});
const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account",
  component: AccountPage,
});
const glossaryRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/glossary",
  component: GlossaryPage,
});
const guideRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/guide",
  component: GuidePage,
});

export const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  inviteRoute,
  resetRoute,
  appRoute.addChildren([
    dashboardRoute,
    usageRoute,
    healthRoute,
    importsRoute,
    costsRoute,
    coachRoute,
    statementsRoute,
    adjustmentsRoute,
    guideRoute,
    glossaryRoute,
    settingsRoute,
    usersRoute,
    activityRoute,
    activityAuditRoute,
    activityLogsRoute,
    accountRoute,
  ]),
]);

function RouteError({ error }: ErrorComponentProps) {
  if (isUnavailable(error)) return <ServerUnavailable />;
  return <ErrorComponent error={error} />;
}

export const router = createRouter({
  routeTree,
  defaultErrorComponent: RouteError,
  defaultPreload: "intent",
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
