import { useEffect, useState } from "react";
import { Bluetooth, Check, Printer, RefreshCw, Wifi } from "lucide-react";
import {
  getPrinterConfig,
  isElectronDesktop,
  isNativeAndroid,
  listDesktopPrinters,
  listPairedBluetoothPrinters,
  printTestReceipt,
  savePrinterConfig,
  type BluetoothPrinterDevice,
  type DesktopPrinterDevice,
  type PrinterConfig,
  type PrinterMode,
} from "../lib/printer";
import type { PaperWidth } from "../lib/receipt";
import { getShopMeta } from "../lib/sync";
import { Btn, Field, inputCls, toast, useBusy } from "./ui";

const MODES: { id: PrinterMode; label: string; desc: string; androidOnly?: boolean }[] = [
  { id: "BLUETOOTH", label: "Bluetooth", desc: "Xprinter / 58-80mm (APK)", androidOnly: true },
  { id: "NETWORK", label: "Wi-Fi / LAN", desc: "IP manzil (9100 port)", androidOnly: true },
  { id: "SYSTEM", label: "Tizim (USB/A4)", desc: "Kompyuter, USB, Wi-Fi" },
  { id: "RAWBT", label: "RawBT", desc: "RawBT ilovasi orqali", androidOnly: true },
];

const PAPERS: { value: PaperWidth; label: string }[] = [
  { value: 58, label: "58 mm" },
  { value: 80, label: "80 mm" },
  { value: 210, label: "A4" },
];

