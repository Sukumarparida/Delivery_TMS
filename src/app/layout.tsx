import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Dellivery NDR Rescue",
  description:
    "Automated COD NDR rescue orchestration, multilingual customer chat, idempotent TMS write-back, and ops console.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-slate-50 text-slate-900 antialiased">
        {children}
      </body>
    </html>
  );
}
