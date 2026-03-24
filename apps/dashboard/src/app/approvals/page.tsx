"use client";

import { useEffect, useState } from "react";
import { ApprovalCard } from "@/components/ApprovalCard";
import { gatewayClient } from "@/lib/gateway-client";
import { useApprovals } from "@/lib/stores";

export default function ApprovalsPage() {
  const { pending: approvals, removingIds } = useApprovals();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    gatewayClient
      .approvals()
      .then(() => {
        if (!alive) return;
        setLoading(false);
      })
      .catch(() => {
        if (!alive) return;
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div className="flex flex-col gap-6">
      <div className="text-lg font-semibold">Approval Queue</div>
      {loading ? <div className="text-sm text-muted">Loading approvals…</div> : null}
      {approvals.length === 0 && !loading ? (
        <div className="text-sm text-muted">No pending approvals.</div>
      ) : null}
      {approvals.map((approval) => (
        <ApprovalCard
          key={approval.id}
          id={approval.id}
          title={approval.dryRun.summary}
          details={approval.dryRun.details ?? ""}
          createdAt={approval.createdAt}
          removing={removingIds.includes(approval.id)}
          onApprove={() => gatewayClient.approve(approval.id)}
          onDeny={() => gatewayClient.deny(approval.id)}
        />
      ))}
    </div>
  );
}
