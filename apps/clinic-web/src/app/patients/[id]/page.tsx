import { PatientsWorkspace } from "@/app/_components/patients";

export default async function PatientPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[]; attachment?: string | string[] }>;
}) {
  const { id } = await params;
  const { tab, attachment } = await searchParams;
  return <PatientsWorkspace
    initialPatientId={id}
    initialTab={typeof tab === "string" ? tab : undefined}
    initialAttachmentId={typeof attachment === "string" ? attachment : undefined}
  />;
}
