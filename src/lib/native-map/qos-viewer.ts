import { sessionProfile } from "@/lib/server-auth";
import { qosWeight } from "@/lib/qosPolicy";
import { guestTransferKey } from "@/lib/transferIdentity";
export async function mapViewer(request: Request): Promise<{ key: string; weight: number }> {
  const profile = await sessionProfile();
  if (profile) return { key: `account:${profile.id}`, weight: qosWeight(profile.role) };
  return { key: guestTransferKey(request), weight: 1 };
}
