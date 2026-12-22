import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  BookOpen,
  ChevronsUpDown,
  Download,
  FileClock,
  FileText,
  Gauge,
  HeartPulse,
  House,
  LogOut,
  type LucideIcon,
  Monitor,
  Moon,
  Receipt,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Sun,
  Upload,
  UserCog,
  UserRound,
  Users,
  Zap,
} from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { Toaster } from "sonner";
import { VersionLabel } from "@/components/about-dialog";
import { ImportWatcher } from "@/components/import-watcher";
import { InfoTip } from "@/components/info-tip";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Segmented } from "@/components/ui/toggle-group";
import { api, setCsrf } from "@/lib/api";
import {
  calibrationIsIdentity,
  LAYER_INFO,
  LAYERS,
  type Layer,
  layerLabel,
  setLayer,
  useLayer,
} from "@/lib/layer";
import { q, queryClient } from "@/lib/queries";
import { useCan } from "@/lib/role";
import { useTheme } from "@/lib/theme";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Only shown to admins (the API enforces it regardless). */
  admin?: boolean;
  /** Also active on deeper paths (/activity/logs?requestId=…). */
  prefix?: boolean;
}

/** The sidebar, in groups. The breadcrumb reads the same list. */
export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Overview",
    items: [
      { to: "/", label: "Dashboard", icon: Gauge },
      { to: "/coach", label: "Coach house", icon: House },
      { to: "/statements", label: "Statements", icon: FileText },
    ],
  },
  {
    label: "Data",
    items: [
      { to: "/usage", label: "Usage", icon: Activity },
      { to: "/costs", label: "Costs & Plans", icon: Receipt },
      { to: "/health", label: "Data Health", icon: HeartPulse },
      { to: "/adjustments", label: "Adjustments", icon: SlidersHorizontal },
      { to: "/imports", label: "Imports", icon: Upload },
      { to: "/guide", label: "Hydro One data", icon: Download },
    ],
  },
  {
    label: "Activity",
    items: [
      { to: "/activity/audit", label: "Audit", icon: ScrollText, admin: true },
      { to: "/activity/logs", label: "Logs", icon: FileClock, admin: true, prefix: true },
    ],
  },
  {
    label: "Settings",
    items: [
      { to: "/settings", label: "Settings", icon: Settings },
      { to: "/users", label: "Users", icon: Users, admin: true },
      { to: "/account", label: "Account", icon: UserCog },
      { to: "/glossary", label: "Glossary", icon: BookOpen },
    ],
  },
];

const isActive = (item: NavItem, path: string) =>
  item.to === "/"
    ? path === "/"
    : path === item.to || (!!item.prefix && path.startsWith(`${item.to}/`));

function currentPage(path: string) {
  for (const g of NAV_GROUPS)
    for (const i of g.items) if (isActive(i, path)) return { group: g.label, item: i };
  return null;
}

/** The global data layer; every chart and total follows it (Data Health excepted). */
export function LayerSelect() {
  const layer = useLayer();
  const sensors = useQuery(q.sensors());
  const identity = calibrationIsIdentity(sensors.data?.sensors);
  return (
    <span className="flex items-center gap-1.5 text-xs">
      <label className="flex items-center gap-1.5">
        <span className="text-muted-foreground hidden sm:inline">Data</span>
        <select
          aria-label="Data layer"
          value={layer}
          onChange={(e) => setLayer(e.target.value as Layer)}
          // A phone shows the start of a long label ("Calibrated · same as…"); the list is whole.
          className="bg-muted h-7 max-w-32 truncate rounded-md border-0 px-2 text-xs font-medium focus-visible:ring-[3px] focus-visible:ring-ring/50 outline-none sm:max-w-none"
        >
          {LAYERS.map((l) => (
            <option key={l} value={l}>
              {layerLabel(l, identity)}
            </option>
          ))}
        </select>
      </label>
      <InfoTip term={LAYER_INFO[layer].term} />
    </span>
  );
}

export function ThemeToggle() {
  const { choice, set } = useTheme();
  return (
    <Segmented
      label="Colour theme"
      value={choice}
      onChange={set}
      options={[
        { value: "light", label: <Sun className="size-3.5" aria-label="Light" /> },
        { value: "dark", label: <Moon className="size-3.5" aria-label="Dark" /> },
        { value: "system", label: <Monitor className="size-3.5" aria-label="System" /> },
      ]}
    />
  );
}

