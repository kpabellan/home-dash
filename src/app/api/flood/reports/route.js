import { floodMonitor } from "@/lib/floodMonitor";
import { readJsonBody, sameOrigin } from "@/lib/request";

export const dynamic = "force-dynamic";

export async function POST(request) {
  if (!sameOrigin(request)) return Response.json({ error: "Not allowed from another site" }, { status: 403 });
  const body = await readJsonBody(request);
  try {
    return Response.json(await floodMonitor.addReport(body?.kind), { status: 201 });
  } catch (e) {
    if (e?.name === "FloodInputError") return Response.json({ error: e.message }, { status: 400 });
    return Response.json({ error: "Couldn't save to the server's data folder." }, { status: 500 });
  }
}

export async function DELETE(request) {
  if (!sameOrigin(request)) return Response.json({ error: "Not allowed from another site" }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id");
  try {
    if (!(await floodMonitor.removeReport(id))) return Response.json({ error: "Not found" }, { status: 404 });
  } catch {
    return Response.json({ error: "Couldn't save to the server's data folder." }, { status: 500 });
  }
  return new Response(null, { status: 204 });
}
