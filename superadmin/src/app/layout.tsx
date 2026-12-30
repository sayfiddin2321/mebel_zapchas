import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SavdoPOS — Super Admin Panel",
  description: "Savdo do'konlari uchun markaziy SaaS boshqaruv paneli",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="uz">
      <body>{children}</body>
    </html>
  );
}
