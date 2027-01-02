import Dexie, { type Table } from "dexie";

export interface LocalUnit {
  client_uuid: string;
  id?: number;
  name: string;
  short_name: string;
}

export interface LocalCategory {
  client_uuid: string;
  id: number;
  name: string;
}

export interface LocalSupplier {
  client_uuid: string;
  id?: number;
  name: string;
  phone: string;
  company: string;
  balance: number;
}

export interface LocalProductConversion {
  id?: number;
  from_unit: number;
  from_unit_name: string;
  multiplier_to_base: number;
  sell_price_override?: number | null;
}

export interface LocalProduct {
  client_uuid: string;
  id?: number;
  name: string;
  barcode: string;
  category_id?: number | null;
  base_unit_id?: number;
  base_unit_name: string;
  price_currency?: "UZS" | "USD";
  cost_price: number | null;
  sell_price: number;
  wholesale_price?: number | null;
  cost_price_usd?: number | null;
  sell_price_usd?: number | null;
  wholesale_price_usd?: number | null;
  stock_qty: number;
  min_stock: number;
  warehouse_location: string;
  /** Qo'shimcha shtrix-kodlar: ",kod1,kod2," */
  extra_barcodes?: string;
  expiry_date?: string | null;
  is_quick_item?: boolean;
  attributes_note?: string;
  image_url?: string;
  conversions: LocalProductConversion[];
  updated_at: string;
}

export interface LocalCustomer {
  client_uuid: string;
  id?: number;
  full_name: string;
  phone: string;
  address: string;
  price_type: "RETAIL" | "WHOLESALE";
  credit_limit: number;
  active_debt: number;
}

export interface LocalSaleItem {
  id?: number;
  name: string;
  unit: string;
  quantity: number;
  returned_quantity: number;
  unit_price: number;
  subtotal: number;
}

export type PaymentType = "CASH" | "CARD" | "SPLIT" | "NASIYA" | "MIXED";

export interface LocalSale {
  client_uuid: string;
  id?: number;
  customer_name: string;
  customer_phone: string;
  payment_type: PaymentType;
  total_amount: number;
  discount_amount: number;
  paid_amount: number;
  paid_cash: number;
  paid_card: number;
  debt_amount: number;
  returned_amount: number;
  is_returned: boolean;
  sold_by_name: string;
  items: LocalSaleItem[];
  sold_at: string;
  synced: number;
}

export interface LocalDebt {
  client_uuid: string;
  id?: number;
  customer_name: string;
  customer_phone: string;
  customer_address?: string;
  sale_uuid?: string | null;
  items_summary: string;
  total_amount: number;
  initial_payment: number;
  remaining_amount: number;
  issued_date: string;
  due_date: string;
  status: string;
  payments?: Array<{ id: number; amount: string; payment_method: string; paid_at: string; received_by_name: string }>;
  scheduled_sms?: Array<{
    id?: number;
    sms_type: string;
    sms_type_display?: string;
    status: string;
    scheduled_for: string;
    sent_at?: string | null;
  }>;
  synced: number;
}

export interface LocalExpense {
  client_uuid: string;
  id?: number;
  category: string;
  amount: number;
  payment_method: string;
  note: string;
  occurred_at: string;
  synced: number;
}

export interface LocalAttendance {
  client_uuid: string;
  employee: number;
  date: string;
  check_in: string | null;
  check_out: string | null;
  status: string;
  late_minutes?: number;
  is_approved?: boolean;
  synced: number;
}

export interface LocalShift {
  client_uuid: string;
  id?: number;
  user: number;
  user_name: string;
  opened_at: string;
  opening_cash: number;
  closed_at: string | null;
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
  synced: number;
}

export interface LocalQuoteItem {
  id?: number;
  product_id?: number;
  product_name: string;
  warehouse_location?: string;
  unit_name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

export interface LocalQuote {
  client_uuid: string;
  id?: number;
  customer_name: string;
  customer_phone: string;
  status: "OPEN" | "RESERVED" | "CONVERTED" | "CANCELLED";
  is_reserved: boolean;
  valid_until: string;
  total_amount: number;
  discount_amount: number;
  note: string;
  created_by_name?: string;
  items: LocalQuoteItem[];
  created_at: string;
  synced: number;
}

export interface SyncQueueOp {
  id?: number;
  client_uuid: string;
  op_type: string;
  payload: Record<string, unknown>;
  status: "PENDING" | "FAILED";
  attempts: number;
  error_text?: string;
  created_at: string;
  /** Serverga yetib bormagan amalning mahalliy ta'siri: pull ma'lumoti ustiga qayta qo'yiladi. */
  stock_delta?: Record<string, number>;
  debt_delta?: Record<string, number>;
}

/** Hamma do'konlar uchun umumiy shtrix-kod bazasi (narx va qoldiqsiz). */
export interface CatalogItem {
  barcode: string;
  name: string;
  category_name: string;
  unit_short: string;
  image_url: string;
  source: string;
}

class MebelPOSDatabase extends Dexie {
  units!: Table<LocalUnit, string>;
  categories!: Table<LocalCategory, string>;
  suppliers!: Table<LocalSupplier, string>;
  products!: Table<LocalProduct, string>;
  customers!: Table<LocalCustomer, string>;
  sales!: Table<LocalSale, string>;
  debts!: Table<LocalDebt, string>;
  expenses!: Table<LocalExpense, string>;
  attendance!: Table<LocalAttendance, string>;
  shifts!: Table<LocalShift, string>;
  quotes!: Table<LocalQuote, string>;
  sync_queue!: Table<SyncQueueOp, number>;
  catalog!: Table<CatalogItem, string>;

