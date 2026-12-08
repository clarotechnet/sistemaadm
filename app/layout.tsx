import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL ?? "http://localhost:3000"),
  title: { default: "RH TechNET", template: "%s | RH TechNET" },
  description: "Sistema seguro para controle administrativo, folha de pagamento, benefícios e PDFs.",
  icons: { icon: "/favicon.png", shortcut: "/favicon.png" },
  openGraph: { title: "RH TechNET", description: "Folha, benefícios e documentos em um só lugar.", images: [{ url: "/og.png", width: 1731, height: 909, alt: "RH TechNET" }] },
  twitter: { card: "summary_large_image", title: "RH TechNET", description: "Folha, benefícios e documentos em um só lugar.", images: ["/og.png"] },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="pt-BR"><body>{children}</body></html>;
}
