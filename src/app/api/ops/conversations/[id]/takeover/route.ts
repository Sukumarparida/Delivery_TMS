import { db } from "@/lib/db";
import { handleOpsTakeover } from "@/lib/ops/handlers";
import { PrismaOpsRepository } from "@/lib/ops/repository";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return handleOpsTakeover(request, id, new PrismaOpsRepository(db));
}
