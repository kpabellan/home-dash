import { readImage } from "@/lib/sharedLayout";

export const dynamic = "force-dynamic";

export async function GET(_request, { params }) {
  const image = await readImage((await params).id).catch(() => null);
  if (!image) return Response.json({ error: "Not found" }, { status: 404 });
  return new Response(image, {
    headers: {
      "Content-Type": "image/jpeg",
      "X-Content-Type-Options": "nosniff",
      // An id always means the same image, so browsers can keep it.
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
