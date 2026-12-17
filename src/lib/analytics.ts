// Graft runs on 1ar.io, so its events go to the site's own log (POST /api/t,
// shown in Orbit under Funnels). Same shape as the site's own tracker:
// n = event name, p = path, d = properties. Browsers that send Global Privacy
// Control are not counted. Send counts and fixed words only: no document
// names, tags or API details.
type EventProperties = Record<string, string | number | boolean | null | undefined>

export function track(name: string, properties?: EventProperties): void {
  try {
    if (typeof window === "undefined") return
    if ((navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl) return
    fetch("/api/t", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ n: name, p: location.pathname, ...(properties ? { d: properties } : {}) }),
      keepalive: true,
    }).catch(() => {})
  } catch {
    // analytics must never break the page
  }
}
