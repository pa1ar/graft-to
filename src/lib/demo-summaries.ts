import type { GraphData, GraphNode } from "@graft/lib/graph"

// Prewritten summaries for the demo space (public/tools/graft/demo-graph.json).
// Visitors without a Craft connection still see what Sumr does, and no model
// call is made. Each note kind has four points; a note shows three of them,
// picked by its number, plus one line about its links from the graph.
const POINTS: Record<string, string[]> = {
  // City sectors
  "Market Arcade": [
    "Trade peaks after the evening rain, when the stalls open their shutters.",
    "Most foot traffic comes in from the transit overpass and the food stalls.",
    "Vendors report counterfeit power cells moving through the back rows.",
    "Patrols pass twice a night and rarely check the upper gallery.",
  ],
  "Flooded Underpass": [
    "Water stays ankle-deep most of the year since the drainage pumps failed.",
    "The underpass links the lower market to the tenement blocks.",
    "Couriers use it to avoid checkpoints, even with the lights out.",
    "Maintenance logged a cracked support pillar near the east exit.",
  ],
  "Neon Bazaar": [
    "The bazaar runs all night under a ceiling of hand-wired signs.",
    "Repair stalls sell spare optics and memory chips with no questions asked.",
    "A power surge last week blacked out half the lanes for an hour.",
    "Regulars say the best noodle cart moves every few nights.",
  ],
  "Tenement Roofs": [
    "Residents grow food in rooftop planters between the antenna masts.",
    "Improvised bridges connect the roofs across three blocks.",
    "Air traffic overhead keeps the top floors loud day and night.",
    "One water tank serves most of the block and needs repair.",
  ],
  "Tower Courtyard": [
    "The courtyard sits at the foot of a corporate tower and stays lit all night.",
    "Access is badge-only after dark, with guards rotating every four hours.",
    "Delivery drones land here on a schedule set by the security team.",
    "Tower staff spend their breaks here, the only open space for blocks.",
  ],
  "Steam Vents": [
    "Vents from the old geothermal line keep the street warm and foggy.",
    "Visibility drops to a few meters when the pressure peaks.",
    "People sleeping rough gather near the warmest grates in winter.",
    "Engineers flagged two vents that leak toxic condensate.",
  ],
  "Transit Overpass": [
    "The overpass carries the main rail line over the lower sectors.",
    "It is the busiest crossing between the market and the towers.",
    "Scanners at both ends log every ID that passes.",
    "Vendors set up under the arches when trains run late.",
  ],
  "Service Alley": [
    "A narrow alley behind the restaurants, used for deliveries and waste.",
    "Back doors lead into three different buildings.",
    "Cameras cover the entrance but not the far end.",
    "Couriers use it as a shortcut to the transit overpass.",
  ],
  "Food Stall Row": [
    "A strip of noodle, dumpling and synthetic protein stalls.",
    "Busiest at shift change, when tower workers come down to eat.",
    "Health inspectors rarely visit and announce it a day ahead.",
    "All stalls share one power line, so an outage hits every one of them.",
  ],
  "Maintenance Corridor": [
    "A service tunnel for power, water and data lines under the sector.",
    "Access codes changed twice this month after unlogged entries.",
    "Ventilation fans run at half speed, crews report.",
    "The corridor connects to the steam vents and the flooded underpass.",
  ],
  // Corporate files
  "Ethics Committee Note": [
    "The committee asked for a review of memory implants in the newest models.",
    "Two members questioned whether emotional responses should be capped.",
    "The decision moved to the next quarterly meeting.",
    "Minutes are internal and were not shared with production.",
  ],
  "Executive Briefing": [
    "Covers quarterly output, off-world demand and open risks.",
    "Production is ahead of schedule while compliance reviews fall behind.",
    "Leadership wants a faster path from prototype to registry.",
    "Security asks for more budget after recent incidents.",
  ],
  "Genetics Lab Log": [
    "Three new cell lines grew to specification this cycle.",
    "One batch aged faster than planned and was set aside.",
    "Eye tissue samples passed quality checks on the second attempt.",
    "Equipment downtime cost the lab two days.",
  ],
  "Incident Report": [
    "A unit left its assigned post during a night shift.",
    "Cameras lost track of it near the transit overpass.",
    "Security recovered the unit six hours later with no injuries.",
    "The report recommends a stress test for the whole batch.",
  ],
  "Labor Compliance Notice": [
    "Sets new limits on shift length for off-world units.",
    "Sites must log rest periods and report breaches within a day.",
    "Two contractors were flagged for missing records.",
    "Penalties start next quarter.",
  ],
  "Off-World Contract": [
    "Covers a fleet of labor units for a colony mining site.",
    "Delivery comes in two batches, with a penalty for late units.",
    "The buyer wants a longer service life than the current model offers.",
    "Legal flagged the decommission clause for review.",
  ],
  "Personnel File": [
    "File for a senior engineer on the prototype program.",
    "Strong reviews, with two warnings for taking work home.",
    "Clearance was raised last year to the internal records tier.",
    "A transfer request to the genetics lab is still pending.",
  ],
  "Production Schedule": [
    "Lists the next three production runs and their dates.",
    "The second run depends on a delayed parts shipment.",
    "Quality checks moved earlier to catch defects sooner.",
    "Off-world orders take priority over local ones.",
  ],
  "Prototype Registry": [
    "Two prototypes were added with new serial numbers.",
    "One shows unusual empathy scores and is under observation.",
    "Both are cleared for limited field tests only.",
    "Only the executive tier can open the registry.",
  ],
  "Security Memo": [
    "Reports unlogged entries in the maintenance corridor.",
    "Badge readers at the tower courtyard will be replaced.",
    "Staff must report any contact with escaped units.",
    "Night patrols increase until further notice.",
  ],
  // Replicant cases
  "Baseline Checklist": [
    "The baseline covers reflexes, recall and emotional response.",
    "Physical checks all came back within the normal range.",
    "Emotional responses were slower than the model average.",
    "A retest is set for after the next maintenance cycle.",
  ],
  "Behavioral Drift": [
    "The subject's routines changed over the last month.",
    "It now spends free hours in the Neon Bazaar instead of the barracks.",
    "Handlers noticed questions about its own origin.",
    "Recommendation: closer observation, no action yet.",
  ],
  "Decommission Record": [
    "The unit was retired at the end of its service life.",
    "Memory data was archived before shutdown.",
    "The procedure ran without incidents.",
    "Its serial number left the active registry.",
  ],
  "Empathy Anomaly": [
    "Empathy scores came out well above the model range.",
    "The subject reacted strongly to images of animals.",
    "Analysts disagree on whether this is a defect or a feature.",
    "The case went to the ethics committee.",
  ],
  "Escape Rumor": [
    "Street sources say the unit was seen near the flooded underpass.",
    "No camera footage confirms the sighting.",
    "Security treats it as unverified but has added patrols.",
    "Two other units from the same batch are accounted for.",
  ],
  "Field Performance": [
    "The unit beat its output targets on the last three assignments.",
    "Supervisors rate it reliable but quiet.",
    "The last check found minor wear on the joints.",
    "Recommended for a longer contract.",
  ],
  "Memory Imprint Note": [
    "Describes the childhood memories implanted in the unit.",
    "Some memories come from a staff member's family photos.",
    "The subject treats them as its own and mentions them often.",
    "Analysts think the imprint makes the unit more stable.",
  ],
  "Observation Log": [
    "A daily log of the subject's movements and conversations.",
    "The subject keeps a small collection of photographs.",
    "It visited the same food stall six days in a row.",
    "Nothing in the log breaks protocol so far.",
  ],
  "Serial Audit": [
    "The audit matched the unit's serial against the registry.",
    "One digit did not match the production record.",
    "The lab traced it to a clerical error, since fixed.",
    "No sign of tampering.",
  ],
  "Stress Test": [
    "The unit finished a long test under heat and noise.",
    "Performance dropped after hour nine but stayed within limits.",
    "Emotional responses held steady throughout.",
    "Cleared for continued service.",
  ],
}

