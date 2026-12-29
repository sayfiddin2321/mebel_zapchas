export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";

export function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  if (typeof window !== "undefined" && window.location.hostname) {
    return `${window.location.protocol}//${window.location.hostname}:8000/api/v1`;
  }
  return "http://127.0.0.1:8000/api/v1";
}
export const API_BASE = getApiBase();

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("mebelpos_access_token");
}

export function setAuthSession(access: string, user: Record<string, unknown>) {
  localStorage.setItem("mebelpos_access_token", access);
  localStorage.setItem("mebelpos_user", JSON.stringify(user));
}

export function clearAuthSession() {
  localStorage.removeItem("mebelpos_access_token");
  localStorage.removeItem("mebelpos_user");
}

export function formatUZS(value: number | string | undefined | null): string {
  const num = Number(value || 0);
  return `${Math.round(num).toLocaleString("ru-RU")} so'm`;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers as Record<string, string>),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${getApiBase()}${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });

  if (res.status === 401 && typeof window !== "undefined") {
    clearAuthSession();
    window.location.href = `${BASE_PATH}/login`;
    throw new Error("Avtorizatsiya muddati tugadi.");
  }

  if (!res.ok) {
    let errMsg = `Xatolik: ${res.status}`;
    try {
      const errJson = await res.json();
      errMsg = errJson.detail || JSON.stringify(errJson);
    } catch {
      // ignore non-json error
    }
    throw new Error(errMsg);
  }

  if (res.status === 204) return {} as T;
  return res.json() as Promise<T>;
}
