"use client";

import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { inboxApi, type InboxConversation } from "@/features/inbox/api";
import { inboxConversationsQueryKey, useInboxStaff } from "@/features/inbox/inbox-context";
import { apiErrorMessage } from "@/shared/api/error-message";

export function ConversationAssignee({ conversation, canWrite }: { conversation: InboxConversation; canWrite: boolean }) {
  const queryClient = useQueryClient();
  const contactId = conversation.contact_uuid;
  const staff = useInboxStaff(canWrite || Boolean(conversation.assignee_user_id));
  const assignee = staff.data?.find((member) => member.user_id === conversation.assignee_user_id);
  const fieldId = React.useId();
  const assignment = useMutation({
    mutationFn: (userId: string | null) => inboxApi.assign(contactId, userId),
    onSuccess: async ({ user_id }) => {
      await queryClient.cancelQueries({ queryKey: inboxConversationsQueryKey, exact: true });
      queryClient.setQueryData<InboxConversation[]>(inboxConversationsQueryKey, (rows) => rows?.map((row) =>
        row.contact_uuid === contactId ? { ...row, assignee_user_id: user_id } : row));
      await queryClient.invalidateQueries({ queryKey: inboxConversationsQueryKey, exact: true });
    },
  });

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1.5 text-xs text-muted-foreground md:px-4">
      {canWrite ? (
        <>
          <label htmlFor={fieldId}>Ответственный</label>
          <select id={fieldId} className="max-w-full rounded-md border bg-background px-2 py-1 text-foreground any-pointer-coarse:min-h-9"
            value={assignee?.user_id ?? ""} disabled={assignment.isPending || !staff.isSuccess}
            onChange={(event) => assignment.mutate(event.target.value || null)}>
            <option value="">Без ответственного</option>
            {staff.data?.map((member) => <option key={member.user_id} value={member.user_id}>{member.label}</option>)}
          </select>
          {staff.isError && <span role="alert">Не удалось загрузить сотрудников</span>}
          {assignment.isError && <span role="alert" className="text-destructive">{apiErrorMessage(assignment.error)}</span>}
        </>
      ) : <span>{assignee?.label ?? "Без ответственного"}</span>}
    </div>
  );
}
