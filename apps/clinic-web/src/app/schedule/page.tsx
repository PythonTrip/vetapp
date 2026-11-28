import { Suspense } from "react";
import { ScheduleWorkspace } from "@/app/_components/schedule";

export default function SchedulePage() {
  return (
    <Suspense fallback={null}>
      <ScheduleWorkspace />
    </Suspense>
  );
}
