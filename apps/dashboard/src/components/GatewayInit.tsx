"use client";

import { useEffect } from "react";
import { connectGateway } from "@/lib/ws";
import { gatewayClient } from "@/lib/gateway-client";
import { useConfigStore, useLeakStore } from "@/lib/stores";

export function GatewayInit() {
  const setConfig = useConfigStore((s) => s.setConfig);
  const setLeaks = useLeakStore((s) => s.setPending);

  useEffect(() => {
    connectGateway();
    gatewayClient.leaks().then((data) => setLeaks(data.leaks));
    gatewayClient.config().then((data) => {
      setConfig({
        provider: data.config.provider,
        model: data.config.model,
        ollamaStatus: data.config.ollamaStatus ?? null,
      });
    });
  }, [setConfig, setLeaks]);

  return null;
}
