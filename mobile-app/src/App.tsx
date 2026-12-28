import { useCallback, useEffect, useState } from "react";
import { Grid, Home, Package, RefreshCw, ShoppingCart, TriangleAlert, Wallet, Wifi, WifiOff } from "lucide-react";
import { db } from "./lib/db";
import { api, APP_VERSION_CODE, SESSION_EXPIRED_EVENT } from "./lib/api";
import { can, getSavedUser, getShopMeta, isSessionActive, logoutMobile, syncWithServer, type AuthUser } from "./lib/sync";
import { useLenisSmoothScroll } from "./lib/motion";
import { toast, Toaster, toastError } from "./components/ui";
import LoginScreen from "./screens/LoginScreen";
import DashboardScreen from "./screens/DashboardScreen";
import PosScreen from "./screens/PosScreen";
import InventoryScreen from "./screens/InventoryScreen";
import NasiyaScreen from "./screens/NasiyaScreen";
import MoreScreen from "./screens/MoreScreen";
import SalesScreen from "./screens/SalesScreen";
import { CashScreen, QueueScreen, ShiftScreen } from "./screens/CashScreens";
import { CustomersScreen, ReportsScreen, SettingsScreen, StaffScreen, SuppliersScreen } from "./screens/ManageScreens";

type TabId = "dashboard" | "pos" | "inventory" | "nasiya" | "more";
export type Page = "sales" | "shift" | "cash" | "customers" | "suppliers" | "reports" | "staff" | "settings" | "queue";

const SYNC_INTERVAL_MS = 60_000;

interface Release {
  version_name: string;
  version_code: number;
  changelog: string;
  force_update: boolean;
  resolved_download_url: string;
}