function AppSidebar() {
  const isAdmin = useCan("admin");
  const path = useLocation({ select: (l) => l.pathname });
  const { isMobile, setOpenMobile } = useSidebar();
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip="Coach Potato">
              <Link to="/">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-teal-700 text-white">
                  <Zap className="size-4" />
                </span>
                <span className="grid leading-tight">
                  <span className="font-semibold">Coach Potato</span>
                  <span className="text-muted-foreground text-xs">Energy analytics</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Main">
          {NAV_GROUPS.map((g) => {
            const items = g.items.filter((i) => !i.admin || isAdmin);
            if (!items.length) return null;
            return (
              <SidebarGroup key={g.label}>
                <SidebarGroupLabel>{g.label}</SidebarGroupLabel>
                <SidebarMenu>
                  {items.map((i) => (
                    <SidebarMenuItem key={i.to}>
                      <SidebarMenuButton asChild isActive={isActive(i, path)} tooltip={i.label}>
                        <Link
                          to={i.to}
                          aria-current={isActive(i, path) ? "page" : undefined}
                          onClick={() => isMobile && setOpenMobile(false)}
                        >
                          <i.icon />
                          <span>{i.label}</span>
                        </Link>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            );
          })}
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <VersionLabel />
        <p className="text-muted-foreground px-2 text-xs group-data-[collapsible=icon]:hidden">
          Collapse with Ctrl/⌘ B
        </p>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function UserMenu({ onSignOut }: { onSignOut: () => void }) {
  const me = useQuery(q.me());
  const user = me.data?.user;
  const initials = (user?.username ?? "?").slice(0, 2).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-2 px-1.5" aria-label="User menu">
          <span className="bg-muted grid size-7 place-items-center rounded-full text-xs font-semibold">
            {initials}
          </span>
          <span className="hidden md:inline">{user?.username}</span>
          <ChevronsUpDown className="text-muted-foreground hidden md:inline" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="font-normal">
          <span className="block font-medium">{user?.username}</span>
          <span className="text-muted-foreground text-xs">Role: {user?.role}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/account">
            <UserRound /> Your account
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Where a page's own top-bar controls (a date range) render; see `TopBarActions`. */
const TopBarSlot = createContext<HTMLElement | null>(null);

/** Renders its children in the top bar, left of the data layer, while the page is shown. */
export function TopBarActions({ children }: { children: ReactNode }) {
  const el = useContext(TopBarSlot);
  return el ? createPortal(children, el) : null;
}

function TopBar({
  onSignOut,
  slotRef,
}: {
  onSignOut: () => void;
  slotRef: (el: HTMLDivElement | null) => void;
}) {
  const path = useLocation({ select: (l) => l.pathname });
  const page = currentPage(path);
  return (
    <header className="bg-background/95 sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b px-3 backdrop-blur md:px-4">
      <SidebarTrigger aria-label="Toggle sidebar" />
      <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
      {/* On a phone the page's own heading says where you are; the bar keeps its controls. */}
      <Breadcrumb className="hidden min-w-0 sm:block">
        <BreadcrumbList className="flex-nowrap">
          {page ? (
            <>
              {page.group !== page.item.label ? (
                <>
                  <BreadcrumbItem className="hidden whitespace-nowrap lg:inline-flex">
                    {page.group}
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className="hidden lg:block" />
                </>
              ) : null}
              <BreadcrumbItem>
                <BreadcrumbPage className="truncate whitespace-nowrap">
                  {page.item.label}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </>
          ) : null}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="ml-auto flex items-center gap-2">
        <div ref={slotRef} className="flex items-center empty:hidden" />
        <LayerSelect />
        <ThemeToggle />
        <UserMenu onSignOut={onSignOut} />
      </div>
    </header>
  );
}

export function AppLayout() {
  const navigate = useNavigate();
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  async function signOut() {
    await api.post("/api/auth/logout");
    setCsrf(null);
    queryClient.clear();
    await navigate({ to: "/login" });
  }
  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <TopBar onSignOut={() => void signOut()} slotRef={setSlot} />
        <div className="mx-auto w-full max-w-7xl px-4 py-6 md:px-6">
          <TopBarSlot.Provider value={slot}>
            <Outlet />
          </TopBarSlot.Provider>
        </div>
      </SidebarInset>
      <Toaster richColors position="bottom-right" />
      <ImportWatcher />
    </SidebarProvider>
  );
}

export function PageHeader({
  title,
  description,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? (
          <p className="text-muted-foreground mt-1 max-w-3xl text-sm">{description}</p>
        ) : null}
      </div>
      {children}
    </div>
  );
}