const FALLBACK = [
  "A note from the demo space, linked into the wider graph.",
  "It connects city sectors, corporate files and replicant cases.",
  "Open its links below to follow the thread.",
]

const TITLE = /^(?:Sector|Corporate File|Replicant Case)\s+(\d+)\s+[–-]\s+(.+)$/

/** Markdown bullets for a demo note, or null for tags and folders. */
export function getDemoSummary(node: GraphNode, graphData: GraphData | null): string | null {
  if (node.type === "tag" || node.type === "folder") return null

  const match = node.title.match(TITLE)
  const pool = match ? POINTS[match[2].trim()] : undefined
  let points = FALLBACK
  if (pool) {
    const skip = Number(match![1]) % pool.length
    points = pool.filter((_, i) => i !== skip)
  }

  const linked = [...new Set([...(node.linksTo ?? []), ...(node.linkedFrom ?? [])])]
    .map((id) => graphData?.nodes.find((n) => n.id === id))
    .filter((n): n is GraphNode => !!n && n.type !== "tag" && n.type !== "folder")
    .slice(0, 2)
    .map((n) => n.title)
  const rest = (node.linkCount ?? 0) - linked.length
  const linkLine =
    linked.length === 0
      ? null
      : rest > 0
        ? `Connected to ${linked.join(", ")} and ${rest} more.`
        : `Connected to ${linked.join(" and ")}.`

  return [...points, linkLine].filter(Boolean).map((p) => `- ${p}`).join("\n")
}
