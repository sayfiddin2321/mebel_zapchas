import { clearOfflineDb, DATA_TABLES, db, type LocalSale, type SyncQueueOp } from "./db";
import { syncCatalog } from "./catalog";
import { api, ApiError, clearTokens, getApiBase, hasSession, saveTokens, setApiBase } from "./api";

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
  can_give_discount: boolean;
  can_view_reports: boolean;
  can_view_cost_price: boolean;
}

export type Permission = Extract<keyof AuthUser, `can_${string}`>;

export const can = (user: AuthUser, perm: Permission) => user.role !== "EMPLOYEE" || Boolean(user[perm]);

export type ShopType = "BAZA" | "MARKET" | "DOKON";

export interface ShopMeta {
  name: string;
  shop_type?: ShopType;
  ai_enabled?: boolean;
  phone: string;
  address: string;
  usd_rate?: number;
  sms_balance: number;
  sms_enabled: boolean;
  allow_negative_stock: boolean;
  receipt_footer: string;
  subscription_expires_at: string | null;
  subscription_expired: boolean;
}

const USER_KEY = "mebelpos_mobile_user";
const VERSION_KEY = "mebelpos_sync_version";
const META_KEY = "mebelpos_shop_meta";
const PUSH_BATCH = 100;
const MAX_ATTEMPTS = 5;

function readJson<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") as T | null;
  } catch {
    return null;
  }
}

export const getSavedUser = () => readJson<AuthUser>(USER_KEY);
export const getShopMeta = () => readJson<ShopMeta>(META_KEY);
export const isSessionActive = () => Boolean(getSavedUser()) && hasSession();

export async function loginMobile(phone: string, password: string, customBase?: string): Promise<AuthUser> {
  if (customBase?.trim()) setApiBase(customBase);
  let res: Response;
  try {
    res = await fetch(`${getApiBase()}/auth/login/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: phone.trim(), password }),
    });
  } catch {
    throw new Error("Server bilan aloqa yo'q. Internetni tekshiring.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 429) throw new Error("Juda ko'p urinish. Bir daqiqadan keyin qayta urinib ko'ring.");
  if (!res.ok) throw new Error(data.detail || "Telefon raqami yoki parol noto'g'ri");
  const user = data.user as AuthUser;
  if (user.role === "SUPER_ADMIN" || !user.shop) throw new Error("Bu ilova do'kon egasi va xodimlar uchun.");

  const previous = getSavedUser();
  if (previous?.id !== user.id) {
    const waiting = await db.sync_queue.count();
    if (previous && waiting > 0) {
      throw new Error(`${previous.full_name}ning ${waiting} ta yuborilmagan amali bor. Avval o'sha foydalanuvchi kirib sinxronlasin.`);
    }
    await clearOfflineDb();
    for (const k of [VERSION_KEY, META_KEY, "mebelpos_cash_balance", "mebelpos_cart", "mebelpos_carts_v2", "mebelpos_last_sync"]) {
      localStorage.removeItem(k);
    }
  }
  saveTokens(data.access, data.refresh);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  await syncWithServer(previous?.id !== user.id, true).catch(() => undefined);
  return getSavedUser() ?? user;
}

export async function logoutMobile() {
  clearTokens();
  for (const key of [USER_KEY, VERSION_KEY, META_KEY, "mebelpos_last_sync", "mebelpos_cart", "mebelpos_carts_v2", "mebelpos_cash_balance"]) localStorage.removeItem(key);
  await clearOfflineDb();
}

export interface SyncResult {
  changed: boolean;
}

let running: Promise<SyncResult> | null = null;

/** Bir vaqtda faqat bitta sinxron ishlaydi: parallel yuborish tartibni buzadi. */
export function syncWithServer(fullPull = false, forceAttempt = false): Promise<SyncResult> {
  if (running) {
    return fullPull ? running.catch(() => undefined).then(() => syncWithServer(true, forceAttempt)) : running;
  }
  running = runSync(fullPull, forceAttempt).finally(() => {
    running = null;
  });
  return running;
}

