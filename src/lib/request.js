const MAX_BODY = 64 * 1024;

// Home Dash has no login, so without this check any website open in a browser
// on the network could send changes here. Browsers always say where a
// cross-site write comes from; scripts and curl send no Origin and are fine.
export function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).hostname === new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
}

// The JSON object in a request body, or null for anything else.
export async function readJsonBody(request, maxSize = MAX_BODY) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
  if (Number(request.headers.get("content-length")) > maxSize) return null;
  try {
    const text = await request.text();
    const body = text.length <= maxSize ? JSON.parse(text) : null;
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}
