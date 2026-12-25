import { handleOpsLogout } from "@/lib/ops/handlers";

export async function POST() {
  return handleOpsLogout();
}
