import type { Metadata, Viewport } from "next";
import { Cinzel, Cormorant_Garamond, IBM_Plex_Mono, Inter } from "next/font/google";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Providers } from "@/components/Providers";
import "./globals.css";

const display = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  style: ["normal", "italic"],
  variable: "--font-display",
  display: "swap",
});
const brand = Cinzel({ subsets: ["latin"], weight: ["600"], variable: "--font-brand", display: "swap" });
const body = Inter({ subsets: ["latin"], variable: "--font-body", display: "swap" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Stonkwell: earn the fees on tokenized stock trading",
  description:
    "Deposit USDC into a Well. Stonkwell provides liquidity for tokenized stocks on Elysium, pays 70% of trading fees to depositors, and burns $WELL with the rest.",
};

export const viewport: Viewport = { themeColor: "#070b1f" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${brand.variable} ${body.variable} ${mono.variable}`}>
      <body>
        <Providers>
          <Header />
          <main>{children}</main>
          <footer className="footer">
            <span>Stonkwell. Independent software, not affiliated with Kinetiq, Uniswap or any issuer.</span>
            <span className="num">Elysium · Uniswap v4</span>
          </footer>
        </Providers>
      </body>
    </html>
  );
}
