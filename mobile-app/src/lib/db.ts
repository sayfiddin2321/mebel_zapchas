import Dexie, { type Table } from "dexie";

export interface LocalUnit {
  client_uuid: string;
  id?: number;
  name: string;
  short_name: string;
}

export interface LocalProductConversion {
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
  base_unit_id?: number;
  base_unit_name: string;
  cost_price: number | null;
  sell_price: number;
  stock_qty: number;
  min_stock: number;
  warehouse_location: string;
  conversions: LocalProductConversion[];
  updated_at: string;
}

export interface LocalCustomer {
  client_uuid: string;
  id?: number;
  full_name: string;
  phone: string;
  address: string;
}

export interface LocalSale {
  client_uuid: string;
  id?: number;
  customer_name: string;
  customer_phone: string;
  payment_type: "CASH" | "CARD" | "NASIYA" | "MIXED";
  total_amount: number;
  paid_amount: number;
  debt_amount: number;
  items_summary: string;
  sold_at: string;
  synced: number;
}

export interface LocalDebt {
  client_uuid: string;
  id?: number;
  customer_name: string;
  customer_phone: string;
  items_summary: string;
  total_amount: number;
  initial_payment: number;
  remaining_amount: number;
  issued_date: string;
  due_date: string;
  status: string;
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
  created_at: string;
  synced: number;
}

export interface LocalAttendance {
  client_uuid: string;
  date: string;
  check_in: string | null;
  check_out: string | null;
  status: string;
  is_approved?: boolean;
  synced: number;
}

export interface SyncQueueOp {
  id?: number;
  client_uuid: string;
  op_type: string;
  payload: Record<string, unknown>;
  status: "PENDING" | "APPLIED" | "FAILED";
  error_text?: string;
  created_at: string;
}

class MebelPOSDatabase extends Dexie {
  units!: Table<LocalUnit, string>;
  products!: Table<LocalProduct, string>;
  customers!: Table<LocalCustomer, string>;
  sales!: Table<LocalSale, string>;
  debts!: Table<LocalDebt, string>;
  expenses!: Table<LocalExpense, string>;
  attendance!: Table<LocalAttendance, string>;
  sync_queue!: Table<SyncQueueOp, number>;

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
  }
}

export const db = new MebelPOSDatabase();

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

export async function enqueueOp(
  client_uuid: string,
  op_type: string,
  payload: Record<string, unknown>
) {
  await db.sync_queue.put({
    client_uuid,
    op_type,
    payload,
    status: "PENDING",
    created_at: new Date().toISOString(),
  });
}

export async function clearOfflineDb() {
  await Promise.all([
    db.units.clear(),
    db.products.clear(),
    db.customers.clear(),
    db.sales.clear(),
    db.debts.clear(),
    db.expenses.clear(),
    db.attendance.clear(),
    db.sync_queue.clear(),
  ]);
}
