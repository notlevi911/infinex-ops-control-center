import { currentUser } from "@/lib/session";
import { Card, PageHeader } from "@/components/ui";
import { Assistant } from "@/components/Assistant";

export default async function AssistantPage() {
  const user = await currentUser();
  return (
    <>
      <PageHeader title="Operations assistant" subtitle={`Rule-based (no LLM). Acting as ${user.email} (${user.role}) — same permissions and approval rules as the rest of the app.`} />
      <Card><Assistant /></Card>
    </>
  );
}
