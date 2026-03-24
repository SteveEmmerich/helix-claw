"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { gatewayClient, type SkillSummary } from "@/lib/gateway-client";

export default function SkillsPage() {
  const [skills, setSkills] = useState<SkillSummary[]>([]);

  useEffect(() => {
    gatewayClient.skills().then((data) => setSkills(data.skills));
  }, []);

  const tierColor = (tier: string) => {
    switch (tier) {
      case "CORE":
        return "bg-blue-500/20 text-blue-300";
      case "VERIFIED":
        return "bg-green-500/20 text-green-300";
      case "COMMUNITY":
        return "bg-yellow-500/20 text-yellow-300";
      default:
        return "bg-red-500/20 text-red-300";
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div className="text-lg font-semibold">Skills</div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => gatewayClient.skillsAudit().then((data) => setSkills(data.skills))}>
            Audit
          </Button>
          <Button>Install Skill</Button>
        </div>
      </div>
      <div className="rounded-xl border border-panel2 bg-panel p-5 text-sm text-muted">
        <div className="space-y-3">
          {skills.length === 0 ? (
            <div className="rounded-lg bg-panel2 p-3">No skills installed.</div>
          ) : (
            skills.map((skill) => (
              <div key={skill.id} className="rounded-lg bg-panel2 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-semibold text-text">{skill.name}</div>
                    <div className="text-xs text-muted">{skill.description}</div>
                  </div>
                  <span className={`rounded-full px-2 py-1 text-xs ${tierColor(skill.tier)}`}>
                    {skill.tier}
                  </span>
                </div>
                <div className="mt-3 grid gap-2 text-xs text-muted md:grid-cols-2">
                  <div>Source: {skill.source ?? "builtin"}</div>
                  <div>Version: {skill.version ?? "unknown"}</div>
                  <div>Allowed tools: {skill.allowedTools?.join(", ") ?? "none"}</div>
                  <div>
                    Requires approval:{" "}
                    {skill.requiresApproval?.length ? `⚠ ${skill.requiresApproval.join(", ")}` : "none"}
                  </div>
                  <div>
                    Scan:{" "}
                    {skill.scan
                      ? `${skill.scan.passed ? "passed" : "failed"} (${skill.scan.warnings.length} warnings)`
                      : "n/a"}
                  </div>
                  <div>
                    Provenance: {skill.verify?.verified ? "verified" : "unverified"}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
