import { useEffect, useState } from "react"

/**
 * Whether the viewport matches `query`, following it live. Without
 * `matchMedia` (or before it exists) the answer is false, so the layout
 * stays the wide one.
 */
export function useMediaQuery(query: string): boolean {
  const supported =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
  const [matches, setMatches] = useState(
    () => supported && window.matchMedia(query).matches,
  )
  useEffect(() => {
    if (!supported) return
    const list = window.matchMedia(query)
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches)
    list.addEventListener("change", onChange)
    return () => list.removeEventListener("change", onChange)
  }, [query, supported])
  return matches
}
