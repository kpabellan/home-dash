import { saveImage } from "@/lib/sharedLayout";
import { sameOrigin } from "@/lib/request";

export const dynamic = "force-dynamic";

const MAX_IMAGE = 12 * 1024 * 1024;

// Stores a background image and returns the id the layout refers to it by.
export async function POST(request) {
  if (!sameOrigin(request)) return Response.json({ error: "Not allowed from another site" }, { status: 403 });
  const tooLarge = () => Response.json({ error: "That image is too large." }, { status: 413 });
  if (Number(request.headers.get("content-length")) > MAX_IMAGE) return tooLarge();
  try {
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length > MAX_IMAGE) return tooLarge();
    const id = await saveImage(bytes);
    if (!id) return Response.json({ error: "Expected a JPEG image" }, { status: 400 });
    return Response.json({ id }, { status: 201 });
  } catch {
    return Response.json({ error: "Couldn't save to the server's data folder." }, { status: 500 });
  }
}
