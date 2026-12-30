import type { CapacitorConfig } from "@capacitor/cli";

// Universal APK: androidScheme="https" kamera/skaner uchun xavfsiz kontekst beradi,
// allowMixedContent + cleartext esa local Wi-Fi (http://) va production (https://) ikkalasini ham qo'llab-quvvatlaydi.
declare const process: { env: Record<string, string | undefined> };
const allowHttp = process.env.MEBELPOS_ALLOW_HTTP === "1" || process.env.MEBELPOS_TEST_APK === "1";

const config: CapacitorConfig = {
  appId: "uz.mebelpos.mobile",
  appName: "SavdoPOS",
  webDir: "dist",
  server: {
    androidScheme: "https",
    cleartext: allowHttp,
  },
  android: {
    allowMixedContent: allowHttp,
  },
};

export default config;
