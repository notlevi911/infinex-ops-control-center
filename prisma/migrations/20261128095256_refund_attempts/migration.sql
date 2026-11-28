-- DropIndex
DROP INDEX "Refund_approvalId_key";

-- CreateIndex
CREATE INDEX "Refund_approvalId_idx" ON "Refund"("approvalId");
