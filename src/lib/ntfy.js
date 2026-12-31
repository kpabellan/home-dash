// Phone notifications through ntfy (https://ntfy.sh or your own server).
// The topic URL works like a password: it stays on the server and never
// appears in a log, an error message or an API reply.
function target() {
  const raw = process.env.FLOOD_NTFY_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.pathname === "/") return { error: "FLOOD_NTFY_URL isn't a topic URL" };
    const headers = {};
    if (url.username) {
      const login = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`;
      headers.Authorization = `Basic ${Buffer.from(login).toString("base64")}`;
      url.username = "";
      url.password = "";
    }
    return { url: url.href, headers };
  } catch {
    return { error: "FLOOD_NTFY_URL isn't a valid URL" };
  }
}

export function ntfyStatus() {
  const t = target();
  return { configured: Boolean(t), error: t?.error ?? null };
}

// Resolves to null once delivered, or to a short reason it wasn't.
export async function sendNtfy({ title, message, urgent }) {
  const t = target();
  if (!t) return "not configured";
  if (t.error) return t.error;
  try {
    const res = await fetch(t.url, {
      method: "POST",
      cache: "no-store",
      // Following a redirect would drop the message and still look delivered.
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
      headers: { ...t.headers, Title: title, Priority: urgent ? "high" : "default" },
      body: message,
    });
    if (res.status >= 300 && res.status < 400) return "FLOOD_NTFY_URL redirects. Use the address it ends up at";
    return res.ok ? null : `The ntfy server replied with HTTP ${res.status}`;
  } catch {
    return "Couldn't reach the ntfy server";
  }
}
