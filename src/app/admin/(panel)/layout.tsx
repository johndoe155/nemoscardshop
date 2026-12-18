import type { ReactNode } from "react";
import Link from "next/link";
import { requireAdminPage } from "@/lib/auth/requireAdminPage";
import { ConfirmProvider } from "@/components/picker/ConfirmProvider";
import { ToastProvider } from "@/components/admin/ToastProvider";

const NAV_ITEMS = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/orders", label: "Orders" },
  { href: "/admin/partnerships", label: "Partnerships" },
  { href: "/admin/messages", label: "Messages" },
  { href: "/admin/subscribers", label: "Subscribers" },
  { href: "/admin/gallery", label: "Gallery" },
  { href: "/admin/content", label: "Content" },
  { href: "/admin/inventory", label: "Inventory" },
  { href: "/admin/outbox", label: "Outbox" },
  { href: "/admin/audit", label: "Audit", ownerOnly: true },
  { href: "/admin/settings", label: "Settings" },
];

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await requireAdminPage();
  const navItems = NAV_ITEMS.filter((item) => !item.ownerOnly || session.admin.role === "owner");

  return (
    <div className="min-h-screen bg-[#080808] text-[#F5F3EF]">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 bg-[#0C0C0C]/90 backdrop-blur-md border-b border-[#1A1A1A]">
        <div className="max-w-[1700px] mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-6">
            <Link href="/admin" className="flex items-center gap-2">
              <span className="font-display font-black tracking-tight text-[18px] uppercase">
                Nemo<span className="text-[#FF4D00]">HQ</span>
              </span>
              <span className="font-mono text-[9px] px-1.5 py-0.5 bg-[#FF4D00]/10 border border-[#FF4D00]/30 text-[#FF4D00]">
                ADMIN
              </span>
            </Link>

            <nav className="hidden md:flex items-center gap-1 font-mono text-[11px] uppercase tracking-wider">
              {navItems.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  className="px-3 py-1.5 rounded hover:bg-[#1A1A1A] text-[#F5F3EF]/70 hover:text-white transition-colors"
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-4 font-mono text-[11px]">
            <span className="text-[#F5F3EF]/40 hidden sm:inline">{session.admin.email}</span>
            {/* A plain HTML form POST navigates to the response body. `/api/auth/logout` answers JSON
                for fetch() callers, so the form asks for the redirect flavour explicitly
                (`?redirect=/admin/login`) instead of printing `{"ok":true}` on a blank page. */}
            <form action="/api/auth/logout?redirect=/admin/login" method="POST">
              <button
                type="submit"
                className="px-3 py-1.5 bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]/70 hover:text-white hover:border-[#FF4D00]/50 transition-colors"
              >
                Sign Out
              </button>
            </form>
          </div>
        </div>
        <nav className="md:hidden flex items-center gap-1 overflow-x-auto px-4 pb-3 font-mono text-[11px] uppercase tracking-wider">
          {navItems.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="shrink-0 px-3 py-1.5 rounded bg-[#141414] border border-[#2A2A2A] text-[#F5F3EF]/70 hover:text-white"
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </header>

      {/* Main Content */}
      <main className="max-w-[1700px] mx-auto px-6 py-8">
        <ToastProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </ToastProvider>
      </main>
    </div>
  );
}
