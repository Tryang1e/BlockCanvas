import { redirect } from "next/navigation";
import { currentAdminIdentity } from "@/lib/admin-auth";
import { isSuperAdmin } from "@/lib/roles";
import TransferMonitorClient from "./TransferMonitorClient";

export const dynamic = "force-dynamic";

export default async function AdminTransfersPage() {
  const me = await currentAdminIdentity();
  if (!isSuperAdmin(me?.role)) redirect("/adminpage");
  return <TransferMonitorClient />;
}
