export function getDefaultApiBase(): string {
  if (import.meta.env.VITE_API_URL) return import.meta.env.VITE_API_URL;
  if (typeof window !== "undefined" && window.location.hostname) {
    return `${window.location.protocol}//${window.location.hostname}:8000/api/v1`;
  }
  return "http://127.0.0.1:8000/api/v1";
}
export const DEFAULT_API_BASE = getDefaultApiBase();
export const APP_VERSION_CODE = Number(import.meta.env.VITE_APP_VERSION_CODE || 1);
export const APP_VERSION_NAME = import.meta.env.VITE_APP_VERSION_NAME || "1.0.0";

const KEYS = {
  access: "mebelpos_mobile_access",
  refresh: "mebelpos_mobile_refresh",
  base: "mebelpos_api_base",
  builtin: "mebelpos_api_builtin",
};

/** Refresh token ham yaroqsiz: qayta kirish kerak, lekin offline ma'lumot saqlanadi. */
export const SESSION_EXPIRED_EVENT = "mebelpos:session-expired";

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export function normalizeApiBase(raw: string): string {
  let u = raw.trim().replace(/\/+$/, "");
  if (!u) return getDefaultApiBase();
  if (!/^https?:\/\//i.test(u)) {
    const isLocal = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u);
    u = `${isLocal ? "http" : "https"}://${u}`;
  }
  if (!/\/api\/v1$/i.test(u)) {
    u = u.endsWith("/api") ? `${u}/v1` : `${u}/api/v1`;
  }
  return u;
}

// Eski sinov APK dan qolib ketgan eskirgan manzilni (masalan api.mebelpos.uz) yangi build manziliga avtomatik yangilash
function syncBuiltInApiBase() {
  const builtIn = import.meta.env.VITE_API_URL ? normalizeApiBase(import.meta.env.VITE_API_URL) : "";
  if (!builtIn) return;
  try {
    const saved = localStorage.getItem(KEYS.base);
    const prevBuiltIn = localStorage.getItem(KEYS.builtin);
    if (prevBuiltIn !== builtIn || (saved && /api\.mebelpos\.uz/i.test(saved))) {
      localStorage.setItem(KEYS.base, builtIn);
      localStorage.setItem(KEYS.builtin, builtIn);
    }
  } catch {
    // storage mavjud bo'lmasa jim o'tamiz
  }
}
syncBuiltInApiBase();

export const getApiBase = () => {
  syncBuiltInApiBase();
  return localStorage.getItem(KEYS.base) || getDefaultApiBase();
};
export const setApiBase = (url: string) => localStorage.setItem(KEYS.base, normalizeApiBase(url));

export function saveTokens(access: string, refresh?: string) {
  localStorage.setItem(KEYS.access, access);
  if (refresh) localStorage.setItem(KEYS.refresh, refresh);
}

export function clearTokens() {
  localStorage.removeItem(KEYS.access);
  localStorage.removeItem(KEYS.refresh);
}

export const hasSession = () => Boolean(localStorage.getItem(KEYS.refresh));

function readError(data: unknown, status: number): string {
  if (status === 429) return "Juda ko'p urinish. Bir daqiqadan keyin qayta urinib ko'ring.";
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    if (typeof obj.detail === "string") return obj.detail;
    const first = Object.values(obj).flat()[0];
    if (typeof first === "string") return first;
  }
  return `Server xatosi (${status})`;
}

let refreshing: Promise<boolean> | null = null;

/** Bir vaqtda faqat bitta yangilash: refresh token har safar almashadi. */
function refreshAccess(): Promise<boolean> {
  refreshing ??= (async () => {
    const refresh = localStorage.getItem(KEYS.refresh);
    if (!refresh) return false;
    const res = await fetch(`${getApiBase()}/auth/refresh/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
    });
    if (res.ok) {
      const data = await res.json();
      saveTokens(data.access, data.refresh);
      return true;
    }
    if (res.status === 401) {
      clearTokens();
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      return false;
    }
    throw new ApiError("Server vaqtincha javob bermayapti.", res.status);
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function apiRaw(path: string, options: RequestInit = {}): Promise<Response> {
  const send = () => {
    const headers = new Headers(options.headers);
    if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
    const token = localStorage.getItem(KEYS.access);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetch(`${getApiBase()}${path}`, { ...options, headers });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401 && (await refreshAccess())) res = await send();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("Server bilan aloqa yo'q. Internetni tekshiring.", 0);
  }
  if (!res.ok) {
    throw new ApiError(readError(await res.json().catch(() => null), res.status), res.status);
  }
  return res;
}

export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await apiRaw(path, {
    method,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  });
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface Page<T> {
  count: number;
  results: T[];
}
