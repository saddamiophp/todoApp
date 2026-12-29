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
        {/* REQ-029: ES5-only check so even very old browsers can show a readable message. */}
        <div
          id="unsupported-browser"
          role="alert"
          hidden
          className="border-b border-amber-700 bg-amber-100 p-4 text-amber-950"
        >
          Your browser is too old to run this app. Please update your browser, or open this site in
          a current version of Chrome, Edge, Firefox or Safari.
        </div>
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var ok=window.fetch&&window.Promise&&Object.assign&&window.CSS&&CSS.supports&&CSS.supports('display','grid')&&CSS.supports('color','var(--a)');if(!ok){document.getElementById('unsupported-browser').hidden=false;}}catch(e){document.getElementById('unsupported-browser').hidden=false;}})();",
          }}
        />
        <noscript>
          <p className="border-b border-amber-700 bg-amber-100 p-4 text-amber-950">
            This app needs JavaScript. Please turn it on in your browser settings.
          </p>
        </noscript>
        {children}
        <footer className="mx-auto max-w-5xl px-4 py-6 text-sm text-slate-700">
          <nav aria-label="Legal">
            <Link href="/privacy" className="inline-flex min-h-11 items-center px-1 underline">
              Privacy Policy
            </Link>
            {" · "}
            <Link href="/terms" className="inline-flex min-h-11 items-center px-1 underline">
              Terms of Service
            </Link>
          </nav>
        </footer>
      </body>
    </html>
  );
}
