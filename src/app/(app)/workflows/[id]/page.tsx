import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { can } from "@/lib/auth";
import { Card, PageHeader } from "@/components/ui";
import { WorkflowForm, type WorkflowFormValue } from "@/components/WorkflowForm";

export const dynamic = "force-dynamic";

export default async function EditWorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser();
  const { id } = await params;
  const wf = await prisma.workflow.findUnique({ where: { id } });
  if (!wf) notFound();
  const readOnly = !can(user, "initiate");
  return (
    <>
      <PageHeader title={readOnly ? wf.name : `Edit: ${wf.name}`} subtitle={readOnly ? "Read-only view" : undefined} />
      <Card>
        <WorkflowForm
          readOnly={readOnly}
          initial={{ id: wf.id, name: wf.name, trigger: wf.trigger, action: wf.action, enabled: wf.enabled, conditions: wf.conditions as WorkflowFormValue["conditions"], actionConfig: (wf.actionConfig ?? {}) as WorkflowFormValue["actionConfig"] }}
        />
      </Card>
    </>
  );
}
