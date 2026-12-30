import * as React from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import {
  Award,
  BellRing,
  BookOpen,
  CalendarCheck2,
  CalendarDays,
  CheckSquare,
  ChevronRight,
  ClipboardList,
  Code2,
  FileBarChart2,
  GraduationCap,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
  TrendingUp,
  Trophy,
  UserCircle2,
  Users,
  X,
} from "lucide-react";
import { BrandLogo } from "@/components/common/BrandLogo";
import { ThemeToggle } from "@/components/common/ThemeToggle";
import { NotificationsMenu } from "@/components/layout/NotificationsMenu";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useMockAuth } from "@/context/MockAuthContext";
import type { UserRole } from "@/types/sgi";
import { cn } from "@/lib/utils";

interface NavItem {
  label: string;
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  imageIcon?: string;
  keywords?: string;
}

const NAV_BY_ROLE: Record<UserRole, { label: string; homePath: string; items: NavItem[] }> = {
  student: {
    label: "Student Portal",
    homePath: "/dashboard",
    items: [
      { label: "Dashboard", to: "/dashboard", icon: LayoutDashboard, keywords: "home overview" },
      {
        label: "Academics",
        to: "/academics",
        icon: BookOpen,
        imageIcon: "/assets/branding/sgi_icon.png",
        keywords: "semester cat marks gpa cgpa approvals verify final ca sgi",
      },
      { label: "SGI Growth", to: "/sgi-growth", icon: TrendingUp, keywords: "score history pillars" },
      { label: "Attendance", to: "/attendance", icon: CalendarCheck2, keywords: "od timetable h1 h5" },
      { label: "Coding Profiles", to: "/achievements", icon: Trophy, keywords: "coding profiles leetcode hackerrank github" },
      { label: "SAP Activity Points", to: "/sap", icon: Award, keywords: "sap pacc activity points kec" },
      {
        label: "LEAP Placement",
        to: "/leap",
        icon: Award,
        imageIcon: "/assets/branding/LEAP.png",
        keywords: "pacc training mock tests",
      },
      { label: "Calendar", to: "/calendar", icon: CalendarDays, keywords: "events holidays exams" },
      { label: "Reports & Print", to: "/reports", icon: FileBarChart2, keywords: "print pdf transcript" },
      { label: "Verify Report", to: "/verify-report", icon: ShieldCheck, keywords: "verify qr pdf authenticity marks" },
      { label: "Notifications", to: "/notifications", icon: BellRing, keywords: "announcements alerts" },
      { label: "About & Support", to: "/about", icon: HelpCircle, keywords: "about contact sgi guide" },
      { label: "My Profile", to: "/profile", icon: UserCircle2, keywords: "password photo signature" },
    ],
  },
  mentor: {
    label: "Mentor Portal",
    homePath: "/mentor/dashboard",
    items: [
      { label: "Mentor Dashboard", to: "/mentor/dashboard", icon: LayoutDashboard, keywords: "home overview students" },
      { label: "Approvals Queue", to: "/mentor/approvals", icon: CheckSquare, keywords: "verify cat ca sgi credits" },
      { label: "Verify Documents", to: "/mentor/verify", icon: ShieldCheck, keywords: "verify qr pdf authenticity seal" },
      { label: "Assigned Students", to: "/mentor/students", icon: Users, keywords: "cohort semesters drilldown" },
      { label: "Attendance & OD", to: "/mentor/attendance", icon: CalendarCheck2, keywords: "batch timetable h1 h5 od" },
      { label: "Coding Profiles", to: "/mentor/coding-profiles", icon: Code2, keywords: "coding profiles leetcode hackerrank github" },
      { label: "SAP Approvals", to: "/mentor/sap", icon: Trophy, keywords: "sap activity points pacc review" },
      {
        label: "LEAP Management",
        to: "/mentor/leap",
        icon: Award,
        imageIcon: "/assets/branding/LEAP.png",
        keywords: "pacc applications tests training",
      },
      { label: "Academic Calendar", to: "/mentor/calendar", icon: CalendarDays, keywords: "schedule events" },
      { label: "Announcements", to: "/mentor/announcements", icon: Megaphone, keywords: "broadcast notices" },
      { label: "Profile & Support", to: "/mentor/profile", icon: UserCircle2, keywords: "about contact password" },
    ],
  },
  admin: {
    label: "Admin Portal",
    homePath: "/admin/dashboard",
    items: [
      { label: "Admin Overview", to: "/admin/dashboard", icon: LayoutDashboard, keywords: "institution stats summary" },
      { label: "Users & Mentors", to: "/admin/users", icon: Users, keywords: "students mentors batches roles" },
      { label: "Academics & Rules", to: "/admin/academics", icon: GraduationCap, keywords: "semesters weights grading" },
      { label: "Attendance Lifecycle", to: "/admin/attendance", icon: CalendarCheck2, keywords: "close reopen semester lock" },
      { label: "Coding Profiles", to: "/admin/coding-profiles", icon: Code2, keywords: "coding profiles leetcode hackerrank github sync" },
      { label: "SAP Governance", to: "/admin/sap", icon: Trophy, keywords: "sap activity points finalize pacc rules" },
      { label: "LEAP Governance", to: "/admin/leap", icon: Award, keywords: "pacc placement oversight" },
      { label: "Announcements", to: "/admin/announcements", icon: Megaphone, keywords: "institutional broadcast notices" },
      { label: "Institutional Reports", to: "/admin/reports", icon: FileBarChart2, keywords: "audit export batch" },
      { label: "Document Verification", to: "/admin/verify", icon: ShieldCheck, keywords: "verify qr pdf revoke registry" },
      { label: "Audit Logs", to: "/admin/audit-logs", icon: ClipboardList, keywords: "activity history audit logs" },
      { label: "System Settings", to: "/admin/settings", icon: Settings, keywords: "security auth permissions" },
      { label: "Admin Profile", to: "/admin/profile", icon: UserCircle2, keywords: "account password profile" },
    ],
  },
};

