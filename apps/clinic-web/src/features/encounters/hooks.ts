"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { attachmentsApi, encountersApi, type AttachmentPatch, type EncounterWrite } from "@/features/encounters/api";
import { retryUnlessClientError } from "@/shared/api/query";

export function useEncountersQuery(patientId: string) {
  return useQuery({
    queryKey: ["encounters", patientId],
    queryFn: () => encountersApi.list(patientId),
    enabled: patientId.length > 0,
    retry: retryUnlessClientError,
  });
}

export function useEncounterQuery(id: string) {
  return useQuery({
    queryKey: ["encounter", id],
    queryFn: () => encountersApi.get(id),
    enabled: id.length > 0,
    retry: retryUnlessClientError,
  });
}

// The patient travels in the variables: a mutation paused offline runs with the
// options of the latest render, which may belong to another patient.
export function useCreateEncounter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ patientId, body }: { patientId: string; body: EncounterWrite }) =>
      encountersApi.create(patientId, body),
    onSuccess: (_saved, { patientId }) => {
      void queryClient.invalidateQueries({ queryKey: ["encounters", patientId] });
      void queryClient.invalidateQueries({ queryKey: ["encounters", "work"] });
    },
  });
}

export function useUpdateEncounter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<EncounterWrite> }) =>
      encountersApi.update(id, body),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: ["encounters", saved.patient_uuid] });
      void queryClient.invalidateQueries({ queryKey: ["encounters", "work"] });
      void queryClient.invalidateQueries({ queryKey: ["encounter", saved.uuid] });
      void queryClient.invalidateQueries({ queryKey: ["appointments"] });
    },
  });
}

export function useDeleteEncounter(patientId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => encountersApi.delete(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["encounters", patientId] });
      void queryClient.invalidateQueries({ queryKey: ["encounters", "work"] });
      void queryClient.invalidateQueries({ queryKey: ["attachments", patientId] });
    },
  });
}

export function useAttachmentsQuery(patientId: string) {
  return useQuery({
    queryKey: ["attachments", patientId],
    queryFn: () => attachmentsApi.list(patientId),
    enabled: patientId.length > 0,
    retry: retryUnlessClientError,
  });
}

export function useUploadAttachment(patientId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: FormData) => attachmentsApi.upload(patientId, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["attachments", patientId] });
    },
  });
}

export function useUpdateAttachment(patientId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: AttachmentPatch }) => attachmentsApi.update(id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["attachments", patientId] });
    },
  });
}

export function useDeleteAttachment(patientId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => attachmentsApi.delete(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["attachments", patientId] });
    },
  });
}
