import { useState } from "react";
import { Lock, Phone, ArrowRight } from "lucide-react";
import { getApiBase } from "../lib/api";
import { getSavedUser, loginMobile, type AuthUser } from "../lib/sync";
import { useGsapStagger } from "../lib/motion";

export default function LoginScreen({ expired, onLoggedIn }: {
  expired: boolean;
  onLoggedIn: (u: AuthUser) => void }) {
  const ref = useGsapStagger([]);
  const [phone, setPhone] = useState(() => getSavedUser()?.phone ?? "+998");
  const [password, setPassword] = useState("");
  const [serverUrl, setServerUrl] = useState(getApiBase());
  const [logoTaps, setLogoTaps] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const showServer = logoTaps >= 5;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const user = await loginMobile(phone, password, showServer ? serverUrl : undefined);
      onLoggedIn(user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div ref={ref} className="hero !rounded-none min-h-dvh flex flex-col items-center justify-center px-5 py-10">
      <div className="gsap-item mb-8 text-center">
        <img
          src="/icons/icon-192.png"
          alt=""
          onClick={() => setLogoTaps((n) => n + 1)}
          className="w-20 h-20 mx-auto rounded-3xl shadow-lift mb-4 cursor-pointer select-none"
        />
        <h1 className="text-3xl font-bold tracking-tight">MebelPOS</h1>
        <p className="text-sm text-brand-100 mt-1.5">
          Savdo, ombor va nasiya bitta ilovada
        </p>
      </div>

      <form onSubmit={handleSubmit} className="gsap-item w-full max-w-[420px] bg-white text-slate-900 rounded-[28px] p-6 shadow-2xl space-y-4">
        {expired && !error && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium">
            Sessiya muddati tugadi. Qayta kiring, yuborilmagan savdolaringiz telefonda saqlangan.
          </div>
        )}
        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
            {error}
          </div>
        )}

        <div>
          <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Telefon raqami</label>
          <div className="relative mt-1.5">
            <Phone className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-brand-500"
              placeholder="+998901112233"
            />
          </div>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Parol</label>
          <div className="relative mt-1.5">
            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-brand-500"
              placeholder="••••••"
            />
          </div>
        </div>

        {showServer && (
          <div>
            <label className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide">Server manzili (Admin)</label>
            <input
              type="text"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              className="w-full mt-1 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono"
              placeholder="api.domeningiz.uz"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-3.5 rounded-2xl bg-brand-600 hover:bg-brand-700 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-60 shadow-sm"
        >
          {loading ? "Kirilmoqda..." : "Ilovaga kirish"}
          <ArrowRight className="w-4 h-4" />
        </button>

        {import.meta.env.DEV && <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-400">
          <button
            type="button"
            onClick={() => {
              setPhone("+998901112233");
              setPassword("owner123");
            }}
            className="hover:text-brand-700 underline"
          >
            Do&apos;kon egasi (demo)
          </button>
          <button
            type="button"
            onClick={() => {
              setPhone("+998901112244");
              setPassword("emp123");
            }}
            className="hover:text-brand-700 underline"
          >
            Xodim (demo)
          </button>
        </div>}
      </form>
    </div>
  );
}
