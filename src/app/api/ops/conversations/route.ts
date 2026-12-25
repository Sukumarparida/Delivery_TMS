import { db } from "@/lib/db";
import { handleListOpsConversations } from "@/lib/ops/handlers";
import { PrismaOpsRepository } from "@/lib/ops/repository";

export async function GET(request: Request) {
  return handleListOpsConversations(request, new PrismaOpsRepository(db));
}
