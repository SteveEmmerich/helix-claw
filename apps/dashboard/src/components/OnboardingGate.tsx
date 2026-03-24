"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

const FLAG = "helixclaw_onboarded";

export function OnboardingGate() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (pathname === "/onboarding") return;
    try {
      const onboarded = window.localStorage.getItem(FLAG);
      if (!onboarded) {
        router.replace("/onboarding");
      }
    } catch {
      // ignore storage errors, allow normal navigation
    }
  }, [pathname, router]);

  return null;
}
