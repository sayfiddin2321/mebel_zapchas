import { useCallback, useEffect, useState } from "react";
import {
  ArrowDownToLine, Banknote, BarChart3, ChevronDown, ClipboardList, Contact, FileText, Grid, History, Home, Monitor, Package, RefreshCw, Settings, ShoppingCart, Smartphone,
  TriangleAlert, Truck, Users, Wallet,
} from "lucide-react";
import { Capacitor } from "@capacitor/core";
import { db } from "./lib/db";
import { api, APP_VERSION_CODE, SESSION_EXPIRED_EVENT } from "./lib/api";
import { can, getSavedUser, getShopMeta, isSessionActive, logoutMobile, syncWithServer, type AuthUser } from "./lib/sync";
import { useLenisSmoothScroll } from "./lib/motion";
import { goBack, useBack } from "./lib/back";
import { ask, AskHost, Btn, toast, Toaster, toastError } from "./components/ui";
import LoginScreen from "./screens/LoginScreen";
import DashboardScreen from "./screens/DashboardScreen";
import PosScreen from "./screens/PosScreen";
import InventoryScreen from "./screens/InventoryScreen";
import NasiyaScreen from "./screens/NasiyaScreen";
import MoreScreen from "./screens/MoreScreen";
import SalesScreen from "./screens/SalesScreen";
import QuotesScreen from "./screens/QuotesScreen";
import StockInHistoryScreen from "./screens/StockInHistoryScreen";
import { CashScreen, QueueScreen, ShiftScreen } from "./screens/CashScreens";
import { CustomersScreen, ReportsScreen, SettingsScreen, StaffScreen, SuppliersScreen } from "./screens/ManageScreens";

type TabId = "dashboard" | "pos" | "inventory" | "nasiya" | "more";
export type Page = "sales" | "quotes" | "stock_in" | "shift" | "cash" | "customers" | "suppliers" | "reports" | "staff" | "settings" | "queue";

/** Telefon ko'rinishi oynasi ichidamizmi */
const IN_PREVIEW = window.self !== window.top;
// Boshqa kassirlarning savdosi va qoldiq shu oraliqda ko'rinadi; o'zgarish bo'lmasa so'rov juda yengil
const SYNC_INTERVAL_MS = 30_000;
const FAST_RETRY_MS = 15_000;

interface Release {
  version_name: string;
  version_code: number;
  changelog: string;
  force_update: boolean;
  resolved_download_url: string;
}

export default function App() {
  const [preview, setPreview] = useState(false);
  // Ko'rsatish paytida asosiy oyna o'chadi: ikki nusxa bir vaqtda sinxronlamasin
  return preview ? <PhonePreview onClose={() => setPreview(false)} /> : <Shell setPreview={setPreview} />;
}

