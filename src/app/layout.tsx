import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "NovaCommerce Ops Control Center", description: "Customer Operations Control Center" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
