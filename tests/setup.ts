// Tests run against a dedicated Postgres database and the in-process ported mock (no Python server needed).
// Variables are set to "" rather than deleted: Prisma loads .env and would otherwise re-populate them.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgresql://levi@localhost:5432/nova_test?host=/tmp";
process.env.INTEGRATION_BASE_URL = "";
process.env.INTEGRATION_BACKOFF_MS = "5";
process.env.WEBHOOK_SECRET = "";
