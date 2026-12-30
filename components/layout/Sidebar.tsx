"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { useEffect } from "react";
import {
  LayoutDashboard,
  Package,
  QrCode,
  Boxes,
  Search,
  ScanLine,
  FileText,
  Settings,
  HelpCircle,
  ChevronLeft,
  ChevronRight,
  TreeDeciduous,
  Users,
  CreditCard,
  Smartphone,
  Printer,
  Globe2,
  Network,
  Cpu,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { getPhase44DashboardLinks, PHASE44_DASHBOARD_LINKS } from "@/lib/phase44/dashboard-navigation";
import { canSeeIntegrationHub } from "@/lib/integrations/dashboardNavigation";

const MENU = [
  { label: "Dashboard", path: "/dashboard", icon: LayoutDashboard },
  { label: "SKU Master", path: "/dashboard/sku", icon: Package },
  { label: "Code Generation", path: "/dashboard/code-generation", icon: QrCode },
  { label: "Physical Aggregation", path: "/dashboard/code-generation/aggregation", icon: Boxes },
  { label: "Shipments", path: "/dashboard/shipments", icon: Package },
  { label: "Offline Pack-Line", path: "/offline-pack-line", icon: ScanLine },
  { label: "Trace Hierarchy", path: "/dashboard/search", icon: Boxes },
  { label: "Plant Management", path: "/dashboard/plants", icon: TreeDeciduous },
  { label: "Seat Management", path: "/dashboard/seats", icon: Users },
  { label: "Subscription", path: "/dashboard/subscription", icon: CreditCard },
  { label: "Add-ons", path: "/dashboard/add-ons", icon: CreditCard },
  { label: "Handsets", path: "/dashboard/handsets", icon: Smartphone },
  { label: "Scan Logs", path: "/dashboard/scans", icon: ScanLine },
  { label: "Regulatory Submissions", path: "/dashboard/reports/regulatory-submissions", icon: Globe2 },
  { label: "Integration Hub", path: "/dashboard/integrations", icon: Network },
  { ...PHASE44_DASHBOARD_LINKS[0], icon: FileText },
  { label: "Kenya / TrustTags Exchange", path: "/dashboard/kenya-trusttags", icon: Globe2 },
  { label: "Print Center", path: "/dashboard/operations/print-center", icon: Printer },
  { label: "Hardware Integration", path: "/dashboard/hardware", icon: Cpu },
  { ...PHASE44_DASHBOARD_LINKS[1], icon: FileText },
  { label: "Help & Support", path: "/dashboard/help", icon: HelpCircle },
  { label: "Settings", path: "/dashboard/settings", icon: Settings },
];

export default function Sidebar() {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [permissions, setPermissions] = useState<string[] | null>(null);
  const [role, setRole] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/user/permissions/context', { cache: 'no-store' })
      .then((response) => response.json())
      .then((body) => { if (active && Array.isArray(body?.permissions)) { setPermissions(body.permissions); setRole(typeof body?.role === 'string' ? body.role : null); } })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  return (
    <aside
      className={cn(
        "flex flex-col border-r border-[#0F5D5E] bg-[#083B3C] text-[#D7EAEA] transition-all duration-300",
        collapsed ? "w-16" : "w-64"
      )}
    >
      {/* Brand */}
      <div className="flex h-16 items-center justify-between border-b border-[#0F5D5E] px-4">
        {!collapsed && (
          <Link href="/" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 text-lg font-semibold hover:opacity-80 transition">
            <Image src="/logo.png" alt="RxTrace" width={32} height={32} />
            <div>
              <span className="block text-white">RxTrace</span>
              <span className="block text-[10px] uppercase tracking-[0.2em] text-[#F7C35F]">Be Original</span>
            </div>
          </Link>
        )}
        {collapsed && (
          <Link href="/" target="_blank" rel="noopener noreferrer" className="flex items-center justify-center w-full">
            <Image src="/logo.png" alt="RxTrace" width={32} height={32} />
          </Link>
        )}
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="rounded-md p-1.5 text-[#9FC2C4] transition hover:bg-[#0F5D5E] hover:text-white"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-2 py-4 space-y-1 overflow-y-auto">
        {MENU.filter((item) => {
          const isPhase44Link = PHASE44_DASHBOARD_LINKS.some((link) => link.path === item.path);
          const isIntegrationHub = item.path === "/dashboard/integrations";
          const isHardware = item.path === "/dashboard/hardware";
          if (isIntegrationHub) return canSeeIntegrationHub(role);
          if (isHardware) return Boolean(permissions?.some((permission) => ["print.execute", "print.manage", "audit.view"].includes(permission)));
          return !isPhase44Link || getPhase44DashboardLinks(permissions).some((link) => link.path === item.path);
        }).map((item) => {
          const active = pathname === item.path || pathname?.startsWith(item.path + "/");
          const Icon = item.icon;
          return (
            <Link
              key={item.label}
              href={item.path}
              className={cn(
                "flex items-center gap-3 rounded-md px-3 py-2.5 text-sm transition-colors",
                collapsed ? "justify-center" : "",
                active
                  ? "bg-[#0F5D5E] font-medium text-white"
                  : "text-[#C7DFE0] hover:bg-[#0D4748] hover:text-white"
              )}
              title={collapsed ? item.label : undefined}
            >
              <Icon className="w-5 h-5 shrink-0" />
              {!collapsed && <span>{item.label}</span>}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
