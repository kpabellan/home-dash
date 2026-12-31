import Dashboard from "@/components/Dashboard";
import { loadServices } from "@/lib/services";
import { proxmoxConfig } from "@/lib/proxmox";
import { readLayout } from "@/lib/sharedLayout";

export const dynamic = "force-dynamic";

export default async function Home() {
  const services = loadServices();
  // If it can't be read, the browser shows its own copy and keeps asking.
  const layout = await readLayout().catch(() => null);
  // Only whether Proxmox is configured reaches the browser, never the settings.
  return <Dashboard services={services} proxmox={Boolean(proxmoxConfig())} layout={layout} />;
}
