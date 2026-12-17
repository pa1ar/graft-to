// After a Graft deploy the old hashed chunks are gone. A tab opened before
// the deploy then fails to load a lazy chunk (3D view, bloom, labels).
// Reload once to pick up the new bundle; a second failure is a real error.
const RELOAD_KEY = "graft_chunk_reload"

export function importWithReload<T>(load: () => Promise<T>): Promise<T> {
  return load().then(
    (module) => {
      try { sessionStorage.removeItem(RELOAD_KEY) } catch {}
      return module
    },
    (error) => {
      let reloaded = false
      try { reloaded = sessionStorage.getItem(RELOAD_KEY) === "1" } catch {}
      if (!reloaded && typeof location !== "undefined") {
        try { sessionStorage.setItem(RELOAD_KEY, "1") } catch {}
        location.reload()
        return new Promise<T>(() => {})
      }
      throw error
    },
  )
}
