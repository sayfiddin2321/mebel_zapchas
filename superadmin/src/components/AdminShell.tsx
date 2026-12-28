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
  LogOut,
  DatabaseBackup,
} from "lucide-react";
import { API_BASE, clearAuthSession, getToken } from "@/lib/api";

const NAV_ITEMS = [
  { href: "/", label: "Bosh sahifa", icon: LayoutDashboard },
  { href: "/shops", label: "Do'konlar", icon: Store },
  { href: "/plans", label: "Tariflar va to'lovlar", icon: CreditCard },
  { href: "/sms", label: "SMS tarixi", icon: MessageSquare },
  { href: "/releases", label: "APK versiyalar", icon: Smartphone },
];

export default function AdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [backupLoading, setBackupLoading] = useState(false);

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
      const res = await fetch(`${API_BASE}/shops/backup/`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Zaxira nusxa olishda xatolik");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `mebelpos_backup_${new Date().toISOString().slice(0, 10)}.json`;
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

  return (
    <div className="min-h-screen flex bg-slate-50">
      <aside className="w-64 bg-slate-900 text-slate-100 flex flex-col shrink-0">
        <div className="p-5 border-b border-slate-800">
          <div className="text-xl font-bold tracking-tight text-white">MebelPOS</div>
          <div className="text-xs text-slate-400 mt-0.5">Super Admin Panel</div>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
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
      </aside>
      <main className="flex-1 p-6 md:p-8 overflow-y-auto">{children}</main>
    </div>
  );
}
