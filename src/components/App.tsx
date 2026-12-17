import * as React from "react"

import { ForceGraph, type ForceGraphRef } from "@graft/components/graph/force-graph"
import type { ForceGraph3DRef } from "@graft/components/graph/force-graph-3d"
import { NodePreview } from "@graft/components/graph/node-preview"
import { GraphControls } from "@graft/components/graph/graph-controls"
import { TagRenameDialog } from "@graft/components/graph/tag-rename-dialog"
import { useCraftGraph } from "@graft/hooks/use-craft-graph"
import { filterGraphData } from "@graft/lib/graph/interaction"
import type { GraphData, GraphNode } from "@graft/lib/graph"
import { importWithReload } from "@graft/lib/lazy-import"

// three.js loads only when someone switches to 3D.
const ForceGraph3DComponent = React.lazy(() =>
  importWithReload(() => import("@graft/components/graph/force-graph-3d")).then((m) => ({ default: m.ForceGraph3DComponent }))
)

const EMPTY_GRAPH: GraphData = { nodes: [], links: [] }

const STORAGE_KEY_3D_MODE = "graft_3d_mode"
const STORAGE_KEY_ORBITING = "graft_orbiting"
const STORAGE_KEY_ORBIT_SPEED = "graft_orbit_speed"
const STORAGE_KEY_BLOOM_MODE = "graft_bloom_mode"
const STORAGE_KEY_SHOW_LABELS = "graft_show_labels"
const STORAGE_KEY_SHOW_WIKILINKS = "graft_show_wikilinks"
const STORAGE_KEY_SHOW_TAGS = "graft_show_tags"
const STORAGE_KEY_SHOW_FOLDERS = "graft_show_folders"

const getStoredBoolean = (key: string, defaultValue: boolean): boolean => {
  if (typeof window === "undefined") return defaultValue
  const stored = localStorage.getItem(key)
  return stored !== null ? stored === "true" : defaultValue
}

const getStoredNumber = (key: string, defaultValue: number): number => {
  if (typeof window === "undefined") return defaultValue
  const stored = localStorage.getItem(key)
  const parsed = stored !== null ? parseFloat(stored) : defaultValue
  return Number.isFinite(parsed) ? parsed : defaultValue
}

