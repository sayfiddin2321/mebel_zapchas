import { useState } from "react";
import { Lock, Phone, Server, ArrowRight } from "lucide-react";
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
  const [showServer, setShowServer] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const user = await loginMobile(phone, password, serverUrl);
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
        <img src="/icons/icon-192.png" alt="" className="w-20 h-20 mx-auto rounded-3xl shadow-lift mb-4" />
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
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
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
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="••••••"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowServer(!showServer)}
          className="text-xs text-blue-600 font-medium flex items-center gap-1"
        >
          <Server className="w-3.5 h-3.5" />
          {showServer ? "Server manzilini yashirish" : "Server manzilini sozlash"}
        </button>

        {showServer && (
          <input
            type="text"
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-mono"
            placeholder="api.domeningiz.uz yoki http://172.20.10.6:8000/api/v1"
          />
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-3.5 rounded-2xl bg-blue-600 hover:bg-blue-700 active:scale-[0.98] text-white font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-60"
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
            className="hover:text-blue-600 underline"
          >
            Do&apos;kon egasi (demo)
          </button>
          <button
            type="button"
            onClick={() => {
              setPhone("+998901112244");
              setPassword("emp123");
            }}
            className="hover:text-blue-600 underline"
          >
            Xodim (demo)
          </button>
        </div>}
      </form>
    </div>
  );
}
