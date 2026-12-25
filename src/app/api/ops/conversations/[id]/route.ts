import { db } from "@/lib/db";
import { handleGetOpsConversation } from "@/lib/ops/handlers";
import { PrismaOpsRepository } from "@/lib/ops/repository";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return handleGetOpsConversation(request, id, new PrismaOpsRepository(db));
}
