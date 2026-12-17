import { describe, expect, test } from "bun:test"
import demo from "../public/demo-graph.json"
import { getDemoSummary } from "@graft/lib/demo-summaries"
import type { GraphData, GraphNode } from "@graft/lib/graph"

const graph = demo as unknown as GraphData
const docs = graph.nodes.filter((n) => n.type === "document" || n.type === "block")

describe("demo summaries", () => {
  test("every demo note gets its own written summary", () => {
    expect(docs.length).toBeGreaterThan(0)
    for (const node of docs) {
      const text = getDemoSummary(node, graph)
      expect(text).toBeTruthy()
      const bullets = text!.split("\n")
      expect(bullets.every((b) => b.startsWith("- "))).toBe(true)
      // Three written points plus the links line; the fallback would mean a missing kind.
      expect(text).not.toContain("A note from the demo space")
      expect(bullets.length).toBe(4)
    }
  })

  test("notes of the same kind differ by number", () => {
    const arcades = docs.filter((n) => n.title.endsWith("Market Arcade")).slice(0, 2)
    const [a, b] = arcades.map((n) => getDemoSummary(n, graph)!.split("\n").slice(0, 3).join("\n"))
    expect(a).not.toBe(b)
  })

  test("tags and folders get none", () => {
    for (const node of graph.nodes.filter((n) => n.type === "tag" || n.type === "folder")) {
      expect(getDemoSummary(node, graph)).toBeNull()
    }
  })

  test("unknown titles fall back without links", () => {
    const node = { id: "x", title: "Something else", type: "document", linkCount: 0 } as GraphNode
    expect(getDemoSummary(node, null)).toContain("demo space")
  })
})