export default function App() {
  useLenisSmoothScroll();

  const [user, setUser] = useState<AuthUser | null>(() => (isSessionActive() ? getSavedUser() : null));
  const [expired, setExpired] = useState(() => Boolean(getSavedUser()) && !isSessionActive());
  const [tab, setTab] = useState<TabId>("dashboard");
  const [page, setPage] = useState<Page | null>(null);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [counts, setCounts] = useState({ pending: 0, failed: 0 });
  const [refreshTick, setRefreshTick] = useState(0);
  const [release, setRelease] = useState<Release | null>(null);

  const refreshCounts = useCallback(async () => {
    const [pending, failed] = await Promise.all([
      db.sync_queue.where("status").equals("PENDING").count(),
      db.sync_queue.where("status").equals("FAILED").count(),
    ]);
    setCounts({ pending, failed });
  }, []);

  const triggerSync = useCallback(
    async ({ full = false, manual = false } = {}) => {
      if (!navigator.onLine) {
        if (manual) toast("Internet yo'q. Ma'lumotlar telefonda saqlangan.", true);
        return refreshCounts();
      }
      setSyncing(true);
      try {
        const { changed } = await syncWithServer(full);
        if (changed) setRefreshTick((t) => t + 1);
        if (isSessionActive()) setUser((prev) => {
          const fresh = getSavedUser();
          return JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh;
        });
        if (manual) toast("Sinxronlandi");
      } catch (err) {
        // Offline ishlash davom etadi; fon sinxroni xatosi foydalanuvchini bezovta qilmaydi
        if (manual) toastError(err);
      } finally {
        await refreshCounts();
        setSyncing(false);
      }
    },
    [refreshCounts]
  );

  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    void triggerSync();
    api<Release>("/shops/app/version/")
      .then((r) => r.version_code > APP_VERSION_CODE && setRelease(r))
      .catch(() => undefined);
    const tick = () => document.visibilityState === "visible" && void triggerSync();
    const timer = window.setInterval(tick, SYNC_INTERVAL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [userId, triggerSync]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void triggerSync();
    };
    const onOffline = () => setIsOnline(false);
    const onExpired = () => {
      setExpired(true);
      setUser(null);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
    };
  }, [triggerSync]);

  const handleDataChanged = useCallback(() => {
    setRefreshTick((t) => t + 1);
    void refreshCounts();
    void triggerSync();
  }, [refreshCounts, triggerSync]);

  async function handleLogout() {
    if (!window.confirm("Tizimdan chiqasizmi?")) return;
    await triggerSync();
    const left = await db.sync_queue.count();
    // Yuborilmagan savdolar jimgina o'chib ketmasligi kerak
    if (left > 0 && !window.confirm(`DIQQAT! ${left} ta amal (savdo, to'lov...) hali serverga yuborilmagan. Chiqsangiz ular BUTUNLAY O'CHADI. Baribir chiqasizmi?`)) return;
    await logoutMobile();
    setPage(null);
    setTab("dashboard");
    setExpired(false);
    setUser(null);
  }

  if (!user) {
    return (
      <>
        <Toaster />
        <LoginScreen
          expired={expired}
          onLoggedIn={(u) => {
            setExpired(false);
            setUser(u);
            setRefreshTick((t) => t + 1);
          }}
        />
      </>
    );
  }

  const open = (next: Page) => {
    setPage(next);
    window.scrollTo({ top: 0 });
  };
  const goTab = (next: TabId) => {
    setTab(next);
    setPage(null);
    window.scrollTo({ top: 0 });
  };
  const nav = [
    { id: "dashboard" as const, label: "Asosiy", icon: Home, show: true },
    { id: "pos" as const, label: "Savdo", icon: ShoppingCart, show: can(user, "can_sell") },
    { id: "inventory" as const, label: "Ombor", icon: Package, show: true },
    { id: "nasiya" as const, label: "Nasiya", icon: Wallet, show: can(user, "can_manage_nasiya") },
    { id: "more" as const, label: "Ko'proq", icon: Grid, show: true },
  ].filter((n) => n.show);
  const activeTab = nav.some((n) => n.id === tab) ? tab : "dashboard";
  const pageProps = { user, onBack: () => setPage(null), onDataChanged: handleDataChanged, refreshTick };
  const meta = getShopMeta();

  return (
    <div className="app-frame app-shell lg:pl-56">
      <Toaster />
      <header className="sticky top-0 z-20 glass-bar border-b border-slate-200/80 px-4 py-3 flex items-center justify-between">
        <div>
          <div className="text-base font-bold text-slate-900 leading-tight">{user.shop_name || "MebelPOS"}</div>
          <div className="flex items-center gap-1.5 text-[11px] mt-0.5">
            {isOnline ? <Wifi className="w-3 h-3 text-emerald-600" /> : <WifiOff className="w-3 h-3 text-amber-600" />}
            <span className={isOnline ? "text-slate-500" : "text-amber-700 font-semibold"}>
              {!isOnline ? `Offline rejim (saqlangan: ${counts.pending})` : counts.pending > 0 ? `Yuborilmoqda: ${counts.pending}` : "Online · Sinxronlangan"}
            </span>
          </div>
        </div>
        <button type="button" aria-label="Sinxronlash" onClick={() => triggerSync({ manual: true })} disabled={syncing} className="p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:scale-95 transition">
          <RefreshCw className={`w-4 h-4 text-slate-700 ${syncing ? "animate-spin" : ""}`} />
        </button>
      </header>

      {counts.failed > 0 && page !== "queue" && (
        <button type="button" onClick={() => open("queue")} className="w-full px-4 py-2.5 bg-rose-600 text-white text-xs font-semibold flex items-center gap-2">
          <TriangleAlert className="w-4 h-4" /> Server {counts.failed} ta amalni qabul qilmadi. Ko&apos;rish →
        </button>
      )}
      {meta?.subscription_expired && (
        <div className="px-4 py-2.5 bg-amber-500 text-white text-xs font-semibold">
          Obuna muddati tugagan. Ma&apos;lumotlarni ko&apos;rish mumkin, yangi amallar obuna uzaytirilgach yuboriladi.
        </div>
      )}
      {release && (
        <div className="px-4 py-2.5 bg-blue-600 text-white text-xs font-semibold flex items-center justify-between gap-3">
          <span>
            Yangi versiya v{release.version_name}
            {release.force_update && " (majburiy)"}
          </span>
          <span className="flex gap-3">
            <a href={release.resolved_download_url} target="_blank" rel="noreferrer" className="underline">
              Yuklab olish
            </a>
            {!release.force_update && (
              <button type="button" onClick={() => setRelease(null)}>
                Keyinroq
              </button>
            )}
          </span>
        </div>
      )}

      <main>
        {page === "sales" && <SalesScreen {...pageProps} />}
        {page === "shift" && <ShiftScreen {...pageProps} />}
        {page === "cash" && <CashScreen {...pageProps} />}
        {page === "customers" && <CustomersScreen {...pageProps} />}
        {page === "suppliers" && <SuppliersScreen {...pageProps} />}
        {page === "reports" && <ReportsScreen {...pageProps} />}
        {page === "staff" && <StaffScreen {...pageProps} />}
        {page === "settings" && <SettingsScreen {...pageProps} />}
        {page === "queue" && <QueueScreen {...pageProps} />}
        {!page && activeTab === "dashboard" && <DashboardScreen user={user} onOpenSales={() => open("sales")} onTabChange={goTab} refreshTick={refreshTick} />}
        {!page && activeTab === "pos" && <PosScreen user={user} onDataChanged={handleDataChanged} refreshTick={refreshTick} />}
        {!page && activeTab === "inventory" && <InventoryScreen user={user} onDataChanged={handleDataChanged} refreshTick={refreshTick} />}
        {!page && activeTab === "nasiya" && <NasiyaScreen onDataChanged={handleDataChanged} refreshTick={refreshTick} />}
        {!page && activeTab === "more" && (
          <MoreScreen
            user={user}
            pendingCount={counts.pending}
            failedCount={counts.failed}
            onOpen={open}
            onDataChanged={handleDataChanged}
            onForceSync={() => triggerSync({ full: true, manual: true })}
            onLogout={handleLogout}
            refreshTick={refreshTick}
          />
        )}
      </main>

      {/* Telefonda pastki panel, kompyuterda chap menyu */}
      <nav className="fixed z-30 glass-bar border-slate-200/80 flex bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[480px] border-t px-2 py-2 lg:left-0 lg:top-0 lg:translate-x-0 lg:w-56 lg:max-w-none lg:flex-col lg:border-t-0 lg:border-r lg:p-4 lg:gap-1">
        <div className="hidden lg:block text-xl font-bold px-3 pb-5 pt-1">MebelPOS</div>
        {nav.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => goTab(id)}
            className={`flex-1 lg:flex-none flex flex-col lg:flex-row items-center gap-1 lg:gap-3 py-1 lg:py-3 lg:px-3 rounded-xl transition ${
              activeTab === id ? "text-blue-600 lg:bg-blue-50" : "text-slate-400 lg:text-slate-600 lg:hover:bg-slate-100"
            }`}
          >
            <Icon className="w-5 h-5" />
            <span className={`text-[10px] lg:text-sm ${activeTab === id ? "font-bold" : "font-medium"}`}>{label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
