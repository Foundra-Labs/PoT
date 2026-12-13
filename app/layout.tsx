import './deep-launch.css';
import type { Metadata } from "next";
import "./globals.css";
import "./proof.css";
import "./console.css";
import "./workspace.css";
import "./research.css";
import "./wire.css";
import { env } from 'cloudflare:workers';
import WalletSessionBoundary from '@/components/wallet-session-boundary';
import { isPublicAlpha } from '@/lib/proof/public-alpha.mjs';

export const metadata: Metadata = {
  title: "Proof of Touch",
  description: "Investigate Solana launches, trace wallet transfers to later sales, and inspect the finalized transaction receipts.",
  icons: {
    icon: "/proof-mark.png",
    shortcut: "/proof-mark.png",
  },
};

export const viewport = {
  themeColor: "#090D0C",
  colorScheme: "dark" as const,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-staging={env.POT_STAGING_GATE === '1' ? '1' : undefined} style={{ colorScheme: 'dark' }}>
      <body className="antialiased">{isPublicAlpha(env) ? children : <WalletSessionBoundary>{children}</WalletSessionBoundary>}</body>
    </html>
  );
}
