import { cookies } from "next/headers";
import { OPS_COOKIE_NAME, verifyOpsSessionToken } from "@/lib/ops/auth";
import { OpsConsole } from "@/components/OpsConsole";
import { OpsLoginForm } from "@/components/OpsLoginForm";

export const dynamic = "force-dynamic";

export default async function OpsPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(OPS_COOKIE_NAME)?.value;
  const authenticated = verifyOpsSessionToken(token);

  if (!authenticated) {
    return <OpsLoginForm />;
  }

  return <OpsConsole />;
}
