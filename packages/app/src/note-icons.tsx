import type { Client, TreeNode, VaultRef } from "@rocky/client"
import { cn } from "@rocky/ui/lib/utils"
import {
  FileIcon,
  FileTextIcon,
  type LucideIcon,
  ShapesIcon,
} from "lucide-react"
import {
  createContext,
  createElement,
  type ReactNode,
  use,
  useEffect,
  useMemo,
  useState,
} from "react"

import { useLucideSet } from "./lucide-icons.ts"
import { isOneCharacter, readNoteIcon } from "./note-icon.ts"
import { isDrawingPath } from "./paths.ts"

/** The `icon` property of each note that has one, by path. */
export type NoteIcons = ReadonlyMap<string, string>

const NONE: NoteIcons = new Map()
const NoteIconsContext = createContext(NONE)

function iconsIn(tree: TreeNode): NoteIcons {
  const icons = new Map<string, string>()
  function walk(node: TreeNode): void {
    if (node.icon) icons.set(node.path, node.icon)
    if (node.folderNote && node.folderNoteIcon)
      icons.set(node.folderNote, node.folderNoteIcon)
    for (const child of node.children) walk(child)
  }
  walk(tree)
  return icons
}

const same = (a: NoteIcons, b: NoteIcons) =>
  a.size === b.size && [...a].every(([path, icon]) => b.get(path) === icon)

/**
 * Gives what shows notes their icons, as the vault's tree has them. All of
 * them at once, so that a note never has one icon here and another there.
 */
export function NoteIconsProvider({
  client,
  vault,
  revision,
  children,
}: {
  client: Client | undefined
  vault: VaultRef | undefined
  /** Changes when the vault's content does, to read them again. */
  revision: number
  children: ReactNode
}) {
  const [read, setRead] = useState<{
    vault: VaultRef
    tree: TreeNode
    icons: NoteIcons
  }>()
  useEffect(() => {
    if (!client || !vault) return
    let stale = false
    client.tree().then(
      (tree) => {
        if (stale) return
        setRead((known) => {
          if (known?.vault !== vault)
            return { vault, tree, icons: iconsIn(tree) }
          // Most changes are to what files hold, and not to the tree.
          if (known.tree === tree) return known
          const icons = iconsIn(tree)
          return {
            vault,
            tree,
            icons: same(known.icons, icons) ? known.icons : icons,
          }
        })
      },
      // The file tree says so; the icons stay as they are, for the next time.
      () => {},
    )
    return () => {
      stale = true
    }
    // A new revision means the vault changed, so what was read may be old.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [client, vault, revision])
  return (
    <NoteIconsContext value={read && read.vault === vault ? read.icons : NONE}>
      {children}
    </NoteIconsContext>
  )
}

/** The `icon` property of the note at `path`, if it has one. */
export function useIconOf(path: string): string | undefined {
  return use(NoteIconsContext).get(path)
}

/** The `icon` properties in the vault, those that most notes have first. */
export function useIconsInUse(): string[] {
  const icons = use(NoteIconsContext)
  return useMemo(() => {
    const counts = new Map<string, number>()
    for (const icon of icons.values())
      counts.set(icon, (counts.get(icon) ?? 0) + 1)
    return [...counts].toSorted(([, a], [, b]) => b - a).map(([icon]) => icon)
  }, [icons])
}

/** What the `icon` property `value` shows, or `otherwise`. */
export function IconOf({
  value,
  otherwise,
  className,
}: {
  value: string | undefined
  otherwise: LucideIcon
  className?: string
}) {
  const icon = value === undefined ? undefined : readNoteIcon(value)
  const named = icon?.name !== undefined
  const set = useLucideSet(named)
  const found = named ? set?.findIcon(icon.name ?? "")?.Icon : undefined
  // Until the names are known, a text could turn into an icon.
  if (!found && icon?.text !== undefined && (!named || set))
    return <TextIcon text={icon.text} className={className} />
  return createElement(found ?? otherwise, { "aria-hidden": true, className })
}

/** One or two characters in the space of an icon, however wide they are. */
function TextIcon({ text, className }: { text: string; className?: string }) {
  const latin = /^[\p{Script=Latin}\d]+$/u.test(text.normalize())
  return (
    <span
      aria-hidden
      data-text-icon=""
      className={cn(
        "inline-flex items-center justify-center overflow-hidden text-xs leading-none font-semibold whitespace-nowrap select-none",
        className,
        "size-4 shrink-0",
      )}
    >
      <span
        className={cn(
          "shrink-0",
          !isOneCharacter(text) &&
            (latin ? "scale-75 tracking-tighter" : "scale-60"),
        )}
      >
        {text}
      </span>
    </span>
  )
}

/** The icon of the note or file at `path`: its own, or its document type's. */
export function NoteIcon({
  path,
  file = false,
  className,
}: {
  path: string | undefined
  /** Whether it is no note. */
  file?: boolean
  className?: string
}) {
  const icons = use(NoteIconsContext)
  return (
    <IconOf
      value={path === undefined ? undefined : icons.get(path)}
      otherwise={
        file
          ? FileIcon
          : path !== undefined && isDrawingPath(path)
            ? ShapesIcon
            : FileTextIcon
      }
      className={className}
    />
  )
}
