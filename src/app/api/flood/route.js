import { floodMonitor } from "@/lib/floodMonitor";

export const dynamic = "force-dynamic";

// Always 200 with an explicit status, so a tile never keeps showing an old
// result because a request failed.
export async function GET() {
  return Response.json(await floodMonitor.snapshot());
}
