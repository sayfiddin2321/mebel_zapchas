import { useCallback, useEffect, useState } from "react";
import {
  Home,
  ShoppingCart,
  Package,
  Wallet,
  Grid,
  Wifi,
  WifiOff,
  RefreshCw,
} from "lucide-react";
import { db } from "./lib/db";
import {
  getSavedUser,
  logoutMobile,
  syncWithServer,
  type AuthUser,
} from "./lib/sync";
import { useLenisSmoothScroll } from "./lib/motion";
import LoginScreen from "./screens/LoginScreen";
import DashboardScreen from "./screens/DashboardScreen";
import PosScreen from "./screens/PosScreen";
import InventoryScreen from "./screens/InventoryScreen";
import NasiyaScreen from "./screens/NasiyaScreen";
import HrMoreScreen from "./screens/HrMoreScreen";

type TabId = "dashboard" | "pos" | "inventory" | "nasiya" | "more";

export default function App() {
  useLenisSmoothScroll();

  const [user, setUser] = useState<AuthUser | null>(() => getSavedUser());
  const [tab, setTab] = useState<TabId>("dashboard");
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [syncing, setSyncing] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);

  const refreshPending = useCallback(async () => {
    const count = await db.sync_queue.where("status").notEqual("APPLIED").count();
    setPendingCount(count);
  }, []);

  const triggerSync = useCallback(
    async (fullPull = false) => {
      if (!navigator.onLine) {
        await refreshPending();
        return;
      }
      setSyncing(true);
      try {
        await syncWithServer(fullPull);
      } catch {
        // Keep working offline cleanly
      } finally {
        await refreshPending();
        setRefreshTick((t) => t + 1);
        setSyncing(false);
      }
    },
    [refreshPending]
  );

  useEffect(() => {
    refreshPending();
    const onOnline = () => {
      setIsOnline(true);
      triggerSync(false);
    };
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [refreshPending, triggerSync]);

  const handleDataChanged = useCallback(async () => {
    await refreshPending();
    setRefreshTick((t) => t + 1);
    if (navigator.onLine) {
      triggerSync(false);
    }
  }, [refreshPending, triggerSync]);

  if (!user) {
    return (
      <LoginScreen
        onLoggedIn={(u) => {
          setUser(u);
          setRefreshTick((t) => t + 1);
          refreshPending();
        }}
      />
    );
  }

  return (
    <div className="app-frame">
      {/* Top App Bar */}
      <header className="sticky top-0 z-20 glass-bar border-b border-slate-200/80 px-4 py-3 flex items-center justify-between">
        <div>
          <div className="text-base font-bold text-slate-900 leading-tight">
            {user.shop_name || "MebelPOS"}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] mt-0.5">
            {isOnline ? (
              <>
                <Wifi className="w-3 h-3 text-emerald-600" />
                <span className="text-slate-500">
                  {pendingCount > 0 ? `Sinxron kutilmoqda: ${pendingCount}` : "Online · Sinxronlangan"}
                </span>
              </>
            ) : (
              <>
                <WifiOff className="w-3 h-3 text-amber-600" />
                <span className="text-amber-700 font-semibold">
                  Offline rejim (saqlanmoqda: {pendingCount})
                </span>
              </>
            )}
          </div>
        </div>
        <button
          onClick={() => triggerSync(false)}
          disabled={syncing}
          className="relative p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 active:scale-95 transition"
          title="Sinxronlash"
        >
          <RefreshCw className={`w-4 h-4 text-slate-700 ${syncing ? "animate-spin" : ""}`} />
          {pendingCount > 0 && (
            <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center">
              {pendingCount}
            </span>
          )}
        </button>
      </header>

      {/* Main Content */}
      <main>
        {tab === "dashboard" && <DashboardScreen onTabChange={setTab} refreshTick={refreshTick} />}
        {tab === "pos" && <PosScreen onDataChanged={handleDataChanged} refreshTick={refreshTick} />}
        {tab === "inventory" && (
          <InventoryScreen
            onDataChanged={handleDataChanged}
            refreshTick={refreshTick}
            canViewCost={user.role !== "EMPLOYEE" || user.can_view_cost_price}
          />
        )}
        {tab === "nasiya" && <NasiyaScreen onDataChanged={handleDataChanged} refreshTick={refreshTick} />}
        {tab === "more" && (
          <HrMoreScreen
            user={user}
            pendingCount={pendingCount}
            onDataChanged={handleDataChanged}
            onForceSync={() => triggerSync(true)}
            onLogout={async () => {
              await logoutMobile();
              setUser(null);
            }}
            refreshTick={refreshTick}
          />
        )}
      </main>

      {/* Bottom Navigation */}
      <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[480px] z-30 glass-bar border-t border-slate-200/80 px-2 py-2 grid grid-cols-5">
        {(
          [
            { id: "dashboard", label: "Asosiy", icon: Home },
            { id: "pos", label: "Savdo", icon: ShoppingCart },
            { id: "inventory", label: "Ombor", icon: Package },
            { id: "nasiya", label: "Nasiya", icon: Wallet },
            { id: "more", label: "Ko'proq", icon: Grid },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => {
                setTab(item.id);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className={`flex flex-col items-center gap-1 py-1 rounded-xl transition ${
                active ? "text-blue-600" : "text-slate-400"
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className={`text-[10px] ${active ? "font-bold" : "font-medium"}`}>
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
