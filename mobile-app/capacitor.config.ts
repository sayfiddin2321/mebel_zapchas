import type { CapacitorConfig } from "@capacitor/cli";

// Sinov APK do'kondagi Wi-Fi ichida http:// serverga ulanadi. Haqiqiy relizda faqat HTTPS.
declare const process: { env: Record<string, string | undefined> };
const isTest = process.env.MEBELPOS_TEST_APK === "1";

const config: CapacitorConfig = {
  appId: isTest ? "uz.mebelpos.mobile.test" : "uz.mebelpos.mobile",
  appName: isTest ? "MebelPOS Sinov" : "MebelPOS",
  webDir: "dist",
  server: isTest ? { androidScheme: "http", cleartext: true } : { androidScheme: "https" },
};

export default config;
