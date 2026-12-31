import { isLayout, readLayout, saveLayout } from "@/lib/sharedLayout";
import { readJsonBody, sameOrigin } from "@/lib/request";

export const dynamic = "force-dynamic";

const MAX_LAYOUT = 2 * 1024 * 1024;

// The shared layout, or 204 if the browser already has this version.
export async function GET(request) {
  const params = new URL(request.url).searchParams;
  try {
    const doc = await readLayout();
    if (params.has("rev") && (params.get("id") || null) === doc.id && Number(params.get("rev")) === doc.rev) {
      return new Response(null, { status: 204 });
    }
    return Response.json(doc);
  } catch {
    return Response.json({ error: "Couldn't read the shared layout on the server." }, { status: 500 });
  }
}

// 409 with the newer layout if another device saved first.
export async function PUT(request) {
  if (!sameOrigin(request)) return Response.json({ error: "Not allowed from another site" }, { status: 403 });
  const body = await readJsonBody(request, MAX_LAYOUT);
  const { id = null, rev, state, save, also = [] } = body ?? {};
  const isName = (s) => /^[\da-z]{1,40}\.\d{1,9}$/.test(s);
  const named =
    (id === null || typeof id === "string") &&
    isName(save) &&
    Array.isArray(also) &&
    also.length < 50 &&
    also.every(isName);
  if (!named || !Number.isInteger(rev) || !isLayout(state)) {
    return Response.json({ error: "That layout can't be saved: it's damaged or too large." }, { status: 400 });
  }
  try {
    const { saved, newer } = await saveLayout({ id, rev, state, save, also });
    return newer ? Response.json(newer, { status: 409 }) : Response.json(saved);
  } catch {
    return Response.json({ error: "Couldn't save to the server's data folder." }, { status: 500 });
  }
}
