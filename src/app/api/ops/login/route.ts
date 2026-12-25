import { handleOpsLogin } from "@/lib/ops/handlers";

export async function POST(request: Request) {
  return handleOpsLogin(request);
}
