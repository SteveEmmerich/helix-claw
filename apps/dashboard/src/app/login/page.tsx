"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export default function LoginPage() {
  const [token, setToken] = useState("");
  const [saved, setSaved] = useState(false);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 rounded-xl border border-panel2 bg-panel p-6">
      <div className="text-lg font-semibold">Login</div>
      <p className="text-sm text-muted">Enter your access token to continue.</p>
      <input
        value={token}
        onChange={(e) => setToken(e.target.value)}
        placeholder="Token"
        className="rounded-md border border-panel2 bg-panel2 px-3 py-2 text-sm"
      />
      <Button
        onClick={() => {
          if (!token.trim()) return;
          localStorage.setItem("helixclaw_token", token);
          setSaved(true);
        }}
      >
        Save Token
      </Button>
      {saved ? <div className="text-xs text-accent">Token saved.</div> : null}
    </div>
  );
}