export default function GraftApp() {
  const { graphData, isLoading, isRefreshing, error, progress, reload, refresh, cancel, applyTagRename } = useCraftGraph()
  const [selectedNode, setSelectedNode] = React.useState<GraphNode | null>(null)
  const [tagRenameNode, setTagRenameNode] = React.useState<GraphNode | null>(null)

  // Keep selectedNode fresh when graphData updates (e.g. after incremental refresh)
  React.useEffect(() => {
    if (!graphData) return
    setSelectedNode(prev => {
      if (!prev) return prev
      return graphData.nodes.find(n => n.id === prev.id) ?? null
    })
  }, [graphData])
  const [dimensions, setDimensions] = React.useState({ width: 0, height: 0 })
  const [is3D, setIs3D] = React.useState(() => getStoredBoolean(STORAGE_KEY_3D_MODE, false))
  const [isOrbiting, setIsOrbiting] = React.useState(() => getStoredBoolean(STORAGE_KEY_ORBITING, false))
  const [orbitSpeed, setOrbitSpeed] = React.useState(() => getStoredNumber(STORAGE_KEY_ORBIT_SPEED, 1))
  const [bloomMode, setBloomMode] = React.useState(() => getStoredBoolean(STORAGE_KEY_BLOOM_MODE, false))
  const [showLabels, setShowLabels] = React.useState(() => getStoredBoolean(STORAGE_KEY_SHOW_LABELS, false))
  const [showWikilinks, setShowWikilinks] = React.useState(() => getStoredBoolean(STORAGE_KEY_SHOW_WIKILINKS, true))
  const [showTags, setShowTags] = React.useState(() => getStoredBoolean(STORAGE_KEY_SHOW_TAGS, false))
  const [showFolders, setShowFolders] = React.useState(() => getStoredBoolean(STORAGE_KEY_SHOW_FOLDERS, false))

  const graph2DRef = React.useRef<ForceGraphRef>(null)
  const graph3DRef = React.useRef<ForceGraph3DRef>(null)

  // The canvas takes the size of its container (.graft-app), which CSS sizes
  // to the viewport below the site header.
  const containerRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const updateDimensions = () => {
      const rect = el.getBoundingClientRect()
      setDimensions({ width: Math.round(rect.width), height: Math.round(rect.height) })
    }
    updateDimensions()
    const observer = new ResizeObserver(updateDimensions)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Save settings to localStorage
  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_3D_MODE, String(is3D))
  }, [is3D])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_ORBITING, String(isOrbiting))
  }, [isOrbiting])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_ORBIT_SPEED, String(orbitSpeed))
  }, [orbitSpeed])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_BLOOM_MODE, String(bloomMode))
  }, [bloomMode])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_SHOW_LABELS, String(showLabels))
  }, [showLabels])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_SHOW_WIKILINKS, String(showWikilinks))
  }, [showWikilinks])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_SHOW_TAGS, String(showTags))
  }, [showTags])

  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEY_SHOW_FOLDERS, String(showFolders))
  }, [showFolders])

  // Disable orbit and bloom mode when switching to 2D mode
  React.useEffect(() => {
    if (!is3D) {
      if (isOrbiting) {
        setIsOrbiting(false)
      }
      if (bloomMode) {
        setBloomMode(false)
      }
    }
  }, [is3D, isOrbiting, bloomMode])

  // Filter graph data based on linking type toggles
  const filteredGraphData = React.useMemo(() => {
    if (!graphData) return null;
    return filterGraphData(graphData, { showWikilinks, showTags, showFolders });
  }, [graphData, showWikilinks, showTags, showFolders]);

  const handleNodeSelect = React.useCallback((nodeId: string) => {
    if (!graphData) return
    const node = graphData.nodes.find(n => n.id === nodeId)
    if (node) {
      setSelectedNode(node)
    }
  }, [graphData])

  const handleRecenter = React.useCallback(() => {
    if (is3D) {
      graph3DRef.current?.recenter()
    } else {
      graph2DRef.current?.recenter()
    }
  }, [is3D])

  const handleClearSelection = React.useCallback(() => {
    setSelectedNode(null)
  }, [])

  return (
    <div ref={containerRef} className="graft-app relative w-full overflow-hidden">
      <GraphControls
        graphData={graphData}
        isLoading={isLoading}
        isRefreshing={isRefreshing}
        progress={progress}
        error={error}
        onReload={reload}
        onRefresh={refresh}
        onCancel={cancel}
        onRecenter={handleRecenter}
        is3DMode={is3D}
        onIs3DModeChange={setIs3D}
        isOrbiting={isOrbiting}
        onIsOrbitingChange={setIsOrbiting}
        orbitSpeed={orbitSpeed}
        onOrbitSpeedChange={setOrbitSpeed}
        onNodeSelect={handleNodeSelect}
        bloomMode={bloomMode}
        onBloomModeChange={setBloomMode}
        showLabels={showLabels}
        onShowLabelsChange={setShowLabels}
        showWikilinks={showWikilinks}
        onShowWikilinksChange={setShowWikilinks}
        showTags={showTags}
        onShowTagsChange={setShowTags}
        showFolders={showFolders}
        onShowFoldersChange={setShowFolders}
      />
      
      {is3D ? (
        <React.Suspense fallback={null}>
        <ForceGraph3DComponent
          ref={graph3DRef}
          data={filteredGraphData ?? EMPTY_GRAPH}
          onNodeClick={setSelectedNode}
          onBackgroundClick={handleClearSelection}
          selectedNode={selectedNode}
          width={dimensions.width}
          height={dimensions.height}
          isOrbiting={isOrbiting}
          orbitSpeed={orbitSpeed}
          bloomMode={bloomMode}
          showLabels={showLabels}
        />
        </React.Suspense>
      ) : (
        <ForceGraph
          ref={graph2DRef}
          data={filteredGraphData ?? EMPTY_GRAPH}
          onNodeClick={setSelectedNode}
          onBackgroundClick={handleClearSelection}
          selectedNode={selectedNode}
          width={dimensions.width}
          height={dimensions.height}
          showLabels={showLabels}
        />
      )}

      <NodePreview
        node={selectedNode}
        graphData={graphData}
        onClose={handleClearSelection}
        onNodeSelect={handleNodeSelect}
        onTagRename={(node) => setTagRenameNode(node)}
      />

      {tagRenameNode && graphData && (
        <TagRenameDialog
          node={tagRenameNode}
          graphData={graphData}
          onClose={() => setTagRenameNode(null)}
          onRenameComplete={(renameMap) => {
            setTagRenameNode(null)
            setSelectedNode(null)
            applyTagRename(renameMap)
          }}
        />
      )}
    </div>
  )
}