export default function PrinterSettingsPanel({ onChanged }: { onChanged?: (cfg: PrinterConfig) => void }) {
  const native = isNativeAndroid();
  const desktop = isElectronDesktop();
  const [cfg, setCfg] = useState<PrinterConfig>(getPrinterConfig);
  const [devices, setDevices] = useState<BluetoothPrinterDevice[]>([]);
  const [winPrinters, setWinPrinters] = useState<DesktopPrinterDevice[]>([]);
  const [searched, setSearched] = useState(false);
  const { busy, run } = useBusy();

  useEffect(() => {
    if (desktop) {
      listDesktopPrinters().then(setWinPrinters).catch(() => undefined);
    }
  }, [desktop]);

  const update = (patch: Partial<PrinterConfig>) => {
    const next = savePrinterConfig(patch);
    setCfg(next);
    onChanged?.(next);
  };

  const scanBluetooth = () =>
    run(async () => {
      const list = await listPairedBluetoothPrinters();
      setDevices(list);
      setSearched(true);
      if (list.length === 0) {
        toast("Ulangan Bluetooth qurilmalar topilmadi. Avval telefon Bluetooth sozlamalaridan printerni ulang.", true);
      } else {
        toast(`${list.length} ta Bluetooth qurilma topildi`);
      }
    });

  const testPrint = () =>
    run(async () => {
      const shop = getShopMeta();
      await printTestReceipt(shop?.name || "SavdoPOS");
      toast("Sinov cheki printerga yuborildi!");
    });

  const visibleModes = native ? MODES : MODES.filter((m) => !m.androidOnly || m.id === cfg.mode);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="w-8 h-8 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center">
            <Printer className="w-4 h-4" />
          </span>
          <div>
            <div className="text-sm font-bold text-slate-900">Chek printeri (58mm / 80mm / A4)</div>
            <div className="text-[11px] text-slate-500">
              {native
                ? "Telefondan Bluetooth, Wi-Fi yoki USB orqali to'q qora chek"
                : desktop
                  ? "Windows Desktop: so'ramasdan to'g'ridan-to'g'ri standart printerga chiqaradi"
                  : "Brauzerda chek formati (so'ramasdan chiqarish uchun Desktop dasturidan foydalaning)"}
            </div>
          </div>
        </div>
      </div>

      {/* Printer turi */}
      {visibleModes.length > 1 && (
        <div className="grid grid-cols-2 gap-1.5">
          {visibleModes.map((m) => {
            const active = cfg.mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => update({ mode: m.id })}
                className={`text-left p-2.5 rounded-2xl border transition ${
                  active ? "border-brand-600 bg-brand-50/70 ring-1 ring-brand-500" : "border-slate-200 bg-slate-50/60 hover:bg-white"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`text-xs font-bold ${active ? "text-brand-800" : "text-slate-800"}`}>{m.label}</span>
                  {active && <Check className="w-3.5 h-3.5 text-brand-600" />}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 leading-tight">{m.desc}</div>
              </button>
            );
          })}
        </div>
      )}

      {/* Qog'oz eni va nusxa soni */}
      <div className="grid grid-cols-[1.3fr_1fr] gap-2.5">
        <div>
          <span className="block text-xs font-semibold text-slate-600 mb-1">Qog&apos;oz formati</span>
          <div className="grid grid-cols-3 gap-1.5">
            {PAPERS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => update({ paperWidth: p.value })}
                className={`py-2 rounded-xl text-xs font-bold transition ${
                  cfg.paperWidth === p.value ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className="block text-xs font-semibold text-slate-600 mb-1">Nusxa soni</span>
          <div className="grid grid-cols-2 gap-1.5">
            {([1, 2] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => update({ copies: c })}
                className={`py-2 rounded-xl text-xs font-bold transition ${
                  cfg.copies === c ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {c} nusxa
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Windows Desktop: kompyuterdagi printerlardan birini tanlash */}
      {desktop && (
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5 min-w-0">
              <Printer className="w-4 h-4 text-brand-600 shrink-0" />
              <span className="truncate">
                {cfg.desktopPrinter ? `Tanlangan: ${cfg.desktopPrinter}` : "Avtomatik (Xprinter / standart printer)"}
              </span>
            </div>
            <button
              type="button"
              onClick={() => listDesktopPrinters().then(setWinPrinters)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white border border-slate-200 hover:border-brand-300 text-xs font-bold text-slate-700 shrink-0"
            >
              <RefreshCw className="w-3 h-3" /> Yangilash
            </button>
          </div>
          {winPrinters.length > 0 && (
            <div className="space-y-1 max-h-44 overflow-y-auto">
              <button
                type="button"
                onClick={() => {
                  update({ desktopPrinter: "" });
                  toast("Avtomatik printer tanlandi");
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left text-xs font-bold transition ${
                  !cfg.desktopPrinter ? "border-emerald-500 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-white hover:border-brand-300"
                }`}
              >
                <span>Avtomatik (Xprinter / standart)</span>
                {!cfg.desktopPrinter && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
              </button>
              {winPrinters.map((p) => {
                const selected = cfg.desktopPrinter === p.name;
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => {
                      update({ desktopPrinter: p.name });
                      toast(`${p.displayName} asosiy chek printeri qilib tanlandi`);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition ${
                      selected ? "border-emerald-500 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-white hover:border-brand-300"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate">{p.displayName}</div>
                      {p.isDefault && <div className="text-[10px] text-slate-400">Windows standart printeri</div>}
                    </div>
                    {selected && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Bluetooth tanlash (Android APK) */}
      {cfg.mode === "BLUETOOTH" && native && (
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5 min-w-0">
              <Bluetooth className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="truncate">{cfg.btName ? `Tanlangan: ${cfg.btName}` : "Bluetooth printer tanlanmagan"}</span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={scanBluetooth}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} /> Qidirish
            </button>
          </div>
          <p className="text-[11px] text-slate-500">
            1) Avval telefonning Bluetooth sozlamasidan printerni ulang (kod odatda <b>0000</b> yoki <b>1234</b>). 2) So&apos;ng «Qidirish» ni bosib printerni tanlang.
          </p>
          {devices.length > 0 && (
            <div className="space-y-1.5 max-h-44 overflow-y-auto">
              {devices.map((d) => {
                const selected = cfg.btAddress === d.address;
                return (
                  <button
                    key={d.address}
                    type="button"
                    onClick={() => {
                      update({ btAddress: d.address, btName: d.name });
                      toast(`${d.name} asosiy printer qilib tanlandi`);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-left transition ${
                      selected ? "border-emerald-500 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-white hover:border-brand-300"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate">{d.name}</div>
                      <div className="text-[10px] text-slate-400 font-mono">{d.address}</div>
                    </div>
                    {selected && <Check className="w-4 h-4 text-emerald-600 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
          {searched && devices.length === 0 && (
            <div className="text-xs text-amber-700 bg-amber-50 rounded-xl px-3 py-2">
              Ulangan Bluetooth printer topilmadi. Telefon sozlamalaridan Bluetooth orqali printerni ulab, yana «Qidirish» ni bosing.
            </div>
          )}
        </div>
      )}

      {/* Wi-Fi / LAN printer (IP:9100) */}
      {cfg.mode === "NETWORK" && native && (
        <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
          <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
            <Wifi className="w-4 h-4 text-brand-600" /> Wi-Fi / LAN termoprinter (ESC/POS)
          </div>
          <div className="grid grid-cols-[1fr_92px] gap-2">
            <Field label="Printer IP manzili">
              <input
                value={cfg.netHost}
                onChange={(e) => update({ netHost: e.target.value })}
                placeholder="192.168.1.200"
                className={inputCls}
              />
            </Field>
            <Field label="Port">
              <input
                type="number"
                value={cfg.netPort}
                onChange={(e) => update({ netPort: Number(e.target.value) || 9100 })}
                className={inputCls}
              />
            </Field>
          </div>
        </div>
      )}

      {cfg.mode === "RAWBT" && native && (
        <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-2xl px-3 py-2.5">
          RawBT rejimida telefonda <b>RawBT</b> ilovasi o&apos;rnatilgan bo&apos;lishi kerak. Tavsiya: to&apos;g&apos;ridan-to&apos;g&apos;ri <b>Bluetooth</b> rejimidan foydalaning (qo&apos;shimcha ilovasiz ishlaydi!).
        </div>
      )}

      {/* Avto-chop etish */}
      <label className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200/80 cursor-pointer">
        <div>
          <div className="text-xs font-bold text-emerald-950">Savdo tugashi bilan darhol chek chiqarish</div>
          <div className="text-[11px] text-emerald-700">Qo&apos;shimcha so&apos;ramasdan to&apos;g&apos;ridan-to&apos;g&apos;ri printerga yuboradi</div>
        </div>
        <input
          type="checkbox"
          className="w-5 h-5 accent-brand-600 shrink-0"
          checked={cfg.autoPrint}
          onChange={(e) => update({ autoPrint: e.target.checked })}
        />
      </label>

      <Btn tone="gray" disabled={busy} onClick={testPrint}>
        <Printer className="w-4 h-4" /> Sinov cheki chiqarish
      </Btn>
    </div>
  );
}
