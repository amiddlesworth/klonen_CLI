"use client";
import { UserRound } from "lucide-react";
import { useDemoSwitch } from "@/components/shell/DemoSwitcher";
import type { DemoAccountOption } from "@/components/shell/types";
import { Button } from "@/components/ui/Button";
import { SampleChip } from "@/components/ui/Chip";
import { cn } from "@/lib/cn";

/**
 * For visitors: "Try the coach demo" (a secondary button; the page keeps its own primary), switching to
 * the demo coach and staying on this page, so the card fills in with that coach's ways in.
 */
export function DemoInvite({ coach, className }: { coach: DemoAccountOption | null; className?: string }) {
  const { switchTo, pending } = useDemoSwitch();
  return (
    <div className={cn("flex flex-col items-start gap-1.5", className)}>
      <Button size="sm" icon={UserRound} loading={pending} onClick={() => switchTo("coach", coach ?? undefined)}>
        Try the coach demo
      </Button>
      <p className="flex flex-wrap items-center gap-1.5 text-caption text-fg-3">
        <SampleChip label="Demo" />
        {coach ? `Signs you in as ${coach.name}${coach.org ? `, ${coach.org}` : ""}.` : "Sign-in uses demo accounts."}
      </p>
    </div>
  );
}
