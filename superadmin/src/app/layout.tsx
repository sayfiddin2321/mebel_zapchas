import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "MebelPOS — Super Admin Panel",
  description: "Mebel zapchastlari do'konlari uchun markaziy SaaS boshqaruv paneli",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="uz">
      <body>{children}</body>
    </html>
  );
}
