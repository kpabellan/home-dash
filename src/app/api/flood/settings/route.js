import { floodMonitor } from "@/lib/floodMonitor";
import { readJsonBody, sameOrigin } from "@/lib/request";

export const dynamic = "force-dynamic";

// Says whether a location is set, but never what it is.
export async function GET() {
  return Response.json(await floodMonitor.settings());
}

export async function PUT(request) {
  if (!sameOrigin(request)) return Response.json({ error: "Not allowed from another site" }, { status: 403 });
  const body = await readJsonBody(request);
  if (!body) return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  try {
    return Response.json(await floodMonitor.saveSettings(body));
  } catch (e) {
    if (e?.name === "FloodInputError") return Response.json({ error: e.message }, { status: 400 });
    return Response.json({ error: "Couldn't save to the server's data folder." }, { status: 500 });
  }
}
