import { redirect } from "next/navigation";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { Card, PageHeader } from "@/components/ui";
import { WorkflowForm } from "@/components/WorkflowForm";

export default async function NewWorkflowPage() {
  const user = await currentUser();
  if (!can(user, "initiate")) redirect("/workflows");
  return (
    <>
      <PageHeader title="New workflow" />
      <Card><WorkflowForm /></Card>
    </>
  );
}
