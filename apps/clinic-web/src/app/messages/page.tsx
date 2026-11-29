import { Suspense } from "react";
import { ClinicInbox } from "@/app/_components/inbox-patient-actions";

export default function MessagesPage() {
  return (
    <Suspense fallback={<div data-inbox-workspace className="flex min-h-0 flex-1 flex-col overflow-hidden" />}>
      <ClinicInbox />
    </Suspense>
  );
}
