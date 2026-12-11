import { useEffect } from "react"

/** The shape of a vault CSS snippet, without coupling UI to a transport. */
export type CssSnippet = {
  name: string
  css: string
}

export type SnippetStylesProps = {
  /** Every snippet in the vault, in the order they should cascade. */
  snippets: readonly CssSnippet[]
  /** Names enabled in workspace settings. */
  enabled: readonly string[]
}

/**
 * Injects enabled snippets as unlayered styles at the end of `document.head`.
 * They therefore follow the app's layered Tailwind CSS and override it at
 * equal specificity without `!important` (issue #72). Only the enabled set is
 * mounted; disabling a snippet removes its style immediately.
 */
export function SnippetStyles({ snippets, enabled }: SnippetStylesProps) {
  useEffect(() => {
    const styles = snippets
      .filter((snippet) => enabled.includes(snippet.name))
      .map((snippet) => {
        const style = document.createElement("style")
        style.dataset.rockySnippet = snippet.name
        style.textContent = snippet.css
        document.head.append(style)
        return style
      })
    return () => {
      for (const style of styles) style.remove()
    }
  }, [snippets, enabled])

  return null
}
