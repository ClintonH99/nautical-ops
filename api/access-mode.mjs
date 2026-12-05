// Public presentation setting only. Keep both the response and upstream read uncached.
export default async function accessMode(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).end();
  const base = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  try {
    if (!base || !key) throw new Error();
    const response = await fetch(
      new URL("/rest/v1/rpc/get_access_mode", base),
      {
        method: "POST",
        headers: { apikey: key, "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(8000),
      },
    );
    if (response.ok) {
      const mode = await response.json();
      if (mode === "free" || mode === "paid")
        return res.status(200).json({ mode });
    }
  } catch {
    // Ordinary public content stays available while the mode is unknown.
  }
  return res.status(503).json({ mode: "unknown" });
}