function Shell({ setPreview }: { setPreview: (on: boolean) => void }) {
  useLenisSmoothScroll();

  const [user, setUser] = useState<AuthUser | null>(() => (isSessionActive() ? getSavedUser() : null));
  const [expired, setExpired] = useState(() => Boolean(getSavedUser()) && !isSessionActive());
  const [tab, setTab] = useState<TabId>("dashboard");
  const [page, setPage] = useState<Page | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [counts, setCounts] = useState({ pending: 0, failed: 0 });
  const [refreshTick, setRefreshTick] = useState(0);
  const [release, setRelease] = useState<Release | null>(null);

  useBack(page ? () => setPage(null) : !page && tab !== "dashboard" ? () => setTab("dashboard") : null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape faqat oynani yopadi, sahifadan chiqarib yubormaydi
      if (e.key === "Escape" && document.querySelector('[role="dialog"]')) goBack();
    };
    window.addEventListener("keydown", onKey);
    let removeNative: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      void import("@capacitor/app").then(async ({ App: Native }) => {
        const handle = await Native.addListener("backButton", () => {
          if (!goBack()) void Native.minimizeApp();
        });
        removeNative = () => void handle.remove();
      });
      void import("@capacitor/status-bar").then(({ StatusBar, Style }) => {
        void StatusBar.setStyle({ style: Style.Light });
        void StatusBar.setBackgroundColor({ color: "#F3F6F6" });
      });
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      removeNative?.();
    };
  }, []);

  const refreshCounts = useCallback(async () => {
    const [pending, failed] = await Promise.all([
      db.sync_queue.where("status").equals("PENDING").count(),
      db.sync_queue.where("status").equals("FAILED").count(),
    ]);
    setCounts({ pending, failed });
  }, []);

  const triggerSync = useCallback(
    async ({ full = false, manual = false } = {}) => {
      if (!manual && !navigator.onLine) {
        return refreshCounts();
      }
      setSyncing(true);
      try {
        const { changed } = await syncWithServer(full, manual);
        setIsOnline(true);
        if (changed) setRefreshTick((t) => t + 1);
        if (isSessionActive()) setUser((prev) => {
          const fresh = getSavedUser();
          return JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh;
        });
        if (manual) toast("Sinxronlandi");
      } catch (err) {
        // Offline ishlash davom etadi; fon sinxroni xatosi foydalanuvchini bezovta qilmaydi
        if (!navigator.onLine) setIsOnline(false);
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
    window.addEventListener("focus", tick);
    let removeStateListener: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      void import("@capacitor/app").then(async ({ App: Native }) => {
        const handle = await Native.addListener("appStateChange", ({ isActive }) => {
          if (isActive) void triggerSync();
        });
        removeStateListener = () => void handle.remove();
      });
    }
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
      removeStateListener?.();
    };
  }, [userId, triggerSync]);

  // Navbatda yuborilmagan amallar bor paytda internet qaytishi bilan har 15 soniyada avtomatik yuborishga urinadi
  useEffect(() => {
    if (!userId || counts.pending === 0) return;
    const fastTimer = window.setInterval(() => {
      if (navigator.onLine) void triggerSync();
    }, FAST_RETRY_MS);
    return () => window.clearInterval(fastTimer);
  }, [userId, counts.pending, triggerSync]);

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
    if ((await ask({ title: "Tizimdan chiqasizmi?", ok: "Chiqish", danger: true })) === null) return;
    await triggerSync();
    const left = await db.sync_queue.count();
    // Yuborilmagan savdolar jimgina o'chib ketmasligi kerak
    if (left > 0) {
      const text = `${left} ta amal (savdo, to'lov...) hali serverga yuborilmagan. Chiqsangiz ular butunlay o'chadi.`;
      if ((await ask({ title: "Diqqat!", text, ok: "O'chirib chiqish", danger: true })) === null) return;
    }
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
  const nav: Array<{ id: TabId; label: string; icon: typeof Home; show: boolean }> = [
    { id: "dashboard", label: "Asosiy", icon: Home, show: true },
    { id: "inventory", label: "Ombor", icon: Package, show: true },
    { id: "pos", label: "Savdo", icon: ShoppingCart, show: can(user, "can_sell") },
    { id: "nasiya", label: "Nasiya", icon: Wallet, show: can(user, "can_manage_nasiya") },
    { id: "more", label: "Menyu", icon: Grid, show: true },
  ];
  const tabs = nav.filter((n) => n.show);
  const activeTab = tabs.some((n) => n.id === tab) ? tab : "dashboard";
  const isOwner = user.role === "SHOP_OWNER";
  const pages: Array<{ id: Page; label: string; icon: typeof Home; show: boolean }> = [
    { id: "quotes", label: "Smeta / Zakaz (Bron)", icon: FileText, show: can(user, "can_sell") },
    { id: "stock_in", label: "Kirimlar tarixi", icon: ArrowDownToLine, show: can(user, "can_stock_in") },
    { id: "sales", label: "Savdolar tarixi", icon: History, show: true },
    { id: "cash", label: "Kirim-chiqim, kassa", icon: Banknote, show: can(user, "can_manage_expenses") },
    { id: "shift", label: "Kassa smenasi", icon: ClipboardList, show: can(user, "can_sell") },
    { id: "customers", label: "Mijozlar", icon: Contact, show: can(user, "can_sell") },
    { id: "suppliers", label: "Ta'minotchilar", icon: Truck, show: can(user, "can_stock_in") },
    { id: "staff", label: "Xodimlar va oylik", icon: Users, show: isOwner },
    { id: "reports", label: "Hisobotlar", icon: BarChart3, show: can(user, "can_view_reports") },
    { id: "settings", label: "Sozlamalar", icon: Settings, show: isOwner },
  ];
  const pageProps = { user, onBack: () => setPage(null), onDataChanged: handleDataChanged, refreshTick };
  const meta = getShopMeta();
  const status = !isOnline
    ? { text: counts.pending ? `Internet yo'q, ${counts.pending} ta amal saqlangan` : "Internet yo'q, ishlayvering", dot: "bg-amber-500" }
    : counts.pending
      ? { text: `Yuborilmoqda: ${counts.pending}`, dot: "bg-sky-500" }
      : { text: "Hammasi saqlangan", dot: "bg-emerald-500" };

  const sideItem = (active: boolean) =>
    `w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition ${
      active ? "bg-white/15 text-white" : "text-brand-100/75 hover:bg-white/10 hover:text-white"
    }`;

  return (
    <div className="min-h-dvh lg:pl-64">
      <Toaster />

      {/* Kompyuter: chap menyu (Asosiylar doim yuqorida, qolganlari alohida scroll) */}
      <aside className="hidden lg:flex fixed inset-y-0 left-0 w-64 z-30 bg-brand-900 text-white flex-col p-4">
        <div className="flex items-center gap-3 px-2 pb-4 shrink-0">
          <img src="/icons/icon-192.png" alt="" className="w-10 h-10 rounded-xl" />
          <div className="min-w-0">
            <div className="font-bold truncate">{user.shop_name}</div>
            <div className="text-xs text-brand-200 truncate">{user.full_name}</div>
          </div>
        </div>

        {/* Asosiy bo'limlar — doim ko'rinib turadi */}
        <div className="shrink-0 space-y-0.5">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => goTab(id)} className={sideItem(!page && activeTab === id)}>
              <Icon className="w-5 h-5 shrink-0" /> <span className="truncate">{label}</span>
            </button>
          ))}
        </div>

        <div className="h-px bg-white/10 my-3 shrink-0" />

        {/* Ochilib-yopiladigan qo'shimcha bo'limlar */}
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-semibold uppercase tracking-wider text-brand-200 hover:bg-white/10 hover:text-white transition shrink-0"
        >
          <span>Qo&apos;shimcha bo&apos;limlar</span>
          <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${moreOpen ? "rotate-180" : ""}`} />
        </button>

        {moreOpen ? (
          <nav className="flex-1 min-h-0 overflow-y-auto sidebar-scroll pr-1 mt-1 space-y-0.5" data-lenis-prevent>
            {pages.filter((p) => p.show).map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" onClick={() => open(id)} className={sideItem(page === id)}>
                <Icon className="w-5 h-5 shrink-0" /> <span className="truncate">{label}</span>
              </button>
            ))}
          </nav>
        ) : (
          <div className="flex-1" />
        )}

        {!IN_PREVIEW && (
          <div className="pt-2 mt-2 border-t border-white/10 shrink-0">
            <button type="button" onClick={() => setPreview(true)} className={sideItem(false)}>
              <Smartphone className="w-5 h-5 shrink-0" /> Telefonda ko&apos;rinishi
            </button>
          </div>
        )}
      </aside>

      <header className="sticky top-0 z-20 bg-[#f3f6f6]/90 backdrop-blur-lg px-4 lg:px-6 pt-[max(12px,env(safe-area-inset-top))] pb-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-lg font-bold leading-tight tracking-tight truncate">{user.shop_name || "SavdoPOS"}</div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500 mt-0.5">
            <span className={`w-2 h-2 rounded-full ${status.dot}`} /> {status.text}
          </div>
        </div>
        <button
          type="button"
          aria-label="Sinxronlash"
          onClick={() => triggerSync({ manual: true })}
          disabled={syncing}
          className="p-3 rounded-2xl bg-white shadow-sm active:scale-95 transition"
        >
          <RefreshCw className={`w-5 h-5 text-brand-700 ${syncing ? "animate-spin" : ""}`} />
        </button>
      </header>

      <div className="px-4 lg:px-6 space-y-2">
        {counts.failed > 0 && page !== "queue" && (
          <button type="button" onClick={() => open("queue")} className="w-full p-3.5 rounded-2xl bg-rose-600 text-white text-xs font-semibold flex items-center gap-2 text-left">
            <TriangleAlert className="w-5 h-5 shrink-0" /> Server {counts.failed} ta amalni qabul qilmadi. Ko&apos;rish uchun bosing
          </button>
        )}
        {meta?.subscription_expired && (
          <div className="p-3.5 rounded-2xl bg-amber-100 text-amber-900 text-xs font-semibold">
            Obuna muddati tugagan. Ma&apos;lumotlarni ko&apos;rish mumkin, yangi amallar obuna uzaytirilgach yuboriladi.
          </div>
        )}
        {release && Capacitor.isNativePlatform() && (
          <div className="p-3.5 rounded-2xl bg-brand-100 text-brand-900 text-xs font-semibold flex items-center justify-between gap-3">
            <span>
              Yangi versiya v{release.version_name}
              {release.force_update && " (majburiy)"}
            </span>
            <span className="flex gap-3 shrink-0">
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
      </div>

      <main className="lg:px-2 max-w-[1500px]">
        {page === "quotes" && <QuotesScreen {...pageProps} />}
        {page === "stock_in" && <StockInHistoryScreen {...pageProps} />}
        {page === "sales" && <SalesScreen {...pageProps} />}
        {page === "shift" && <ShiftScreen {...pageProps} />}
        {page === "cash" && <CashScreen {...pageProps} />}
        {page === "customers" && <CustomersScreen {...pageProps} />}
        {page === "suppliers" && <SuppliersScreen {...pageProps} />}
        {page === "reports" && <ReportsScreen {...pageProps} />}
        {page === "staff" && <StaffScreen {...pageProps} />}
        {page === "settings" && <SettingsScreen {...pageProps} />}
        {page === "queue" && <QueueScreen {...pageProps} />}
        {!page && activeTab === "dashboard" && <DashboardScreen user={user} onOpen={open} onTabChange={goTab} refreshTick={refreshTick} />}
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

      {/* Telefon: pastki menyu, savdo tugmasi ajratilgan */}
      <nav className="lg:hidden fixed z-30 bottom-0 inset-x-0 bg-white border-t border-slate-200/70 flex items-end px-1 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))]">
        {tabs.map(({ id, label, icon: Icon }) => {
          const active = !page && activeTab === id;
          return (
            <button key={id} type="button" onClick={() => goTab(id)} className={`flex-1 flex flex-col items-center gap-1 ${active ? "text-brand-700" : "text-slate-400"}`}>
              {id === "pos" ? (
                <span className="w-14 h-14 -mt-7 rounded-full bg-brand-600 text-white flex items-center justify-center shadow-lift ring-4 ring-[#f3f6f6] active:scale-95 transition">
                  <Icon className="w-6 h-6" />
                </span>
              ) : (
                <span className={`px-4 py-1 rounded-full transition ${active ? "bg-brand-100" : ""}`}>
                  <Icon className="w-[22px] h-[22px]" />
                </span>
              )}
              <span className="text-[12px] leading-none font-semibold">{label}</span>
            </button>
          );
        })}
      </nav>
      <AskHost />
    </div>
  );
}

/** Haqiqiy telefon o'lchamidagi alohida oyna: kompyuter uslublari ichiga aralashmaydi. */
function PhonePreview({ onClose }: { onClose: () => void }) {
  return (
    <div className="min-h-dvh bg-brand-900 flex flex-col items-center justify-center gap-4 p-4">
      <Btn small tone="gray" onClick={onClose}>
        <Monitor className="w-4 h-4" /> Kompyuter ko&apos;rinishiga qaytish
      </Btn>
      <iframe title="Telefon ko'rinishi" src="/" className="w-[390px] h-[min(844px,86dvh)] rounded-[36px] border-[8px] border-brand-950 bg-white shadow-lift" />
    </div>
  );
}
