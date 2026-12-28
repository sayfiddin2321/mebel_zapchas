import { clearOfflineDb, db } from "./db";

export const DEFAULT_API_BASE =
  import.meta.env.VITE_API_URL || "http://127.0.0.1:8000/api/v1";
export const APP_VERSION_CODE = 1;
export const APP_VERSION_NAME = "1.0.0";

export interface AuthUser {
  id: number;
  phone: string;
  full_name: string;
  role: "SUPER_ADMIN" | "SHOP_OWNER" | "EMPLOYEE";
  shop: number | null;
  shop_name: string;
  can_sell: boolean;
  can_stock_in: boolean;
  can_manage_products: boolean;
  can_manage_nasiya: boolean;
  can_manage_expenses: boolean;
  can_view_reports: boolean;
  can_view_cost_price: boolean;
}

export function getApiBase(): string {
  return localStorage.getItem("mebelpos_api_base") || DEFAULT_API_BASE;
}

export function setApiBase(url: string) {
  localStorage.setItem("mebelpos_api_base", url.replace(/\/$/, ""));
}

export function getAccessToken(): string | null {
  return localStorage.getItem("mebelpos_mobile_access");
}

export function getSavedUser(): AuthUser | null {
  const raw = localStorage.getItem("mebelpos_mobile_user");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function formatUZS(val: number | string | null | undefined): string {
  const num = Number(val || 0);
  return `${Math.round(num).toLocaleString("ru-RU")} so'm`;
}

export async function loginMobile(phone: string, password: string, customBase?: string): Promise<AuthUser> {
  if (customBase && customBase.trim()) {
    setApiBase(customBase.trim());
  }
  const base = getApiBase();
  const res = await fetch(`${base}/auth/login/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: phone.trim(), password }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Telefon raqami yoki parol noto'g'ri");
  }
  localStorage.setItem("mebelpos_mobile_access", data.access);
  localStorage.setItem("mebelpos_mobile_refresh", data.refresh);
  localStorage.setItem("mebelpos_mobile_user", JSON.stringify(data.user));
  await syncWithServer(true);
  return data.user as AuthUser;
}

export async function logoutMobile() {
  localStorage.removeItem("mebelpos_mobile_access");
  localStorage.removeItem("mebelpos_mobile_refresh");
  localStorage.removeItem("mebelpos_mobile_user");
  localStorage.removeItem("mebelpos_sync_version");
  await clearOfflineDb();
}

export async function syncWithServer(fullPull = false): Promise<{
  pushed: number;
  pulledProducts: number;
  smsBalance?: number;
}> {
  const token = getAccessToken();
  if (!token || !navigator.onLine) {
    return { pushed: 0, pulledProducts: 0 };
  }
  const base = getApiBase();
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };

  // 1) PUSH pending offline operations
  const pending = await db.sync_queue.where("status").notEqual("APPLIED").toArray();
  let pushed = 0;

  if (pending.length > 0) {
    const pushRes = await fetch(`${base}/sync/push/`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        device_id: "mebelpos-capacitor-lenis",
        operations: pending.map((op) => ({
          client_uuid: op.client_uuid,
          type: op.op_type,
          payload: op.payload,
        })),
      }),
    });
    if (pushRes.ok) {
      const pushData = await pushRes.json();
      for (const r of pushData.results || []) {
        const match = pending.find((p) => p.client_uuid === r.client_uuid);
        if (!match || match.id === undefined) continue;
        if (r.status === "APPLIED" || r.status === "ALREADY_APPLIED") {
          await db.sync_queue.update(match.id, { status: "APPLIED", error_text: "" });
          pushed++;
        } else {
          await db.sync_queue.update(match.id, { status: "FAILED", error_text: r.error || "Xatolik" });
        }
      }
    }
  }

  // 2) PULL delta changes
  const sinceVer = fullPull ? 0 : Number(localStorage.getItem("mebelpos_sync_version") || "0");
  const pullRes = await fetch(`${base}/sync/pull/?since_version=${sinceVer}`, { headers });
  if (!pullRes.ok) {
    throw new Error("Server bilan sinxronlashda xatolik");
  }
  const pull = await pullRes.json();

  await db.transaction("rw", [db.units, db.products, db.customers, db.sales, db.debts, db.expenses, db.attendance], async () => {
    for (const u of pull.units || []) {
      await db.units.put({
        client_uuid: u.client_uuid,
        id: u.id,
        name: u.name,
        short_name: u.short_name,
      });
    }
    for (const p of pull.products || []) {
      await db.products.put({
        client_uuid: p.client_uuid,
        id: p.id,
        name: p.name,
        barcode: p.barcode || "",
        base_unit_id: p.base_unit,
        base_unit_name: p.base_unit_name || "dona",
        cost_price: p.cost_price !== null && p.cost_price !== undefined ? Number(p.cost_price) : null,
        sell_price: Number(p.sell_price || 0),
        stock_qty: Number(p.stock_qty || 0),
        min_stock: Number(p.min_stock || 5),
        warehouse_location: p.warehouse_location || "",
        conversions: (p.conversions || []).map((c: Record<string, unknown>) => ({
          from_unit: Number(c.from_unit),
          from_unit_name: String(c.from_unit_name || ""),
          multiplier_to_base: Number(c.multiplier_to_base || 1),
          sell_price_override: c.sell_price_override ? Number(c.sell_price_override) : null,
        })),
        updated_at: p.updated_at || new Date().toISOString(),
      });
    }
    for (const c of pull.customers || []) {
      await db.customers.put({
        client_uuid: c.client_uuid,
        id: c.id,
        full_name: c.full_name,
        phone: c.phone,
        address: c.address || "",
      });
    }
    for (const d of pull.debts || []) {
      await db.debts.put({
        client_uuid: d.client_uuid,
        id: d.id,
        customer_name: d.customer_name || "",
        customer_phone: d.customer_phone || "",
        items_summary: d.items_summary || "",
        total_amount: Number(d.total_amount || 0),
        initial_payment: Number(d.initial_payment || 0),
        remaining_amount: Number(d.remaining_amount || 0),
        issued_date: d.issued_date || "",
        due_date: d.due_date || "",
        status: d.status || "OPEN",
        scheduled_sms: d.scheduled_sms || [],
        synced: 1,
      });
    }
    for (const s of pull.sales || []) {
      await db.sales.put({
        client_uuid: s.client_uuid,
        id: s.id,
        customer_name: s.customer_name || "Naqd mijoz",
        customer_phone: s.customer_phone || "",
        payment_type: s.payment_type || "CASH",
        total_amount: Number(s.total_amount || 0),
        paid_amount: Number(s.paid_amount || 0),
        debt_amount: Number(s.debt_amount || 0),
        items_summary: (s.items || []).map((i: Record<string, unknown>) => `${i.product_name} (${i.quantity} ${i.unit_name})`).join(", "),
        sold_at: s.sold_at || s.created_at,
        synced: 1,
      });
    }
    for (const e of pull.expenses || []) {
      await db.expenses.put({
        client_uuid: e.client_uuid,
        id: e.id,
        category: e.category,
        amount: Number(e.amount || 0),
        payment_method: e.payment_method || "CASH",
        note: e.note || "",
        created_at: e.created_at,
        synced: 1,
      });
    }
    for (const a of pull.attendance || []) {
      await db.attendance.put({
        client_uuid: a.client_uuid,
        date: a.date,
        check_in: a.check_in,
        check_out: a.check_out,
        status: a.status,
        is_approved: a.is_approved,
        synced: 1,
      });
    }
  });

  if (pull.current_sync_version) {
    localStorage.setItem("mebelpos_sync_version", String(pull.current_sync_version));
  }
  if (pull.shop) {
    localStorage.setItem("mebelpos_shop_meta", JSON.stringify(pull.shop));
  }
  localStorage.setItem("mebelpos_last_sync", new Date().toISOString());

  return {
    pushed,
    pulledProducts: (pull.products || []).length,
    smsBalance: pull.shop?.sms_balance,
  };
}
