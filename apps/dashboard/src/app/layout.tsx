import "./globals.css";
import type { ReactNode } from "react";
import { Sidebar } from "@/components/Sidebar";
import { GatewayInit } from "@/components/GatewayInit";
import { OnboardingGate } from "@/components/OnboardingGate";
import { ToastHost } from "@/components/ToastHost";
import { LeakNotificationHost } from "@/components/LeakNotification";

export const metadata = {
  title: "HelixClaw Dashboard",
  description: "Proof-of-concept autonomous agent dashboard",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-bg text-text">
        <OnboardingGate />
        <GatewayInit />
        <ToastHost />
        <LeakNotificationHost />
        <div className="flex min-h-screen">
          <Sidebar />
          <main className="flex-1 p-6">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">{children}</div>
          </main>
        </div>
      </body>
    </html>
  );
}