async function runSync(fullPull: boolean, forceAttempt = false): Promise<SyncResult> {
  if (!hasSession()) return { changed: false };
  if (!forceAttempt && !navigator.onLine) return { changed: false };
  let pushed = false;
  try {
    pushed = await pushQueue();
  } catch (err) {
    // Obuna tugagan (403): navbat telefonda qoladi, ma'lumot o'qish davom etadi
    if (!(err instanceof ApiError && err.status === 403)) throw err;
  }
  const pulled = await pullChanges(fullPull);
  localStorage.setItem("mebelpos_last_sync", new Date().toISOString());
  void syncCatalog(getShopMeta()?.shop_type || "");
  return { changed: pushed || pulled };
}

interface PushResult {
  client_uuid: string;
  status: "APPLIED" | "ALREADY_APPLIED" | "FAILED";
  error?: string;
  retryable?: boolean;
}

async function pushQueue(): Promise<boolean> {
  let lastId = 0;
  let changed = false;
  for (;;) {
    const batch = await db.sync_queue
      .where("id").above(lastId)
      .filter((op) => op.status === "PENDING")
      .limit(PUSH_BATCH)
      .toArray();
    if (batch.length === 0) return changed;
    lastId = batch[batch.length - 1].id!;
    const data = await api<{ results: PushResult[] }>("/sync/push/", "POST", {
      device_id: deviceId(),
      operations: batch.map((op) => ({ client_uuid: op.client_uuid, type: op.op_type, payload: op.payload })),
    });
    const byUuid = new Map(data.results.map((r) => [r.client_uuid, r]));
    for (const op of batch) {
      const result = byUuid.get(op.client_uuid);
      if (!result) continue;
      changed = true;
      if (result.status !== "FAILED") {
        await db.sync_queue.delete(op.id!);
      } else {
        const attempts = (op.attempts || 0) + 1;
        const keepTrying = result.retryable && attempts < MAX_ATTEMPTS;
        await db.sync_queue.update(op.id!, {
          attempts,
          status: keepTrying ? "PENDING" : "FAILED",
          error_text: result.error || "Xatolik",
        });
      }
    }
  }
}

