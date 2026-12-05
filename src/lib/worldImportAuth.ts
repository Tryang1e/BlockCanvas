import { sessionProfile } from "@/lib/server-auth";
import { lockedResponse, unverifiedResponse } from "@/lib/worldManage";

export async function worldImportAuth() {
  const profile = await sessionProfile();
  if (!profile) return { error: "로그인이 필요합니다.", status: 401 } as const;
  const blocked = lockedResponse(profile) ?? unverifiedResponse(profile);
  if (blocked) return { error: blocked.error, status: 403 } as const;
  return { profile } as const;
}
