import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  BookOpen,
  Download,
  Gauge,
  HeartPulse,
  House,
  LogOut,
  Monitor,
  Moon,
  Receipt,
  ScrollText,
  Settings,
  SlidersHorizontal,
  Sun,
  Upload,
  UserRound,
  Users,
  Zap,
} from "lucide-react";
import { Toaster } from "sonner";
import { InfoTip } from "@/components/info-tip";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/toggle-group";
import { api, setCsrf } from "@/lib/api";
import { LAYER_INFO, LAYERS, type Layer, setLayer, useLayer } from "@/lib/layer";
import { q, queryClient } from "@/lib/queries";
import { useCan } from "@/lib/role";
import { useTheme } from "@/lib/theme";

const NAV = [
  { to: "/", label: "Dashboard", icon: Gauge },
  { to: "/usage", label: "Usage", icon: Activity },
  { to: "/costs", label: "Costs & Plans", icon: Receipt },
  { to: "/coach", label: "Coach house", icon: House },
  { to: "/health", label: "Data Health", icon: HeartPulse },
  { to: "/adjustments", label: "Adjustments", icon: SlidersHorizontal },
  { to: "/imports", label: "Imports", icon: Upload },
  { to: "/guide", label: "Hydro One data", icon: Download },
  { to: "/glossary", label: "Glossary", icon: BookOpen },
  { to: "/settings", label: "Settings", icon: Settings },
  { to: "/users", label: "Users", icon: Users, admin: true },
  { to: "/activity", label: "Activity", icon: ScrollText, admin: true },
] as const;

/** The global data layer; every chart and total follows it (Data Health excepted). */
export function LayerSelect() {
  const layer = useLayer();
  return (
    <span className="flex items-center gap-1.5 text-xs">
      <label className="flex items-center gap-1.5">
        <span className="text-muted-foreground hidden sm:inline">Data</span>
        <select
          aria-label="Data layer"
          value={layer}
          onChange={(e) => setLayer(e.target.value as Layer)}
          className="bg-muted h-7 rounded-md border-0 px-2 text-xs font-medium focus-visible:ring-[3px] focus-visible:ring-ring/50 outline-none"
        >
          {LAYERS.map((l) => (
            <option key={l} value={l}>
              {LAYER_INFO[l].label}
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

export function AppLayout() {
  const me = useQuery(q.me());
  const isAdmin = useCan("admin");
  const navigate = useNavigate();
  async function signOut() {
    await api.post("/api/auth/logout");
    setCsrf(null);
    queryClient.clear();
    await navigate({ to: "/login" });
  }
  return (
    <div className="min-h-dvh">
      <header className="bg-card/95 sticky top-0 z-40 border-b backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
          <Link to="/" className="flex items-center gap-2 font-semibold">
            <span className="grid size-7 place-items-center rounded-md bg-teal-700 text-white">
              <Zap className="size-4" />
            </span>
            <span className="sr-only sm:not-sr-only">Coach Potato</span>
          </Link>
          <nav
            aria-label="Main"
            className="order-last -mx-1 flex w-full justify-between gap-0.5 overflow-x-auto px-1 sm:justify-start md:flex-wrap md:overflow-visible"
          >
            {NAV.filter((n) => !("admin" in n) || isAdmin).map(({ to, label, icon: Icon }) => (
              <Link
                key={to}
                to={to}
                activeOptions={{ exact: to === "/" }}
                className="text-muted-foreground hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium whitespace-nowrap"
              >
                <Icon className="size-4" />
                <span className="hidden md:inline">{label}</span>
                <span className="sr-only md:hidden">{label}</span>
              </Link>
            ))}
          </nav>
          <span className="ml-auto flex items-center gap-2">
            <LayerSelect />
            <ThemeToggle />
          </span>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/account" title="Your account">
              <UserRound />
              <span className="hidden md:inline">{me.data?.user.username}</span>
              <span className="sr-only md:hidden">Your account</span>
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={signOut}
            title={`Signed in as ${me.data?.user.username ?? ""}`}
          >
            <LogOut />
            <span className="hidden md:inline">Sign out</span>
          </Button>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6">
        <Outlet />
      </main>
      <Toaster richColors position="bottom-right" />
    </div>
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
