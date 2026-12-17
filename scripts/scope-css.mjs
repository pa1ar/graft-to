// Keeps Graft's stylesheet from touching the rest of the 1ar.io page.
//
// 1. Every rule inside the Tailwind layers base, components, utilities and
//    properties gets :where(.graft-app, .graft-app *, [data-slot], [data-slot] *)
//    on its last compound selector (before any pseudo-element). :where adds no
//    specificity, so Graft's own rule order is unchanged.
// 2. The whole sheet goes into the cascade layer `graft`. The site sheet loads
//    first and declares its layers first, so `graft` ranks above them: Graft
//    classes beat the site's same-named utilities on Graft elements, and the
//    site's unlayered rules still beat Graft, as before the split.
// 3. @property and @import stay at the top level, where CSS requires them.
//
// The theme layer is left alone: its :root variables are Tailwind defaults,
// the same as the site's, and the site's unlayered :root values win.
import postcss from "postcss"
import selectorParser from "postcss-selector-parser"

export const SCOPE = ":where(.graft-app, .graft-app *, [data-slot], [data-slot] *)"
const SCOPED_LAYERS = new Set(["base", "components", "utilities", "properties"])

const scopeSelector = selectorParser((selectors) => {
  selectors.each((selector) => {
    // Last compound: the nodes after the last combinator.
    let insertBefore = null
    for (let i = selector.nodes.length - 1; i >= 0; i--) {
      const node = selector.nodes[i]
      if (node.type === "combinator") break
      if (node.type === "pseudo" && node.value.startsWith("::")) insertBefore = node
      // Legacy single-colon pseudo-elements.
      if (node.type === "pseudo" && /^:(before|after|first-line|first-letter)$/.test(node.value)) insertBefore = node
    }
    const scope = selectorParser.pseudo({ value: ":where" })
    scope.append(selectorParser.selector({ value: "" }))
    // Parse the scope list once and reuse its nodes.
    const parsed = selectorParser().astSync(SCOPE).first.first
    if (insertBefore) selector.insertBefore(insertBefore, parsed.clone())
    else selector.append(parsed.clone())
  })
})

function layerOf(rule) {
  for (let parent = rule.parent; parent; parent = parent.parent) {
    if (parent.type === "atrule" && parent.name === "layer") return parent.params.trim()
  }
  return null
}

function insideKeyframes(rule) {
  for (let parent = rule.parent; parent; parent = parent.parent) {
    if (parent.type === "atrule" && /keyframes$/.test(parent.name)) return true
  }
  return false
}

export async function scopeCss(css) {
  const root = postcss.parse(css)
  root.walkRules((rule) => {
    if (insideKeyframes(rule)) return
    const layer = layerOf(rule)
    if (!layer || !SCOPED_LAYERS.has(layer)) return
    rule.selector = scopeSelector.processSync(rule.selector)
  })

  const hoisted = []
  root.each((node) => {
    if (node.type === "atrule" && (node.name === "property" || node.name === "import" || node.name === "charset")) {
      hoisted.push(node)
    }
  })
  hoisted.forEach((node) => node.remove())
  const body = root.toString()
  return `${hoisted.map(String).join("\n")}\n@layer graft {\n${body}\n}\n`
}
