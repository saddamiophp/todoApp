import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Todo Web App",
  description: "Simple, accessible task management",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-white text-slate-900">
        {children}
        <footer className="mx-auto max-w-2xl p-8 text-sm text-slate-700">
          <nav aria-label="Legal">
            <Link href="/privacy" className="underline">
              Privacy Policy
            </Link>
            {" · "}
            <Link href="/terms" className="underline">
              Terms of Service
            </Link>
          </nav>
        </footer>
      </body>
    </html>
  );
}
