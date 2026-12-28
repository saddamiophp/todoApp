import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Todo Web App",
  description: "Simple, accessible task management",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-white text-slate-900">{children}</body>
    </html>
  );
}
