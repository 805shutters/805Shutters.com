import { notFound } from "next/navigation";
import { CrmApp } from "@/components/crm/CrmApp";
import { privatePageMetadata } from "@/lib/private-page-metadata";

export const dynamic = "force-dynamic";
export const metadata = privatePageMetadata("Job details | 805 CRM");

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const jobId = id.toLowerCase();
  return <CrmApp initialTab="tracking" initialTrackingJobId={jobId} loginRedirectPath={`/crm/job/${jobId}/`} />;
}
