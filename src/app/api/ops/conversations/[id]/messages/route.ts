import { db } from "@/lib/db";
import { handleOpsAgentMessage } from "@/lib/ops/handlers";
import { PrismaOpsRepository } from "@/lib/ops/repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return handleOpsAgentMessage(request, id, new PrismaOpsRepository(db));
}