export interface BreadcrumbItem {
  label: string;
  to?: string;
}

interface AppShellProps {
  portal?: UserRole;
  title: string;
  subtitle?: string;
  breadcrumbs?: BreadcrumbItem[];
  children: React.ReactNode;
}

const SIDEBAR_COLLAPSED_KEY = "sgi-sidebar-collapsed";

export function AppShell({
  portal,
  title,
  subtitle,
  breadcrumbs,
  children,
}: AppShellProps) {
  const { session, signOutMock } = useMockAuth();
  const activePortal: UserRole = portal ?? session?.role ?? "student";
  const navSpec = NAV_BY_ROLE[activePortal];

  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
  });

  React.useEffect(() => {
    document.documentElement.setAttribute("data-portal", activePortal);
  }, [activePortal]);

  React.useEffect(() => {
    window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
  }, [collapsed]);

  const handleSignOut = () => {
    const loginPath = session?.role === "admin" ? "/admin/login" : "/login";
    signOutMock();
    navigate(loginPath);
  };

  const displayName = session?.name ?? "SGI User";
  const displayIdentifier = session?.identifier ?? "";

  const initials =
    displayName
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join("")
      .toUpperCase() || "SG";

  const effectiveBreadcrumbs: BreadcrumbItem[] = breadcrumbs ?? [
    { label: navSpec.label, to: navSpec.homePath },
    ...(title !== navSpec.label ? [{ label: title }] : []),
  ];

  const profileTarget =
    activePortal === "mentor"
      ? "/mentor/profile"
      : activePortal === "admin"
        ? "/admin/profile"
        : "/profile";

  const verifyTarget =
    activePortal === "mentor"
      ? "/mentor/verify"
      : activePortal === "admin"
        ? "/admin/verify"
        : "/verify-report";

  const renderNavLinks = (isCollapsed: boolean, onNavigate?: () => void) => (
    <nav className="flex flex-1 flex-col gap-1 px-2.5 py-3" aria-label={`${navSpec.label} navigation`}>
      {!isCollapsed && (
        <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {navSpec.label}
        </div>
      )}
      {navSpec.items.map((item) => {
        const Icon = item.icon;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            onClick={onNavigate}
            title={isCollapsed ? item.label : undefined}
            className={({ isActive }) =>
              cn(
                "flex items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                isCollapsed ? "justify-center px-2" : "gap-2.5",
                isActive
                  ? "bg-primary/12 text-primary shadow-2xs ring-1 ring-primary/20"
                  : "text-muted-foreground hover:bg-secondary hover:text-foreground"
              )
            }
          >
            {item.imageIcon ? (
              <img
                src={item.imageIcon}
                alt=""
                className="h-4 w-5 shrink-0 rounded-xs bg-white object-contain"
              />
            ) : (
              <Icon className="h-4 w-4 shrink-0" />
            )}
            {!isCollapsed && <span className="truncate">{item.label}</span>}
          </NavLink>
        );
      })}
    </nav>
  );

  return (
    <div data-portal={activePortal} className="flex min-h-screen bg-background text-foreground">
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={cn(
          "sticky top-0 hidden h-screen shrink-0 flex-col border-r border-border bg-card transition-[width] duration-200 lg:flex print:hidden",
          collapsed ? "w-[74px]" : "w-64"
        )}
      >
        <div
          className="h-1 w-full"
          style={{
            background:
              "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--primary))",
          }}
        />
        <div
          className={cn(
            "flex h-15 items-center border-b border-border",
            collapsed ? "justify-center px-2" : "justify-between px-4"
          )}
        >
          <NavLink to={navSpec.homePath} className="no-underline">
            <BrandLogo compact={collapsed} />
          </NavLink>
          {!collapsed && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
            >
              <PanelLeftClose className="h-4 w-4" />
            </Button>
          )}
        </div>

        <div className="flex flex-1 flex-col justify-between overflow-y-auto">
          <div>
            {collapsed && (
              <div className="flex justify-center pt-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground"
                  onClick={() => setCollapsed(false)}
                  aria-label="Expand sidebar"
                  title="Expand sidebar"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </Button>
              </div>
            )}
            {renderNavLinks(collapsed)}
          </div>

          <div className="border-t border-border p-3">
            {collapsed ? (
              <div className="flex flex-col items-center gap-2">
                <NavLink
                  to={profileTarget}
                  title={`${displayName} (${displayIdentifier})`}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
                >
                  {initials}
                </NavLink>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-destructive"
                  onClick={handleSignOut}
                  aria-label="Sign out"
                >
                  <LogOut className="h-4 w-4" />
                </Button>
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <NavLink
                  to={profileTarget}
                  className="flex items-center gap-2.5 rounded-md transition-opacity hover:opacity-85"
                >
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                    {initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-foreground">
                      {displayName}
                    </p>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {displayIdentifier}
                    </p>
                  </div>
                </NavLink>
                <Separator className="my-2.5" />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start text-xs text-muted-foreground hover:text-destructive"
                  onClick={handleSignOut}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Sign out
                </Button>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-border bg-card shadow-xl">
            <div
              className="h-1 w-full"
              style={{
                background:
                  "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--primary))",
              }}
            />
            <div className="flex h-16 items-center justify-between border-b border-border px-5">
              <BrandLogo />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto">
              {renderNavLinks(false, () => setMobileOpen(false))}
            </div>
            <div className="border-t border-border p-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full justify-center"
                onClick={handleSignOut}
              >
                <LogOut className="h-3.5 w-3.5" />
                Sign out
              </Button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div
          className="h-1 w-full lg:hidden print:hidden"
          style={{
            background:
              "linear-gradient(90deg, var(--portal-bg-start), var(--portal-bg-mid), var(--primary))",
          }}
        />
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-border bg-card/90 px-4 backdrop-blur-md sm:px-6 lg:px-8 print:hidden">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="shrink-0 lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <NavLink to={navSpec.homePath} className="shrink-0 lg:hidden">
              <BrandLogo compact />
            </NavLink>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate font-display text-base font-bold text-foreground sm:text-lg">
                  {title}
                </h1>
                <Badge variant="outline" className="hidden font-mono text-[10px] uppercase sm:inline-flex">
                  {activePortal}
                </Badge>
              </div>
              {subtitle && (
                <p className="hidden truncate text-xs text-muted-foreground sm:block">
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <NavLink
              to={verifyTarget}
              className={({ isActive }) =>
                cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                  isActive
                    ? "border-primary/40 bg-primary/12 text-primary"
                    : "border-border bg-background text-foreground hover:bg-secondary"
                )
              }
              title="Open Document Verification"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-primary" />
              <span className="hidden sm:inline">Verify</span>
            </NavLink>
            <NotificationsMenu />
            <ThemeToggle />
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 lg:px-8">
          {effectiveBreadcrumbs.length > 0 && (
            <nav
              aria-label="Breadcrumb"
              className="mb-4 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground print:hidden"
            >
              <Link to={navSpec.homePath} className="font-medium hover:text-foreground">
                SGI
              </Link>
              {effectiveBreadcrumbs.map((crumb, index) => (
                <React.Fragment key={`${crumb.label}-${index}`}>
                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/60" />
                  {crumb.to ? (
                    <Link to={crumb.to} className="hover:text-foreground">
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="font-medium text-foreground">{crumb.label}</span>
                  )}
                </React.Fragment>
              ))}
            </nav>
          )}

          {children}
        </main>

        <footer className="border-t border-border bg-card/50 px-4 py-3 text-center text-xs text-muted-foreground sm:px-6 lg:px-8 print:hidden">
          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
            <span>
              &copy; {new Date().getFullYear()}{" "}
              <strong className="font-semibold text-foreground">TH GROUPS</strong> &middot;
              Student Growth Index (SGI) V2.2.2
            </span>
            <Link to="/legal" className="text-xs underline-offset-4 hover:text-foreground hover:underline">
              Legal &amp; Copyright
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}
