"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clientsApi, patientsApi, type ClientWrite, type PatientWithClientCreate, type PatientWithClientUpdate, type PatientWrite } from "@/features/patients/api";
import { retryUnlessClientError } from "@/shared/api/query";

export function useClientsQuery(q: string, enabled = true) {
  return useQuery({
    queryKey: ["clients", q],
    queryFn: () => clientsApi.list(q),
    enabled,
    retry: retryUnlessClientError,
  });
}

export function usePatientsQuery(q: string, enabled = true) {
  return useQuery({
    queryKey: ["patients", q],
    queryFn: () => patientsApi.list(q),
    enabled,
    retry: retryUnlessClientError,
  });
}

export function usePatientQuery(id: string) {
  return useQuery({
    queryKey: ["patient", id],
    queryFn: () => patientsApi.get(id),
    enabled: id.length > 0,
    retry: retryUnlessClientError,
  });
}

export function useCreateClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ClientWrite) => clientsApi.create(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["clients"] });
    },
  });
}

export function useCreatePatient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: PatientWrite) => patientsApi.create(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["patients"] });
    },
  });
}

export function useCreatePatientWithClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, key }: { body: PatientWithClientCreate; key: string }) => patientsApi.createWithClient(body, key),
    // Also after a failure: the server may have saved the pair before the response was lost.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["clients"] });
      void queryClient.invalidateQueries({ queryKey: ["patients"] });
    },
  });
}

export function useUpdatePatientWithClient() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatientWithClientUpdate }) => patientsApi.updateWithClient(id, body),
    onSuccess: (patient) => {
      queryClient.setQueryData(["patient", patient.uuid], patient);
      void queryClient.invalidateQueries({ queryKey: ["clients"] });
      void queryClient.invalidateQueries({ queryKey: ["patients"] });
      void queryClient.invalidateQueries({ queryKey: ["patient"] });
    },
  });
}
