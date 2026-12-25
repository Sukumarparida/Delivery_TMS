import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { handleGetChat, type PublicChatPayload } from "@/lib/chat/handlers";
import { PrismaOrchestratorStore } from "@/lib/orchestrator";
import { WhatsAppChat } from "@/components/WhatsAppChat";

export const dynamic = "force-dynamic";

export default async function CustomerChatPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const store = new PrismaOrchestratorStore(db);
  const res = await handleGetChat(token, store);

  if (!res.ok) {
    notFound();
  }

  const initialData = (await res.json()) as PublicChatPayload;
  return <WhatsAppChat token={token} initialData={initialData} />;
}
