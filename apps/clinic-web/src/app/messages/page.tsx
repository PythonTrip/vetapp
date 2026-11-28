import { Suspense } from "react";
import { InboxWorkspace } from "@/features/inbox/workspace";

export default function MessagesPage() {
  return (
    <Suspense fallback={<div data-inbox-workspace className="flex min-h-0 flex-1 flex-col overflow-hidden" />}>
      <InboxWorkspace />
    </Suspense>
  );
}
