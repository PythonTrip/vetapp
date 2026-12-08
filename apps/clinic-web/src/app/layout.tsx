import type { Metadata } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./globals.css";
import { Toaster as SonnerToaster } from "@/shared/ui/sonner";
import { ThemeProvider } from "@/shared/providers/theme-provider";
import { QueryProvider } from "@/shared/providers/query-provider";
import { SurfaceBoundary } from "@/app/_components/surface-boundary";

export const metadata: Metadata = {
  title: "Vet Space — рабочее место ветеринарного нутрициолога",
  description:
    "Рабочее место ветеринарного нутрициолога: пациенты, рацион и оценка по FEDIAF 2025.",
  keywords: ["ветеринария", "нутрициология", "FEDIAF", "пациенты", "рацион"],
  authors: [{ name: "Vet Space" }],
  icons: { icon: "/logo.svg" },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <body
        className={`${GeistSans.variable} ${GeistMono.variable} h-dvh overflow-hidden antialiased bg-background text-foreground`}
      >
        <ThemeProvider
          attribute="class"
          defaultTheme="light"
          enableSystem
          disableTransitionOnChange
        >
          <QueryProvider>
            <SurfaceBoundary>{children}</SurfaceBoundary>
            <SonnerToaster richColors position="bottom-right" />
          </QueryProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
