"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  LayoutDashboard,
  Store,
  CreditCard,
  MessageSquare,
  Smartphone,
  Barcode,
  Sparkles,
  Send,
  LogOut,
  DatabaseBackup,
  Menu,
  X,
} from "lucide-react";
import { clearAuthSession, getApiBase, getToken } from "@/lib/api";

const NAV_ITEMS = [
  { href: "/", label: "Bosh sahifa", icon: LayoutDashboard },
  { href: "/shops", label: "Do'konlar", icon: Store },
  { href: "/catalog", label: "Shtrix-kod bazasi", icon: Barcode },
  { href: "/ai-keys", label: "AI API Kalitlar", icon: Sparkles },
  { href: "/telegram", label: "Telegram Bot", icon: Send },
  { href: "/plans", label: "Tariflar va to'lovlar", icon: CreditCard },
  { href: "/sms", label: "SMS tarixi", icon: MessageSquare },
  { href: "/releases", label: "APK versiyalar", icon: Smartphone },
];

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [backupLoading, setBackupLoading] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      router.replace("/login");
    } else {
      setReady(true);
    }
  }, [router]);

  async function handleBackup() {
    setBackupLoading(true);
    try {
      const token = getToken();
      const res = await fetch(`${getApiBase()}/shops/backup/`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Zaxira nusxa olishda xatolik");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `savdopos_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBackupLoading(false);
    }
  }

  function handleLogout() {
    clearAuthSession();
    router.replace("/login");
  }

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center text-slate-500">
        Yuklanmoqda...
      </div>
    );
  }

  const navContent = (
    <>
      <div className="p-5 border-b border-slate-800 flex items-center justify-between">
        <div>
          <div className="text-xl font-bold tracking-tight text-white">SavdoPOS</div>
          <div className="text-xs text-slate-400 mt-0.5">Super Admin Panel</div>
        </div>
        <button
          onClick={() => setMobileNavOpen(false)}
          className="md:hidden p-1.5 rounded-lg text-slate-400 hover:text-white"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
      <nav className="flex-1 p-3 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileNavOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition ${
                active
                  ? "bg-blue-600 text-white"
                  : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              <Icon className="w-4 h-4" />
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div className="p-3 border-t border-slate-800 space-y-2">
        <button
          onClick={handleBackup}
          disabled={backupLoading}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 transition"
        >
          <DatabaseBackup className="w-4 h-4" />
          {backupLoading ? "Yuklanmoqda..." : "Zaxira nusxa (Backup)"}
        </button>
        <button
          onClick={handleLogout}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-rose-300 hover:bg-rose-950/50 transition"
        >
          <LogOut className="w-4 h-4" />
          Chiqish
        </button>
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-slate-50">
      {/* Mobile Header */}
      <header className="md:hidden bg-slate-900 text-white px-4 py-3 flex items-center justify-between sticky top-0 z-30">
        <div>
          <div className="font-bold text-base leading-tight">SavdoPOS</div>
          <div className="text-[11px] text-slate-400">Super Admin</div>
        </div>
        <button
          onClick={() => setMobileNavOpen(true)}
          className="p-2 rounded-lg bg-slate-800 text-white"
          aria-label="Menyu"
        >
          <Menu className="w-5 h-5" />
        </button>
      </header>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="w-64 bg-slate-900 text-slate-100 flex flex-col shadow-2xl">
            {navContent}
          </div>
          <div className="flex-1 bg-slate-950/60" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className="hidden md:flex w-64 bg-slate-900 text-slate-100 flex-col shrink-0">
        {navContent}
      </aside>

      <main className="flex-1 p-4 md:p-8 overflow-y-auto">{children}</main>
    </div>
  );
}
