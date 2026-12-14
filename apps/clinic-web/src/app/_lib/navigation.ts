"use client";

export type AppSection = "today" | "patients" | "messages" | "schedule" | "encounter" | "nutrition" | "settings";

export function sectionFromPathname(pathname: string): AppSection | null {
  if (pathname === "/") return "today";
  if (pathname === "/patients" || pathname.startsWith("/patients/")) return "patients";
  if (pathname === "/messages" || pathname.startsWith("/messages/")) return "messages";
  if (pathname === "/schedule" || pathname.startsWith("/schedule/")) return "schedule";
  if (pathname === "/encounter" || pathname.startsWith("/encounter/")) return "encounter";
  if (pathname === "/nutrition" || pathname.startsWith("/nutrition/")) return "nutrition";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  return null;
}
