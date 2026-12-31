// Runs once when the server starts. Flood watch refreshes in the background so
// phone alerts work with no dashboard open.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { floodMonitor } = await import("./lib/floodMonitor");
    floodMonitor.start();
  }
}