  constructor() {
    super("mebelpos_offline_v1");
    this.version(1).stores({
      units: "client_uuid, id, short_name",
      products: "client_uuid, id, name, barcode, warehouse_location",
      customers: "client_uuid, id, phone, full_name",
      sales: "client_uuid, id, sold_at, payment_type, synced",
      debts: "client_uuid, id, due_date, status, synced",
      expenses: "client_uuid, id, created_at, synced",
      attendance: "client_uuid, date, synced",
      sync_queue: "++id, &client_uuid, status, created_at",
    });
    this.version(2)
      .stores({
        categories: "client_uuid, id, name",
        suppliers: "client_uuid, id, name",
        expenses: "client_uuid, id, occurred_at, synced",
        shifts: "client_uuid, id, opened_at",
      })
      .upgrade(async (tx) => {
        // Yangi maydonlar serverdan to'liq qayta yuklanadi; yuborilmagan navbat saqlanib qoladi
        await tx.table("sync_queue").where("status").equals("APPLIED").delete();
        await tx.table("sync_queue").toCollection().modify({ status: "PENDING", attempts: 0 });
        for (const name of ["units", "products", "customers", "sales", "debts", "expenses", "attendance"]) {
          await tx.table(name).clear();
        }
        localStorage.removeItem("mebelpos_sync_version");
      });
    // Nasiyaga manzil va chek bog'lanishi qo'shildi: bir marta to'liq qayta yuklanadi
    this.version(3).upgrade(() => localStorage.removeItem("mebelpos_sync_version"));
    // USD valyuta va Smeta / Zakaz (Bron) jadvali qo'shildi
    this.version(4)
      .stores({
        quotes: "client_uuid, id, status, valid_until, created_at",
      })
      .upgrade(() => localStorage.removeItem("mebelpos_sync_version"));
    // Umumiy shtrix-kod bazasi, yaroqlilik muddati va qo'shimcha kodlar: mahsulotlar bir marta qayta yuklanadi
    this.version(5)
      .stores({ catalog: "barcode" })
      .upgrade(() => localStorage.removeItem("mebelpos_sync_version"));
  }
}

export const db = new MebelPOSDatabase();

export const DATA_TABLES = [
  db.units, db.categories, db.suppliers, db.products, db.customers, db.sales, db.debts, db.expenses, db.attendance, db.shifts, db.quotes,
];

export function makeUuid(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Mahalliy yozuv bilan BIR tranzaksiyada chaqiring: biri saqlanib, ikkinchisi yo'qolib qolmasin. */
export async function enqueueOp(
  client_uuid: string,
  op_type: string,
  payload: Record<string, unknown>,
  effect: Pick<SyncQueueOp, "stock_delta" | "debt_delta"> = {}
) {
  await db.sync_queue.add({
    client_uuid,
    op_type,
    payload,
    status: "PENDING",
    attempts: 0,
    created_at: new Date().toISOString(),
    ...effect,
  });
}

/** Tahrirlash (upsert) uchun: navbatda shu UUID allaqachon bo'lsa yangilaydi, takroriy xato bermaydi. */
export async function enqueueUpsert(
  client_uuid: string,
  op_type: string,
  payload: Record<string, unknown>
) {
  const existing = await db.sync_queue.where("client_uuid").equals(client_uuid).first();
  if (existing?.id) {
    await db.sync_queue.update(existing.id, {
      op_type,
      payload: { ...existing.payload, ...payload },
      status: "PENDING",
      attempts: 0,
      error_text: undefined,
    });
  } else {
    await enqueueOp(client_uuid, op_type, payload);
  }
}

export async function clearOfflineDb() {
  await db.transaction("rw", [...DATA_TABLES, db.sync_queue], async () => {
    for (const table of [...DATA_TABLES, db.sync_queue]) await table.clear();
  });
}
