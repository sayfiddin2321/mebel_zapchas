package uz.mebelpos.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.os.Build;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * MebelPOS Native Thermal & System Printer Plugin.
 * - Bluetooth Classic (SPP) 58mm / 80mm thermal printers (Xprinter, Rongta, Zywell, Goojprt...)
 * - Wi-Fi / LAN TCP 9100 ESC/POS thermal printers
 * - Android System Print Manager (USB OTG / Wi-Fi A4 / Save PDF)
 *
 * Uses monochrome raster bitmap (ESC/POS GS v 0) so Uzbek Latin (o', g'), Uzbek Cyrillic
 * (o', q, g', h) and Russian print razor-sharp on every thermal printer with zero encoding bugs.
 */
@CapacitorPlugin(
    name = "PosPrinter",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
            }
        )
    }
)
public class PosPrinterPlugin extends Plugin {
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    private boolean needsBluetoothRuntimePermission() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S;
    }

    private boolean hasBluetoothPermission() {
        if (!needsBluetoothRuntimePermission()) return true;
        return getPermissionState("bluetooth") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void listBluetoothPrinters(PluginCall call) {
        if (!hasBluetoothPermission()) {
            requestPermissionForAlias("bluetooth", call, "bluetoothListCallback");
            return;
        }
        performListBluetooth(call);
    }

    @PermissionCallback
    private void bluetoothListCallback(PluginCall call) {
        if (!hasBluetoothPermission()) {
            call.reject("Bluetooth ruxsati berilmadi. Telefon sozlamalaridan ruxsat bering.");
            return;
        }
        performListBluetooth(call);
    }

    @SuppressLint("MissingPermission")
    private void performListBluetooth(PluginCall call) {
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null) {
            call.reject("Ushbu qurilmada Bluetooth mavjud emas");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("Bluetooth o'chirilgan. Iltimos, telefonda Bluetooth ni yoqing.");
            return;
        }
        JSArray devices = new JSArray();
        Set<BluetoothDevice> bonded = adapter.getBondedDevices();
        if (bonded != null) {
            for (BluetoothDevice d : bonded) {
                JSObject obj = new JSObject();
                obj.put("name", d.getName() != null ? d.getName() : "Noma'lum qurilma");
                obj.put("address", d.getAddress());
                devices.put(obj);
            }
        }
        JSObject res = new JSObject();
        res.put("devices", devices);
        call.resolve(res);
    }

    @PluginMethod
    public void printBluetooth(PluginCall call) {
        if (!hasBluetoothPermission()) {
            requestPermissionForAlias("bluetooth", call, "bluetoothPrintCallback");
            return;
        }
        performPrintBluetooth(call);
    }

    @PermissionCallback
    private void bluetoothPrintCallback(PluginCall call) {
        if (!hasBluetoothPermission()) {
            call.reject("Bluetooth ruxsati berilmadi");
            return;
        }
        performPrintBluetooth(call);
    }

    @SuppressLint("MissingPermission")
    private void performPrintBluetooth(PluginCall call) {
        final String address = call.getString("address", "");
        final String text = call.getString("text", "");
        final int paperWidthMm = call.getInt("paperWidthMm", 58);
        final int copies = Math.max(1, Math.min(3, call.getInt("copies", 1)));

        if (address == null || address.trim().isEmpty()) {
            call.reject("Bluetooth printer tanlanmagan. Sozlamalardan printer tanlang.");
            return;
        }
        if (text == null || text.isEmpty()) {
            call.reject("Chek matni bo'sh");
            return;
        }

        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Bluetooth o'chirilgan. Avval Bluetooth ni yoqing.");
            return;
        }

        executor.execute(() -> {
            BluetoothSocket socket = null;
            try {
                BluetoothDevice device = adapter.getRemoteDevice(address.trim());
                try {
                    adapter.cancelDiscovery();
                } catch (Exception ignored) {
                }

                try {
                    socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                    socket.connect();
                } catch (IOException firstErr) {
                    // Ba'zi Xprinter / Rongta modellari uchun zaxira RFCOMM kanali
                    try {
                        if (socket != null) socket.close();
                    } catch (IOException ignored) {
                    }
                    Method m = device.getClass().getMethod("createRfcommSocket", int.class);
                    socket = (BluetoothSocket) m.invoke(device, 1);
                    socket.connect();
                }

                byte[] payload = buildEscPosRasterReceipt(text, paperWidthMm);
                OutputStream os = socket.getOutputStream();
                for (int c = 0; c < copies; c++) {
                    writeChunked(os, payload);
                    os.flush();
                    if (c + 1 < copies) {
                        Thread.sleep(450);
                    }
                }
                Thread.sleep(250);
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception e) {
                call.reject("Bluetooth printerga ulanib bo'lmadi: " + (e.getMessage() != null ? e.getMessage() : "Printer yoniqligini tekshiring"));
            } finally {
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                    }
                }
            }
        });
    }

    @PluginMethod
    public void printNetwork(PluginCall call) {
        final String host = call.getString("host", "");
        final int port = call.getInt("port", 9100);
        final String text = call.getString("text", "");
        final int paperWidthMm = call.getInt("paperWidthMm", 80);
        final int copies = Math.max(1, Math.min(3, call.getInt("copies", 1)));

        if (host == null || host.trim().isEmpty()) {
            call.reject("Wi-Fi printer IP manzili kiritilmagan");
            return;
        }
        if (text == null || text.isEmpty()) {
            call.reject("Chek matni bo'sh");
            return;
        }

        executor.execute(() -> {
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(host.trim(), port), 5000);
                byte[] payload = buildEscPosRasterReceipt(text, paperWidthMm);
                OutputStream os = socket.getOutputStream();
                for (int c = 0; c < copies; c++) {
                    writeChunked(os, payload);
                    os.flush();
                    if (c + 1 < copies) {
                        Thread.sleep(350);
                    }
                }
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception e) {
                call.reject("Wi-Fi printerga ulanib bo'lmadi (" + host + ":" + port + "): " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void printSystem(PluginCall call) {
        final String html = call.getString("html", "");
        final String jobName = call.getString("jobName", "SavdoPOS Chek");
        if (html == null || html.isEmpty()) {
            call.reject("Chop etish uchun ma'lumot yo'q");
            return;
        }

        getActivity().runOnUiThread(() -> {
            try {
                final WebView webView = new WebView(getContext());
                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        PrintManager printManager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                        if (printManager == null) {
                            call.reject("Tizim chop etish xizmati topilmadi");
                            return;
                        }
                        PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(jobName);
                        printManager.print(jobName, adapter, new PrintAttributes.Builder().build());
                        call.resolve(new JSObject().put("ok", true));
                    }
                });
                webView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception e) {
                call.reject("Chop etishda xato: " + e.getMessage());
            }
        });
    }

    private void writeChunked(OutputStream os, byte[] data) throws IOException, InterruptedException {
        int chunk = 1024;
        for (int offset = 0; offset < data.length; offset += chunk) {
            int len = Math.min(chunk, data.length - offset);
            os.write(data, offset, len);
            os.flush();
            Thread.sleep(15);
        }
    }

    /**
     * Matnni 1-bit TO'Q QORA (bold) rasmga chizib, ESC/POS GS v 0 formatiga aylantiradi.
     * 58 mm = 384 nuqta, 80 mm = 576 nuqta.
     * Do'kon nomi va JAMI qatori katta qalin shriftda, ajratuvchi chiziqlar qalin qora chiziq sifatida chiqadi.
     */
    private byte[] buildEscPosRasterReceipt(String text, int paperWidthMm) throws IOException {
        int widthPx = (paperWidthMm >= 72) ? 576 : 384;
        int padX = 6;
        int contentWidth = widthPx - padX * 2;
        float baseSize = (paperWidthMm >= 72) ? 25f : 23f;

        TextPaint bodyPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        bodyPaint.setColor(Color.BLACK);
        bodyPaint.setTypeface(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD));
        bodyPaint.setFakeBoldText(true);
        bodyPaint.setTextSize(baseSize);

        // 32 (58mm) yoki 44 (80mm) belgi aniq va yirik sig'ishi uchun shriftni moslash
        int maxCols = (paperWidthMm >= 72) ? 44 : 32;
        StringBuilder sample = new StringBuilder(maxCols);
        for (int i = 0; i < maxCols; i++) sample.append('M');
        float sampleWidth = bodyPaint.measureText(sample.toString());
        if (sampleWidth > contentWidth) {
            bodyPaint.setTextSize(baseSize * (contentWidth / sampleWidth));
        }

        TextPaint titlePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        titlePaint.setColor(Color.BLACK);
        titlePaint.setTypeface(Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD));
        titlePaint.setFakeBoldText(true);
        titlePaint.setTextSize(bodyPaint.getTextSize() * 1.48f);

        TextPaint grandPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        grandPaint.setColor(Color.BLACK);
        grandPaint.setTypeface(Typeface.create(Typeface.MONOSPACE, Typeface.BOLD));
        grandPaint.setFakeBoldText(true);
        grandPaint.setTextSize(bodyPaint.getTextSize() * 1.18f);

        Paint linePaint = new Paint();
        linePaint.setColor(Color.BLACK);
        linePaint.setStyle(Paint.Style.FILL);

        String[] rawLines = text.split("\n", -1);
        int[] lineHeights = new int[rawLines.length];
        StaticLayout[] layouts = new StaticLayout[rawLines.length];
        int totalHeight = 20;

        for (int i = 0; i < rawLines.length; i++) {
            String raw = rawLines[i];
            String trimmed = raw.trim();
            if (trimmed.length() >= 8 && (trimmed.matches("^=+$") || trimmed.matches("^-+$"))) {
                lineHeights[i] = 14;
                totalHeight += lineHeights[i];
                continue;
            }
            if (trimmed.isEmpty()) {
                lineHeights[i] = 12;
                totalHeight += lineHeights[i];
                continue;
            }
            TextPaint p;
            Layout.Alignment align = Layout.Alignment.ALIGN_NORMAL;
            String drawStr = raw;
            if (i == 0) {
                p = titlePaint;
                align = Layout.Alignment.ALIGN_CENTER;
                drawStr = trimmed;
            } else if (trimmed.startsWith("JAMI")) {
                p = grandPaint;
                // Agar kengaygan shriftda sig'masa oddiy bold paint ga tushiramiz
                if (p.measureText(drawStr) > contentWidth) p = bodyPaint;
            } else {
                p = bodyPaint;
            }
            StaticLayout sl;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                sl = StaticLayout.Builder
                    .obtain(drawStr, 0, drawStr.length(), p, contentWidth)
                    .setAlignment(align)
                    .setLineSpacing(4f, 1.08f)
                    .setIncludePad(false)
                    .build();
            } else {
                sl = new StaticLayout(drawStr, p, contentWidth, align, 1.08f, 4f, false);
            }
            layouts[i] = sl;
            lineHeights[i] = sl.getHeight() + (i == 0 ? 8 : 4);
            totalHeight += lineHeights[i];
        }

        int heightPx = Math.max(48, totalHeight + 24);
        Bitmap bmp = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        canvas.drawColor(Color.WHITE);

        int curY = 10;
        for (int i = 0; i < rawLines.length; i++) {
            String trimmed = rawLines[i].trim();
            if (layouts[i] == null) {
                if (trimmed.length() >= 8 && trimmed.matches("^=+$")) {
                    canvas.drawRect(padX, curY + 5, widthPx - padX, curY + 9, linePaint);
                } else if (trimmed.length() >= 8 && trimmed.matches("^-+$")) {
                    canvas.drawRect(padX, curY + 6, widthPx - padX, curY + 8, linePaint);
                }
                curY += lineHeights[i];
                continue;
            }
            canvas.save();
            canvas.translate(padX, curY);
            layouts[i].draw(canvas);
            canvas.restore();
            curY += lineHeights[i];
        }

        ByteArrayOutputStream out = new ByteArrayOutputStream();
        // ESC @ — printer reset
        out.write(new byte[]{0x1B, 0x40});

        int bytesPerRow = (widthPx + 7) / 8;
        int sliceHeight = 200;
        int[] pixels = new int[widthPx * heightPx];
        bmp.getPixels(pixels, 0, widthPx, 0, 0, widthPx, heightPx);
        bmp.recycle();

        for (int yStart = 0; yStart < heightPx; yStart += sliceHeight) {
            int h = Math.min(sliceHeight, heightPx - yStart);
            // GS v 0 m xL xH yL yH
            out.write(new byte[]{
                0x1D, 0x76, 0x30, 0x00,
                (byte) (bytesPerRow & 0xFF), (byte) ((bytesPerRow >> 8) & 0xFF),
                (byte) (h & 0xFF), (byte) ((h >> 8) & 0xFF)
            });
            for (int y = yStart; y < yStart + h; y++) {
                int rowOffset = y * widthPx;
                for (int xb = 0; xb < bytesPerRow; xb++) {
                    byte b = 0;
                    for (int bit = 0; bit < 8; bit++) {
                        int x = xb * 8 + bit;
                        if (x < widthPx) {
                            int color = pixels[rowOffset + x];
                            int r = (color >> 16) & 0xFF;
                            int g = (color >> 8) & 0xFF;
                            int bl = color & 0xFF;
                            int lum = (r * 30 + g * 59 + bl * 11) / 100;
                            // 215 chegarasi harflarni qalin va to'q qora qilib chiqaradi
                            if (lum < 215) {
                                b |= (byte) (0x80 >> bit);
                            }
                        }
                    }
                    out.write(b);
                }
            }
        }

        // Qog'ozni 4 qator surish va avtomatik kesish
        out.write(new byte[]{0x0A, 0x0A, 0x0A, 0x0A, 0x1D, 0x56, 0x42, 0x00});
        return out.toByteArray();
    }
}
