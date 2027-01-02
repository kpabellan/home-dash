import { homeLocation } from "@/lib/homeLocation";
import { launchSchedule } from "@/lib/launchSource";

export const dynamic = "force-dynamic";

// Works without a location too: only "near me" needs one.
export async function GET(req) {
  const schedule = await launchSchedule(homeLocation(new URL(req.url).searchParams));
  return schedule ? Response.json(schedule) : Response.json({ error: "fetch-failed" }, { status: 502 });
}