function deviceId(): string {
  let id = localStorage.getItem("mebelpos_device_id");
  if (!id) {
    id = `app-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem("mebelpos_device_id", id);
  }
  return id;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const num = (v: unknown) => Number(v || 0);
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function saleFromServer(s: Row): LocalSale {
  return {
    client_uuid: s.client_uuid,
    id: s.id,
    customer_name: s.customer_name || "Naqd mijoz",
    customer_phone: s.customer_phone || "",
    payment_type: s.payment_type,
    total_amount: num(s.total_amount),
    discount_amount: num(s.discount_amount),
    paid_amount: num(s.paid_amount),
    paid_cash: num(s.paid_cash),
    paid_card: num(s.paid_card),
    debt_amount: num(s.debt_amount),
    returned_amount: num(s.returned_amount),
    is_returned: Boolean(s.is_returned),
    sold_by_name: s.sold_by_name || "",
    items: (s.items || []).map((i: Row) => ({
      id: i.id,
      name: i.product_name,
      unit: i.unit_name,
      quantity: num(i.quantity),
      returned_quantity: num(i.returned_quantity),
      unit_price: num(i.unit_price),
      subtotal: num(i.subtotal),
    })),
    sold_at: s.sold_at || s.created_at,
    synced: 1,
  };
}

async function pullChanges(fullPull: boolean): Promise<boolean> {
  let since = fullPull ? 0 : Number(localStorage.getItem(VERSION_KEY) || 0);
  let resetFirst = since === 0;
  let changed = false;
  for (;;) {
    const pull = await api<Row>(`/sync/pull/?since_version=${since}`);
    const permsBefore = localStorage.getItem(USER_KEY);
    const permsAfter = JSON.stringify(pull.user);
    changed = (await applyPull(pull, resetFirst)) || changed || permsBefore !== permsAfter;
    resetFirst = false;
    localStorage.setItem(META_KEY, JSON.stringify(pull.shop));
    localStorage.setItem(USER_KEY, permsAfter);
    if (since > 0 && permsBefore && permsBefore !== permsAfter) {
      // Ruxsatlar o'zgardi: ko'rinadigan ma'lumot doirasi ham o'zgaradi
      since = 0;
      resetFirst = true;
      continue;
    }
    since = Number(pull.current_sync_version);
    localStorage.setItem(VERSION_KEY, String(since));
    if (!pull.has_more) return changed;
  }
}

function sumEffects(ops: SyncQueueOp[], key: "stock_delta" | "debt_delta"): Record<string, number> {
  const total: Record<string, number> = {};
  for (const op of ops) {
    for (const [uuid, delta] of Object.entries(op[key] || {})) total[uuid] = (total[uuid] || 0) + delta;
  }
  return total;
}

async function applyPull(pull: Row, reset: boolean): Promise<boolean> {
  let touched = 0;
  await db.transaction("rw", [...DATA_TABLES, db.sync_queue], async () => {
    if (reset) {
      // Serverga chiqmagan yozuvlar (id yo'q) saqlanadi
      for (const table of DATA_TABLES) {
        await (table as typeof db.products).filter((row) => row.id !== undefined || (row as Row).synced === 1).delete();
      }
    }
    const waiting = await db.sync_queue.where("status").equals("PENDING").toArray();
    const stock = sumEffects(waiting, "stock_delta");
    const debt = sumEffects(waiting, "debt_delta");
    const save = async (name: string, table: { bulkPut: (rows: never[]) => Promise<unknown> }, map: (r: Row) => unknown) => {
      const rows = ((pull[name] || []) as Row[]).map(map) as never[];
      touched += rows.length;
      if (rows.length) await table.bulkPut(rows);
    };

    await save("units", db.units, (u) => ({ client_uuid: u.client_uuid, id: u.id, name: u.name, short_name: u.short_name }));
    await save("categories", db.categories, (c) => ({ client_uuid: c.client_uuid, id: c.id, name: c.name }));
    await save("suppliers", db.suppliers, (s) => ({
      client_uuid: s.client_uuid, id: s.id, name: s.name, phone: s.phone, company: s.company, balance: num(s.balance),
    }));
    await save("products", db.products, (p) => ({
      client_uuid: p.client_uuid,
      id: p.id,
      name: p.name,
      barcode: p.barcode || "",
      category_id: p.category,
      base_unit_id: p.base_unit,
      base_unit_name: p.base_unit_name || "dona",
      price_currency: p.price_currency === "USD" ? "USD" : "UZS",
      cost_price: numOrNull(p.cost_price),
      sell_price: num(p.sell_price),
      wholesale_price: numOrNull(p.wholesale_price),
      cost_price_usd: numOrNull(p.cost_price_usd),
      sell_price_usd: numOrNull(p.sell_price_usd),
      wholesale_price_usd: numOrNull(p.wholesale_price_usd),
      stock_qty: num(p.stock_qty) + (stock[p.client_uuid] || 0),
      min_stock: num(p.min_stock),
      warehouse_location: p.warehouse_location || "",
      extra_barcodes: String(p.extra_barcodes || ""),
      expiry_date: (p.expiry_date as string | null) ?? null,
      is_quick_item: Boolean(p.is_quick_item),
      attributes_note: String(p.attributes_note || ""),
      image_url: String(p.image_url || ""),
      conversions: (p.conversions || []).map((c: Row) => ({
        id: c.id,
        from_unit: c.from_unit,
        from_unit_name: c.from_unit_name,
        multiplier_to_base: num(c.multiplier_to_base),
        sell_price_override: numOrNull(c.sell_price_override),
      })),
      updated_at: p.updated_at,
    }));
    await save("customers", db.customers, (c) => ({
      client_uuid: c.client_uuid,
      id: c.id,
      full_name: c.full_name,
      phone: c.phone,
      address: c.address || "",
      price_type: c.price_type || "RETAIL",
      credit_limit: num(c.credit_limit),
      active_debt: num(c.active_debt),
    }));
    await save("sales", db.sales, saleFromServer);
    await save("debts", db.debts, (d) => {
      const remaining = Math.max(0, num(d.remaining_amount) + (debt[d.client_uuid] || 0));
      return {
        client_uuid: d.client_uuid,
        id: d.id,
        customer_name: d.customer_name || "",
        customer_phone: d.customer_phone || "",
        customer_address: d.customer_address || "",
        sale_uuid: d.sale_uuid ?? null,
        items_summary: d.items_summary || "",
        total_amount: num(d.total_amount),
        initial_payment: num(d.initial_payment),
        remaining_amount: remaining,
        issued_date: d.issued_date,
        due_date: d.due_date,
        status: remaining === 0 && d.status !== "CANCELLED" ? "PAID" : d.status,
        payments: d.payments || [],
        scheduled_sms: d.scheduled_sms || [],
        synced: 1,
      };
    });
    await save("expenses", db.expenses, (e) => ({
      client_uuid: e.client_uuid, id: e.id, category: e.category, amount: num(e.amount), payment_method: e.payment_method,
      note: e.note || "", occurred_at: e.occurred_at, synced: 1,
    }));
    for (const a of (pull.attendance || []) as Row[]) {
      // Offline yozuv server yozuviga almashadi (kalit: xodim + sana)
      await db.attendance.where("date").equals(a.date).filter((x) => x.employee === a.employee).delete();
    }
    await save("attendance", db.attendance, (a) => ({
      client_uuid: a.client_uuid, employee: a.employee, date: a.date, check_in: a.check_in, check_out: a.check_out,
      status: a.status, late_minutes: a.late_minutes, is_approved: a.is_approved, synced: 1,
    }));
    await save("shifts", db.shifts, (s) => ({
      client_uuid: s.client_uuid, id: s.id, user: s.user, user_name: s.user_name, opened_at: s.opened_at,
      opening_cash: num(s.opening_cash), closed_at: s.closed_at, expected_cash: numOrNull(s.expected_cash),
      counted_cash: numOrNull(s.counted_cash), difference: numOrNull(s.difference), synced: 1,
    }));
    await save("quotes", db.quotes, (q) => ({
      client_uuid: q.client_uuid,
      id: q.id,
      customer_name: q.customer_name || "",
      customer_phone: q.customer_phone || "",
      status: q.status || "OPEN",
      is_reserved: Boolean(q.is_reserved),
      valid_until: q.valid_until || "",
      total_amount: num(q.total_amount),
      discount_amount: num(q.discount_amount),
      note: q.note || "",
      created_by_name: q.created_by_name || "",
      items: ((q.items || []) as Row[]).map((i) => ({
        id: i.id,
        product_id: i.product,
        product_name: i.product_name,
        warehouse_location: i.warehouse_location || "",
        unit_name: i.unit_name,
        quantity: num(i.quantity),
        unit_price: num(i.unit_price),
        subtotal: num(i.subtotal),
      })),
      created_at: q.created_at,
      synced: 1,
    }));

    for (const [name, uuids] of Object.entries((pull.deleted_uuids || {}) as Record<string, string[]>)) {
      const table = DATA_TABLES.find((t) => t.name === name);
      touched += uuids.length;
      if (table && uuids.length) await (table as typeof db.products).bulkDelete(uuids);
    }
  });
  return touched > 0;
}

/** Server rad etgan amalni navbatdan olib tashlaydi va mahalliy ta'sirini to'liq sinxron bilan bekor qiladi. */
export async function discardOp(op: SyncQueueOp) {
  await db.transaction("rw", [db.sync_queue, db.sales, db.debts, db.expenses, db.products, db.shifts, db.quotes], async () => {
    await db.sync_queue.delete(op.id!);
    if (op.op_type === "sale_create") {
      await db.sales.delete(op.client_uuid);
      const debtUuid = op.payload.debt_client_uuid as string | null;
      if (debtUuid) await db.debts.delete(debtUuid);
    }
    if (op.op_type === "quote_create") await db.quotes.delete(op.client_uuid);
    if (op.op_type === "expense_create") await db.expenses.delete(op.client_uuid);
    if (op.op_type === "shift_open") await db.shifts.delete(op.client_uuid);
    if (op.op_type === "product_upsert") await db.products.delete(op.client_uuid);
  });
  await syncWithServer(true);
}

export async function retryFailed() {
  await db.sync_queue.where("status").equals("FAILED").modify({ status: "PENDING", attempts: 0 });
  await syncWithServer();
}
