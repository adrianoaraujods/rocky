import {
  type ChildNote,
  type MadeFile,
  ClientError,
  type FolderChanges,
  type LinkRewrite,
  type TreeNode,
  type Unreadable,
  type UnreadLinks,
  type VaultRef,
  type WorkspaceSettings,
  vaultName,
} from "@rocky/client"
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

import { download } from "./download.ts"
import { isHidden } from "./hidden-files.ts"
import { typingElsewhere } from "./jumps.ts"
import { isInternetShortcut } from "./internet-shortcut.ts"
import { BUILT_IN_PLUGINS, documentTypeAt, pluginEnabled } from "./plugins.ts"
import {
  fileNameOf,
  freeFileName,
  freeNoteName,
  isBlank,
  type NewFileType,
  newFileTypes,
  newNoteName,
  nextFreeName,
  textOf,
} from "./new-files.ts"
import { movedIds, noteOf, type OpenedRows, parentFolder } from "./tree-rows.ts"
import { extensionOf, noteName, stemOf } from "./paths.ts"
import { ScriptCancelled, TemplateScriptsContext } from "./template-scripts.tsx"
import { type Template, typeOfTemplate } from "./templates.ts"
import { applyProfile, type Profile } from "./profiles.ts"
import sampleNote from "./sample-note.typ?raw"
import { messageOf } from "./tab-state.tsx"
import type { TreeTarget } from "./tree-view.tsx"
import type { VaultSidebarProps } from "./vault-sidebar.tsx"
import { settingsOf } from "./vault-writes.ts"

/** What the name field is open for. */
export type Draft = {
  /** The name an empty field stands for: a free "Untitled". */
  suggested?: string
  /** What asked for it, focused again on Escape when it is not the focus. */
  opener?: HTMLElement | null
  /** The tree row it was asked for from, as a folder can be in several. */
  at?: string
  /** Tells its field from the one of an earlier draft of the same kind. */
  opening?: number
} & (
  | { action: "folder"; folder: string }
  /** A note in `folder`; of `type`, or the vault's default (issue #98). */
  | { action: "note"; folder: string; type?: NewFileType }
  /** A file of a type that is not a note, such as a drawing. */
  | { action: "file"; folder: string; type: NewFileType }
  /** A file made from the one at `template`, of whose type it is. */
  | { action: "template"; folder: string; type: NewFileType; template: string }
  /** A child note under a note (ADR-0025). */
  | { action: "child"; parent: string; row: string }
  /** `row` is the tree row it opens at: a clone shares its path with its home. */
  | { action: "rename"; node: TreeNode; row: string }
)

/** What the field of a draft is at: a row or a folder of the tree. */
const placeOf = (draft: Draft) => ("row" in draft ? draft.row : draft.folder)

/** The draft of a new `what` in `folder`: a type of file, or a folder. */
export function newDraft(what: NewFileType | "folder", folder: string): Draft {
  if (what === "folder") return { action: "folder", folder }
  return { action: what.note ? "note" : "file", folder, type: what }
}

/** The folder at `path` in `tree` ("" is `tree` itself). */
export function folderAt(tree: TreeNode, path: string): TreeNode | undefined {
  if (!path) return tree
  if (tree.path === path && tree.kind === "folder") return tree
  for (const child of tree.children) {
    // What is in a folder is at its home.
    if (child.clone) continue
    if (path !== child.path && !path.startsWith(`${child.path}/`)) continue
    const found = folderAt(child, path)
    if (found) return found
  }
  return undefined
}

/** What has the row of `path` in `tree`: its folder, for a folder note. */
export function entryAt(tree: TreeNode, path: string): TreeNode | undefined {
  if (!path) return tree
  const folder = folderAt(tree, parentFolder(path))
  if (folder?.folderNote === path) return folder
  return folder?.children.find((node) => node.path === path && !node.clone)
}

/** The file or folder at `path` in `tree`: for a folder note that, and not its
 * folder. */
export function fileAt(tree: TreeNode, path: string): TreeNode | undefined {
  const entry = entryAt(tree, path)
  return entry && entry.folderNote === path ? noteOf(entry) : entry
}

function suggestedName(tree: TreeNode, draft: Draft): string | undefined {
  switch (draft.action) {
    case "note":
    case "child":
      return freeNoteName(tree)
    case "file":
      return freeFileName(
        folderAt(tree, draft.folder),
        draft.type.extensions[0],
      )
    case "template":
      return draft.type.note
        ? freeNoteName(tree)
        : freeFileName(folderAt(tree, draft.folder), draft.type.extensions[0])
    case "folder":
      return freeFileName(folderAt(tree, draft.folder))
    case "rename":
      return undefined
  }
}

const linksNotUpdated = (path: string, cause: unknown) =>
  `Links to ${displayNameOf(path)} could not all be updated: ${String(cause)}`

/** How many a message about what could not be read names. */
const UNREAD_NAMED = 3

const keyOf = (one: UnreadLinks) => `${one.path}\n${one.reason}`

/** The first of `all`, each as `say` says it, and how many more there are. */
function firstOf<T>(all: readonly T[], say: (one: T) => string): string {
  const named = all.slice(0, UNREAD_NAMED).map(say)
  const more = all.length - named.length
  if (more > 0) named.push(`and ${more} more`)
  return named.join("; ")
}

/** What a rename could not look into, for the user to look after. */
const unreadLinks = (unread: readonly UnreadLinks[]) =>
  `Links in these files are not updated, as they could not be read: ${firstOf(unread, ({ path, reason }) => `${path} ${reason}`)}`

/** What an opened vault is shown without. */
const notRead = (unreadable: readonly Unreadable[]) =>
  `These could not be read, so what is in them is missing: ${firstOf(unreadable, ({ path, reason }) => `${path} (${reason})`)}`

/** A rename or move whose links would break (issue #67): the rewrites were
 * fetched before the operation and are previewed in a dialog, which waits
 * for the user's choice before the operation runs. */
type PendingRewrite = {
  /** The rewrites the operation would make, previewed in the dialog. */
  rewrites: LinkRewrite[]
  /** Asks for them again: a note may have been saved since. */
  plan: () => Promise<LinkRewrite[]>
  /** Does the rename or move, resolving to the path it lands at. */
  run: () => Promise<string>
  /** The path the entry has now, before the operation. */
  from: string
}

/** What is to move to a folder the user is asked for. */
type Moving = {
  node: TreeNode
  /** Takes the focus as the dialog closes; by default, what had it before. */
  opener?: HTMLElement
}

/** The folder whose settings, or what of them, the user is asked for. */
type FolderAsked = {
  folder: string
  what: "settings" | "items" | "icon"
  /** As in `Moving`. */
  opener?: HTMLElement
}

/** What a template is asked for: a file in `folder`. */
type Templating = {
  folder: string
  /** As in `Moving`. */
  opener?: HTMLElement | null
}

/** Vault lifecycle and file-tree operations, separate from tree rendering. */
export function useVaultSidebar({
  client,
  initialVault,
  onVaultOpen,
  onVaultOpening,
  onVaultFailed,
  onVaultRemembered,
  starting = false,
  startLeft,
  onStarted,
  offerProfile: offered,
  onOfferProfile,
  onOpenNote,
  onNoteCreated,
  onCursor,
  onOpenInternetShortcut,
  onOpenPluginFile,
  onBeforeRename,
  onBeforeMove,
  onBeforeRewrite,
  whileMoving = (_, run) => run(),
  onMoved,
  onRewritten,
  onBeforeCopy,
  onCopied,
  onFolderChanged,
  onBeforeTrash,
  onTrashed,
  actionsRef,
  onSettingsChanged,
  activePath,
  root = "",
  onRootChange,
  plugins = BUILT_IN_PLUGINS,
  settings: givenSettings,
  showHidden = false,
  treeShown,
  trees,
  onProblem,
}: VaultSidebarProps) {
  const { valuesFor } = use(TemplateScriptsContext)
  const [vault, setVault] = useState<
    { ref: VaultRef; tree: TreeNode } | undefined
  >(() =>
    initialVault
      ? {
          ref: initialVault,
          tree: { name: "", path: "", kind: "folder", children: [] },
        }
      : undefined,
  )
  const [ownSettings, setVaultSettings] = useState<WorkspaceSettings>()
  const vaultSettings = givenSettings ?? ownSettings
  // A joined vault's tree is still to be read.
  const [treeState, setTreeState] = useState<"loading" | "ready" | "failed">(
    initialVault ? "loading" : "ready",
  )
  const [error, setError] = useState<string>()
  const elsewhere = useRef({ treeShown, onProblem })
  useEffect(() => {
    elsewhere.current = { treeShown, onProblem }
  })
  /** Tells of what went wrong, elsewhere too when the tree does not show. */
  const fail = useCallback((message: string) => {
    setError(message)
    const { treeShown: shows, onProblem: tell } = elsewhere.current
    if (shows && !shows()) tell?.(message)
  }, [])
  const [draft, setOpenDraft] = useState<Draft>()
  const openings = useRef(0)
  /** Counts the vaults opened and closed. */
  const vaults = useRef(0)
  /** The spreadsheets that `tellUnread` told of. */
  const toldUnread = useRef(new Set<string>())
  const [opened, setOpened] = useState<OpenedRows>(new Map())
  const [target, setTarget] = useState<TreeTarget>()
  // The folder the user last went to in the tree, until another file is opened.
  const [selected, setSelected] = useState<string>()
  const [followed, setFollowed] = useState(activePath)
  if (activePath !== followed) {
    setFollowed(activePath)
    if (activePath) setSelected(undefined)
  }
  const [showTrash, setShowTrash] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  // A vault opened without saved settings offers a profile (issue #106).
  const [ownOffer, setOwnOffer] = useState(false)
  const offerProfile = offered ?? ownOffer
  const setOfferProfile = useCallback(
    (offer: boolean) => {
      setOwnOffer(offer)
      onOfferProfile?.(offer)
    },
    [onOfferProfile],
  )
  // A rename or move waiting on the link-rewrite preview dialog (issue #67).
  const [pending, setPending] = useState<PendingRewrite>()

  // What the folder dialog is open for.
  const [moving, setMoving] = useState<Moving>()

  // What the dialog for another place to show something in is open for.
  const [cloning, setCloning] = useState<Moving>()

  // What a folder's dialog is open for.
  const [folderAsked, setFolderAsked] = useState<FolderAsked>()

  // What is renamed in a dialog, where the tree does not show to do it in.
  const [renaming, setRenaming] = useState<Moving>()

  // What the template dialog is open for.
  const [templating, setTemplating] = useState<Templating>()

  /** Opens or closes rows of the tree. */
  const toggleRows = useCallback((ids: readonly string[], open: boolean) => {
    setOpened((current) => {
      if (ids.every((id) => current.get(id) === open)) return current
      const next = new Map(current)
      for (const id of ids) next.set(id, open)
      return next
    })
  }, [])
  const toggleRow = useCallback(
    (id: string, open: boolean) => toggleRows([id], open),
    [toggleRows],
  )

  const shownTree = vault?.tree
  /** Opens a name field, and the rows it is in; undefined closes it. */
  const setDraft = useCallback(
    (next: Draft | undefined) => {
      const opening = ++openings.current
      setOpenDraft((current) =>
        next && shownTree
          ? {
              ...next,
              suggested: suggestedName(shownTree, next),
              // Asked for again while it is open: the same field.
              opening: current?.opening ?? opening,
            }
          : undefined,
      )
      if (next?.action === "child") toggleRow(next.row, true)
      else if (next?.at?.includes(">")) toggleRow(next.at, true)
      else if (next && next.action !== "rename") {
        for (let at = next.folder; at; at = parentFolder(at))
          toggleRow(at, true)
      }
    },
    [toggleRow, shownTree],
  )

  /**
   * Closes the field that `done` was typed in. Another may have been opened
   * while its name was applied, which stays.
   */
  function closeDraft(done: Draft) {
    setOpenDraft((current) =>
      current?.action === done.action && placeOf(current) === placeOf(done)
        ? undefined
        : current,
    )
  }

  const inRoot = (path: string) =>
    !root || path === root || path.startsWith(`${root}/`)
  /** The folder at `path`, or the closest one above it that this tree has. */
  const closest = useCallback(
    (path: string) => {
      const known = (at: string) =>
        !at ||
        ((showHidden || !isHidden(at)) &&
          !!(shownTree && folderAt(shownTree, at)))
      let at = path
      while (!known(at)) at = parentFolder(at)
      return at
    },
    [showHidden, shownTree],
  )
  // Where New file and New folder make things: the selected folder, or else
  // the open file's.
  const openIn = closest(parentFolder(activePath ?? ""))
  const wanted = selected === undefined ? openIn : closest(selected)
  const newIn = inRoot(wanted) ? wanted : root

  /** Asks for the name of the file to make from `template`. */
  function draftFrom(template: Template) {
    if (!templating) return
    const { folder, opener } = templating
    // Its name field is a row of the tree.
    if (!inRoot(folder)) onRootChange?.("")
    const type = typeOfTemplate(template, plugins, vaultSettings)
    setTemplating(undefined)
    setDraft({
      action: "template",
      folder,
      type,
      template: template.path,
      opener,
    })
  }

  /** The selected folder stays selected as it, or the open file, moves. */
  function followMove(from: string, to: string) {
    const follow = (path: string | undefined) =>
      path === from || path?.startsWith(`${from}/`)
        ? `${to}${path.slice(from.length)}`
        : path
    setSelected(follow)
    setFollowed(follow)
  }
  function moved(from: string, to: string) {
    followMove(from, to)
    onMoved?.(from, to)
  }

  /** Keeps folders open, and goes to the entry, after a rename or move. */
  const entryMoved = useCallback((from: string, to: string) => {
    if (to !== from) setOpened((current) => movedIds(current, from, to))
    setTarget({ path: to })
  }, [])

  // What had the focus when the settings or the Trash last opened.
  const dialogOpener = useRef<Element | null>(null)
  /**
   * Where the focus goes as they close: back to it (`true`), or, when it was a
   * ribbon button and a resize to or from a phone's width made the ribbon
   * anew, to the button that took its place.
   */
  const dialogFocus = useCallback((): HTMLElement | true => {
    const opener = dialogOpener.current
    const label = opener?.isConnected
      ? null
      : opener?.getAttribute("aria-label")
    return (
      (label &&
        document.querySelector<HTMLElement>(
          `[data-ribbon] button[aria-label="${CSS.escape(label)}"]`,
        )) ||
      true
    )
  }, [])

  /** Closes the open vault, back to the vault picker. */
  const closeVault = useCallback(async () => {
    // Closing the note saves it into this vault while it is still the open
    // one, and closes its tabs: they belong to the vault going away.
    onVaultOpening?.(true)
    try {
      // One that cannot be saved keeps the whole vault open.
      if ((await onOpenNote(undefined)) === false) return
      vaults.current++
      setVault(undefined)
      setVaultSettings(undefined)
      setDraft(undefined)
      setOpened(new Map())
      setSelected(undefined)
      setTarget(undefined)
      setMoving(undefined)
      setCloning(undefined)
      setRenaming(undefined)
      setFolderAsked(undefined)
      setTemplating(undefined)
      setShowTrash(false)
      setError(undefined)
      setShowSettings(false)
      setOfferProfile(false)
    } finally {
      onVaultOpening?.(false)
    }
  }, [onOpenNote, onVaultOpening, setDraft, setOfferProfile])

  /** Saves the browser vault as a zip, downloaded like any browser download. */
  const exportVault = useCallback(
    async (ref: VaultRef) => {
      try {
        const bytes = await client.exportVault?.()
        if (!bytes) return
        download(`${vaultName(ref)}.zip`, bytes, "application/zip")
        setError(undefined)
      } catch (cause) {
        setError(`The vault could not be exported: ${String(cause)}`)
      }
    },
    [client],
  )

  const readTree = useCallback(async () => {
    const tree = await client.tree()
    // What other programs change is mostly what files hold, and not the tree.
    setVault((open) => (!open || open.tree === tree ? open : { ...open, tree }))
    setTreeState("ready")
    return tree
  }, [client])

  // For what other trees show of the vault.
  const own = useRef<() => void>(undefined)
  useEffect(() => {
    if (!trees) return
    const read = () => {
      // One that fails leaves the tree as it is, for the next.
      readTree().catch(() => {})
    }
    own.current = read
    trees.add(read)
    return () => void trees.delete(read)
  }, [trees, readTree])
  /** Reads the tree after a change, and has the others do so too. */
  const refreshTree = useCallback(() => {
    trees?.forEach((read) => read !== own.current && read())
    return readTree()
  }, [readTree, trees])

  /** Reads the tree again after it could not be read. */
  const retryTree = useCallback(() => {
    setTreeState("loading")
    refreshTree().catch(() => setTreeState("failed"))
  }, [refreshTree])

  /**
   * Tells of the files that a rename or move left as they are, because
   * their links cannot be read: once of each, as it is so for all to come.
   */
  const tellUnread = useCallback(async () => {
    try {
      const said = toldUnread.current
      const unread = (await client.unreadLinks()).filter(
        (one) => !said.has(keyOf(one)),
      )
      if (unread.length === 0) return
      for (const one of unread.slice(0, UNREAD_NAMED)) said.add(keyOf(one))
      fail(unreadLinks(unread))
    } catch (cause) {
      fail(`What links could not be updated is not known: ${String(cause)}`)
    }
  }, [client, fail])

  /**
   * Goes to the entry at `asked`, with the rows it is in open. For one that is
   * hidden, to the closest folder that is not ("" is the top of the vault).
   */
  function goTo(asked: string, tree = shownTree) {
    if (!tree) return
    let path = asked
    if (!showHidden && entryAt(tree, asked))
      while (isHidden(path)) path = parentFolder(path)
    if (root && !path.startsWith(`${root}/`)) onRootChange?.("")
    const folder = folderAt(tree, path) ? path : parentFolder(path)
    const around: string[] = []
    for (let at = folder; at; at = parentFolder(at)) around.push(at)
    toggleRows(around, true)
    setDraft(undefined)
    setSelected(folder)
    setTarget({ path, focus: true })
  }
  const showEntry = useEffectEvent(goTo)

  /**
   * Copies the file at `path` next to it, then goes to the copy, with its name
   * open to be typed over.
   */
  async function makeCopy(path: string) {
    const count = vaults.current
    const fields = openings.current
    const focus = document.activeElement
    let copy: string
    try {
      await onBeforeCopy?.(path)
      // It was in the vault that was open then.
      if (vaults.current !== count) return
      copy = await client.copyFile(path)
      onCopied?.()
      setError(undefined)
    } catch (cause) {
      setError(
        `${displayNameOf(path)} could not be copied: ${messageOf(cause)}`,
      )
      return
    }
    let tree: TreeNode
    try {
      tree = await refreshTree()
    } catch (cause) {
      setError(
        `${copy} was made, but the file tree could not be read again: ${messageOf(cause)}`,
      )
      return
    }
    const node = entryAt(tree, copy)
    // A large file takes a while: whoever types elsewhere by now goes on there.
    const busy =
      openings.current !== fields ||
      (typingElsewhere() && document.activeElement !== focus)
    if (vaults.current !== count || !node || busy) return
    // First, so that the row has the focus back once the name field closes.
    flushSync(() => goTo(copy, tree))
    if (showHidden || !isHidden(copy))
      setDraft({ action: "rename", node, row: copy })
  }
  const copyEntry = useEffectEvent((path: string) => void makeCopy(path))

  /**
   * Changes the settings of `folder`, which the tree then shows. Fails when they
   * could not be written.
   */
  async function changeFolder(folder: string, changes: FolderChanges) {
    const count = vaults.current
    // A tab with the file takes the change, or it would save the old text back.
    await whileMoving(settingsOf(folder), () =>
      client.changeFolderSettings(folder, changes),
    )
    if (vaults.current !== count) return
    onFolderChanged?.()
    setError(undefined)
    try {
      await refreshTree()
    } catch (cause) {
      setError(`The file tree could not be read again: ${messageOf(cause)}`)
    }
  }

  /** Changes the icon of `folder`, and tells when it cannot. */
  async function changeFolderIcon(folder: string, icon: string) {
    const count = vaults.current
    try {
      await changeFolder(folder, { icon })
    } catch (cause) {
      if (vaults.current === count)
        setError(
          `The icon of ${folder} could not be changed: ${messageOf(cause)}`,
        )
    }
  }

  /** Has the note at `path` be the folder note of the folder it is in. */
  async function chooseFolderNote(path: string) {
    const count = vaults.current
    try {
      await changeFolder(parentFolder(path), {
        index: path.slice(path.lastIndexOf("/") + 1),
      })
    } catch (cause) {
      if (vaults.current === count)
        setError(
          `${displayNameOf(path)} could not be made the folder note: ${messageOf(cause)}`,
        )
    }
  }
  const makeFolderNote = useEffectEvent(
    (path: string) => void chooseFolderNote(path),
  )

  /** Has `ask` ask for a folder for what has the row of `path`. */
  function askFor(path: string, ask: (asked: Moving) => void) {
    const entry = shownTree && entryAt(shownTree, path)
    // A folder note that was chosen is apart from its folder.
    const node =
      entry?.folderNoteChosen && entry.folderNote === path
        ? noteOf(entry)
        : entry
    if (node) ask({ node })
    else fail(`${path} is not in the file tree.`)
  }
  const moveEntry = useEffectEvent((path: string, opener?: HTMLElement) =>
    askFor(path, ({ node }) => setMoving({ node, opener })),
  )
  /** Has the name of the file at `path` typed: in the tree, when that shows. */
  const renameEntry = useEffectEvent((path: string, opener?: HTMLElement) =>
    askFor(path, ({ node }) => {
      if (!treeShown?.() || (!showHidden && isHidden(node.path)))
        return setRenaming({ node, opener })
      // The rows it is in open first, or there is none to have the field.
      flushSync(() => goTo(node.path))
      setDraft({ action: "rename", node, row: node.path, opener })
    }),
  )
  /** Deletes the file at `path`; false when it could not be. */
  const trashEntry = useEffectEvent(async (path: string) => {
    const node = shownTree && fileAt(shownTree, path)
    if (node) return trash(node)
    fail(`${path} is not in the file tree.`)
    return false
  })
  const showEntryAlsoIn = useEffectEvent((path: string) =>
    askFor(path, setCloning),
  )

  /**
   * Puts something inside the note or folder at `parent` with `put`. A plain
   * note may move for it (`X.typ` to `X/X.typ`): its tabs and the links to it
   * follow. Its edits are saved first (`onBeforeRename`, `onBeforeRewrite`).
   */
  async function putInside(parent: string, put: () => Promise<ChildNote>) {
    let failure: string | undefined
    let parentMoved = false
    const child = await whileMoving(parent, async () => {
      const made = await put()
      const { parent: now, rewrites } = made
      if (now === parent) return made
      parentMoved = true
      moved(parent, now)
      onRewritten?.(rewrites.map(({ note }) => note))
      try {
        if (rewrites.length > 0) await client.applyLinkRewrites(rewrites)
      } catch (cause) {
        // It is there all the same.
        failure = linksNotUpdated(parent, cause)
      }
      return made
    })
    if (failure !== undefined) setError(failure)
    else if (parentMoved) await tellUnread()
    return child
  }

  /** Shows `node` in the folder or note at `place` too ("" for the vault root). */
  async function showAlsoIn(node: TreeNode, place: string) {
    const count = vaults.current
    const isNote = shownTree && entryAt(shownTree, place)?.kind === "note"
    let shownIn: string
    try {
      if (isNote) {
        await onBeforeRename?.(place)
        await onBeforeRewrite?.()
      }
      // It was in the vault that was open then.
      if (vaults.current !== count) return
      setError(undefined)
      const put = () => client.addClone(node.path, place)
      const { parent } = await (isNote
        ? putInside(place, put)
        : whileMoving(settingsOf(place), put))
      if (vaults.current !== count) return
      shownIn = isNote ? parentFolder(parent) : parent
    } catch (cause) {
      if (vaults.current === count)
        setError(
          `${displayName(node)} could not be shown in ${place ? displayNameOf(place) : "the top level"}: ${messageOf(cause)}`,
        )
      return
    }
    try {
      await refreshTree()
    } catch (cause) {
      setError(`The file tree could not be read again: ${messageOf(cause)}`)
      return
    }
    for (let at = shownIn; at; at = parentFolder(at)) toggleRow(at, true)
  }

  // Hands the actions to whoever asked for them while a vault is open.
  useEffect(() => {
    if (!actionsRef) return
    actionsRef.current = vault
      ? {
          newNote: (folder = newIn) => setDraft({ action: "note", folder }),
          newFile: (key, folder = newIn) => {
            // A type whose plugin is off cannot be created.
            const type = newFileTypes(plugins, vaultSettings).find(
              (candidate) => candidate.key === key,
            )
            if (type) setDraft(newDraft(type, folder))
          },
          newFolder: (folder = newIn) => setDraft(newDraft("folder", folder)),
          newFromTemplate: (folder = openIn) => setTemplating({ folder }),
          showEntry: (path) => showEntry(path),
          makeCopy: (path) => copyEntry(path),
          moveEntry: (path, opener) => moveEntry(path, opener),
          renameEntry: (path, opener) => renameEntry(path, opener),
          trashEntry: (path) => trashEntry(path),
          showAlsoIn: (path) => showEntryAlsoIn(path),
          showFolderSettings: (folder = openIn) =>
            setFolderAsked({ folder, what: "settings" }),
          reorderItems: (folder = openIn) =>
            setFolderAsked({ folder, what: "items" }),
          makeFolderNote: (path) => makeFolderNote(path),
          refreshTree: async () => void (await refreshTree()),
          showMoved: async () => {
            await refreshTree().catch(() => {})
            await tellUnread()
          },
          showSettings: () => {
            dialogOpener.current = document.activeElement
            setShowSettings(true)
          },
          showTrash: () => {
            dialogOpener.current = document.activeElement
            setShowTrash(true)
          },
          ...(client.exportVault && vault.ref.kind === "browser"
            ? { exportVault: () => void exportVault(vault.ref) }
            : {}),
          switchVault: closeVault,
        }
      : undefined
    return () => {
      actionsRef.current = undefined
    }
  }, [
    actionsRef,
    vault,
    closeVault,
    client,
    exportVault,
    refreshTree,
    tellUnread,
    newIn,
    openIn,
    plugins,
    setDraft,
    vaultSettings,
  ])

  // Extra instances join the vault the shared client already has open. The
  // permanent instance did the opening and settings propagation; this instance
  // only needs its own tree and document-type settings.
  useEffect(() => {
    if (!initialVault) return
    let current = true
    void client.tree().then(
      (tree) => {
        if (!current) return
        setVault((open) => open && { ...open, tree })
        setTreeState("ready")
      },
      () => {
        if (current) setTreeState("failed")
      },
    )
    void client.readSettings().then(
      (read) => {
        if (current) setVaultSettings(read)
      },
      () => {
        // As in the permanent tree, a settings read failure is non-fatal.
      },
    )
    return () => {
      current = false
    }
  }, [client, initialVault])

  // The watcher's sweep (issue #60): when the vault's storage changes
  // outside Rocky, re-read the tree so added, changed and deleted entries
  // show up.
  useEffect(() => {
    if (!vault || !client.watchVault) return
    return client.watchVault(() => {
      // One that fails leaves the tree as it is, for the next.
      readTree().catch(() => {})
    })
  }, [client, vault, readTree])

  /** Runs the pending rename or move (issue #67), rewriting links when the
   * user chose to update them. Closing the dialog leaves it unrun. */
  async function finishPending(updateLinks: boolean) {
    const action = pending
    setPending(undefined)
    if (!action) return
    const done: { landed?: string } = {}
    try {
      if (updateLinks)
        await onBeforeRewrite?.(action.rewrites.map(({ note }) => note))
      await whileMoving(action.from, async () => {
        const rewrites = updateLinks ? await action.plan() : []
        done.landed = await action.run()
        if (rewrites.length === 0) return
        // Some notes may be updated even if not all can be.
        onRewritten?.(rewrites.map(({ note }) => note))
        await client.applyLinkRewrites(rewrites)
      })
      setError(undefined)
      if (updateLinks) await tellUnread()
    } catch (cause) {
      const name = displayNameOf(action.from)
      fail(
        done.landed === undefined
          ? `${name} could not be updated: ${String(cause)}`
          : linksNotUpdated(action.from, cause),
      )
    }
    await refreshTree()
    if (done.landed !== undefined) entryMoved(action.from, done.landed)
  }

  /**
   * Removes a clone position, or sends a home note, file or folder to trash.
   * False when it could not.
   */
  async function trash(node: TreeNode): Promise<boolean> {
    let done = true
    if (node.clone) {
      const { path, cloneParent } = node
      try {
        if (cloneParent === undefined)
          throw new Error("the folder that shows it is unknown")
        const settings = settingsOf(cloneParent)
        await whileMoving(settings, async () => {
          await client.removeClone(path, cloneParent)
          onRewritten?.([settings], "edits")
        })
        setError(undefined)
      } catch (cause) {
        done = false
        setError(`${displayName(node)} could not be unlinked: ${String(cause)}`)
      }
      await refreshTree()
      return done
    }
    try {
      await onBeforeTrash?.(node.path)
      // The settings of the folders that show it name it no more.
      await whileMoving(node.path, () => client.trash(node.path))
      onTrashed?.(node.path)
      setError(undefined)
    } catch (cause) {
      done = false
      fail(`${displayName(node)} could not be deleted: ${String(cause)}`)
    }
    await refreshTree()
    return done
  }

  /** Moves the entry at `path` into `folder` ("" for the vault root). */
  async function moveNode(path: string, folder: string) {
    let landed: string | undefined
    try {
      await onBeforeMove?.(path)
      // Issue #67: preview the link rewrites the move would make. When
      // there are some, the dialog waits for the user's choice; closing it
      // aborts the move.
      const rewrites = await client.moveRewrites(path, folder)
      if (rewrites.length > 0) {
        setPending({
          rewrites,
          plan: () => client.moveRewrites(path, folder),
          from: path,
          run: async () => {
            const to = await client.moveTo(path, folder)
            if (to !== path) moved(path, to)
            return to
          },
        })
        return
      }
      landed = await whileMoving(path, async () => {
        const to = await client.moveTo(path, folder)
        if (to !== path) moved(path, to)
        return to
      })
      setError(undefined)
      if (landed !== path) await tellUnread()
    } catch (cause) {
      const name = path.slice(path.lastIndexOf("/") + 1)
      setError(`${name} could not be moved: ${String(cause)}`)
    }
    await refreshTree()
    if (landed !== undefined) entryMoved(path, landed)
  }

  /**
   * Opens the vault `ref`; false when it cannot be, which the user is told. Once
   * `left` is true, what is still to come of it is dropped.
   */
  async function openVault(
    ref: VaultRef,
    {
      atStart = false,
      left = () => false,
    }: { atStart?: boolean; left?: () => boolean } = {},
  ): Promise<boolean> {
    onVaultOpening?.(true, ref)
    try {
      const unsaved = await client.openVault(ref)
      if (left()) return false
      onVaultRemembered?.(ref, unsaved ?? undefined)
      let tree = await client.tree()
      if (!atStart && tree.children.length === 0 && ref.kind === "browser") {
        // A new browser vault starts with a note to try the editor on.
        // Folders on the device are left as they are.
        await client.writeNote("Welcome.typ", sampleNote)
        tree = await client.tree()
      }
      // Settings decide which files have plugin views. Apply them before the
      // tree becomes interactive so an Image-disabled vault never opens an
      // image tab while its settings are still arriving. A settings read
      // failure stays non-fatal, as it was when this read happened in the
      // background.
      const settings = await client.readSettings().catch(() => undefined)
      if (left()) return false
      if (settings) {
        setVaultSettings(settings)
        onSettingsChanged?.(settings)
      }
      // A vault without saved settings is being opened for the first time.
      const fresh = !(await client.hasSettings().catch(() => true))
      if (left()) return false
      await onVaultOpen?.(ref, settings)
      if (left()) return false
      toldUnread.current.clear()
      setVault({ ref, tree })
      setTreeState("ready")
      setOfferProfile(fresh)
      setError(undefined)
      // Not waited for: the notes of a large vault may still be being read.
      const count = ++vaults.current
      client.unreadable().then(
        (unreadable) => {
          if (vaults.current !== count || unreadable.length === 0) return
          // What went wrong meanwhile matters more.
          setError((shown) => shown ?? notRead(unreadable))
        },
        () => {
          // The vault is open all the same.
        },
      )
      return true
    } catch (cause) {
      if (left()) return false
      const message = `${vaultName(ref)} could not be opened: ${String(cause)}`
      setError(onVaultFailed ? undefined : message)
      onVaultFailed?.(message)
      return false
    } finally {
      if (!left()) onVaultOpening?.(false)
    }
  }

  /** Rocky starts on `last`, the vault opened last. */
  const startOn = useEffectEvent(async (last: VaultRef | null) => {
    const left = () => startLeft?.() ?? false
    const failed =
      last !== null && !(await openVault(last, { atStart: true, left }))
    if (!left()) onStarted?.({ failed })
  })
  const startWithout = useEffectEvent((cause: unknown) => {
    setError(`The vault opened last could not be found: ${String(cause)}`)
    onStarted?.({ failed: true })
  })
  useEffect(() => {
    // A restored layout mounts the tree anew, in the vault just opened.
    if (!starting || initialVault) return
    let current = true
    const asked = client.lastVault?.() ?? Promise.resolve(null)
    asked.then(
      (last) => current && void startOn(last),
      (cause: unknown) => current && startWithout(cause),
    )
    return () => {
      current = false
    }
  }, [client, starting, initialVault])

  /** Applies saved settings to the editor and refreshes name warnings. */
  async function settingsSaved(settings: WorkspaceSettings) {
    setVaultSettings(settings)
    onSettingsChanged?.(settings)
    const tree = await client.tree()
    setVault((open) => open && { ...open, tree })
  }

  /**
   * Writes the picked profile's settings once; closing the dialog instead
   * saves the settings as they are. Either way the vault has settings from
   * now on, and nothing records which profile it was (issue #106).
   */
  async function chooseProfile(profile: Profile | undefined) {
    setOfferProfile(false)
    try {
      const current = vaultSettings ?? (await client.readSettings())
      const next = profile ? applyProfile(current, profile) : current
      await client.writeSettings(next)
      await settingsSaved(next)
    } catch (cause) {
      setError(`The profile could not be applied: ${String(cause)}`)
    }
  }

  /** Opens the note at `path` in its plugin's editor when it is not a Typst
   * note (a Markdown note, say); false when it is one. */
  function openInPlugin(path: string, keep: boolean): boolean {
    const documentType = documentTypeAt(BUILT_IN_PLUGINS, path)
    if (
      documentType?.note &&
      pluginEnabled(vaultSettings?.enabledPlugins, documentType.pluginId) &&
      onOpenPluginFile
    ) {
      onOpenPluginFile(
        { path, name: path.slice(path.lastIndexOf("/") + 1) },
        documentType.pluginId,
        documentType.id,
        keep,
      )
      return true
    }
    return false
  }

  /** Opens a note, or a folder's folder note (ADR-0022). */
  async function openNote(node: TreeNode, newTab: boolean) {
    const path = node.folderNote ?? node.path
    if (openInPlugin(path, newTab)) {
      setError(undefined)
      return
    }
    try {
      // Read by what opens it: only that knows of edits still to be saved.
      await onOpenNote({ path, name: displayNameOf(path) }, newTab)
    } catch (cause) {
      setError(`The note could not be opened: ${String(cause)}`)
    }
  }

  /** The template for a new note of the type `type` in the folder at `place`, or
   * inside the note there, its edits saved first. */
  async function templateFor(place: string, type?: NewFileType) {
    const template = await client.newNoteTemplate(place, type?.id)
    if (template !== null) await onBeforeCopy?.(template)
    return template
  }

  /**
   * What `template` is filled in with for a file called `title` in `folder`,
   * made at `place`. Its script may ask the user, so the name is checked first.
   */
  async function filledWith(
    template: string,
    folder: string,
    title: string,
    place = folder,
  ) {
    await client.checkFromTemplate?.(template, place, title)
    const name = template.slice(template.lastIndexOf("/") + 1)
    const file = `${title}${name.slice(stemOf(name).length)}`
    const path = folder ? `${folder}/${file}` : file
    return valuesFor(template, { title, folder, path })
  }

  /** The folder that a note made inside `parent` goes in. */
  function inside(parent: string): string {
    const entry = vault && entryAt(vault.tree, parent)
    if (!entry || entry.kind === "folder") return entry?.path ?? parent
    return parent.slice(0, parent.length - extensionOf(parent).length)
  }

  /** Opens a file made from a template, when Rocky can show it. */
  function openMade({ path, cursor }: MadeFile, note: boolean) {
    if (cursor !== undefined) onCursor?.(path, cursor)
    const name = path.slice(path.lastIndexOf("/") + 1)
    if (!note) {
      const type = documentTypeAt(plugins, path, (id) =>
        pluginEnabled(vaultSettings?.enabledPlugins, id),
      )
      if (type) onOpenPluginFile?.({ path, name }, type.pluginId, type.id, true)
      return
    }
    if (openInPlugin(path, true)) return
    // Without its text, which has more in it than an empty note's.
    Promise.resolve(onOpenNote({ path, name: noteName(name) }, true)).catch(
      (cause: unknown) =>
        setError(`The note could not be opened: ${String(cause)}`),
    )
  }

  /** Opens a non-note file in its enabled plugin view or system application. */
  async function openFile(node: TreeNode, newTab: boolean) {
    if (onOpenInternetShortcut && isInternetShortcut(node.path)) {
      setError(undefined)
      await onOpenInternetShortcut(node.path)
      return
    }
    const documentType = documentTypeAt(plugins, node.path, (id) =>
      pluginEnabled(vaultSettings?.enabledPlugins, id),
    )
    if (documentType && onOpenPluginFile) {
      onOpenPluginFile(
        { path: node.path, name: node.name },
        documentType.pluginId,
        documentType.id,
        newTab,
      )
      setError(undefined)
      return
    }
    try {
      await client.openFile?.(node.path)
      setError(undefined)
    } catch (cause) {
      setError(`${displayName(node)} could not be opened: ${String(cause)}`)
    }
  }

  /**
   * Applies the name typed for `draft`; throws when it is refused. A blank one
   * stands for the suggested name, or the next that is free: the tree may not
   * show everything the folder has.
   */
  async function submit(asked: Draft, typed: string) {
    const type = "type" in asked ? asked.type : undefined
    try {
      if (!asked.suggested || !isBlank(typed, type))
        return await apply(asked, typed)
      return await applySuggested(asked, asked.suggested)
    } catch (cause) {
      if (!(cause instanceof ScriptCancelled)) throw cause
      closeDraft(asked)
    }
  }

  async function applySuggested(asked: Draft, suggested: string) {
    let name = suggested
    for (let tries = 1; ; tries++) {
      try {
        return await apply(asked, name)
      } catch (cause) {
        const taken =
          cause instanceof ClientError && cause.code === "AlreadyExists"
        if (!taken || tries === 100) throw cause
        name = nextFreeName(name)
      }
    }
  }

  async function apply(asked: Draft, name: string) {
    let made: { from?: string; to: string } | undefined
    switch (asked.action) {
      case "note": {
        const note = newNoteName(asked.type, name)
        const count = vaults.current
        const template = await templateFor(asked.folder, asked.type)
        const filled =
          template !== null
            ? await filledWith(template, asked.folder, note)
            : undefined
        // It was in the vault that was open then.
        if (vaults.current !== count) return
        const { path, cursor }: MadeFile = await (template === null || !filled
          ? client
              .createNote(asked.folder, note, asked.type?.id)
              .then((created) => ({ path: created }))
          : client.createFromTemplate(
              template,
              asked.folder,
              note,
              filled.now,
              filled.values,
            ))
        onNoteCreated?.(path)
        if (template !== null) openMade({ path, cursor }, true)
        else if (!openInPlugin(path, true))
          onOpenNote({ path, name: note, text: "" }, true)
        made = { to: path }
        break
      }
      case "file": {
        const { id, pluginId } = asked.type
        const file = fileNameOf(asked.type, name)
        const path = await client.createFile(
          asked.folder,
          file,
          textOf(asked.type, file),
        )
        onOpenPluginFile?.({ path, name: file }, pluginId, id, true)
        made = { to: path }
        break
      }
      case "template": {
        const { template, type } = asked
        const count = vaults.current
        await onBeforeCopy?.(template)
        const title = newNoteName(type, name)
        const { now, values } = await filledWith(template, asked.folder, title)
        // It was in the vault that was open then.
        if (vaults.current !== count) return
        const file = await client.createFromTemplate(
          template,
          asked.folder,
          title,
          now,
          values,
        )
        if (type.note) onNoteCreated?.(file.path)
        onCopied?.()
        setError(undefined)
        openMade(file, type.note)
        made = { to: file.path }
        break
      }
      case "folder":
        made = { to: await client.createFolder(asked.folder, name) }
        setSelected(made.to)
        break
      case "child": {
        const count = vaults.current
        const template = await templateFor(asked.parent)
        // Its script can take a while, so it goes before the edits are saved.
        const filled =
          template !== null
            ? await filledWith(
                template,
                inside(asked.parent),
                name,
                asked.parent,
              )
            : undefined
        if (vaults.current !== count) return
        // The parent may move (`X.typ` to `X/X.typ`): save its edits first.
        // The links to it follow, in notes only known once it has moved.
        await onBeforeRename?.(asked.parent)
        await onBeforeRewrite?.()
        // It was in the vault that was open then.
        if (vaults.current !== count) return
        const { path, cursor } = await putInside(asked.parent, () =>
          template === null || !filled
            ? client.createChildNote(asked.parent, name)
            : client.createChildNote(
                asked.parent,
                name,
                template,
                filled.now,
                filled.values,
              ),
        )
        // The parent's row may now be its folder's, which starts closed.
        toggleRow(parentFolder(path), true)
        onNoteCreated?.(path)
        if (template !== null) openMade({ path, cursor }, true)
        else if (!openInPlugin(path, true))
          onOpenNote({ path, name, text: "" }, true)
        made = { to: path }
        break
      }
      case "rename": {
        const from = asked.node.path
        await onBeforeRename?.(from)
        // Issue #67: preview the link rewrites the rename would make. When
        // there are some, the dialog waits for the user's choice; closing it
        // aborts the rename.
        const run = async () => {
          const to = await client.rename(from, name)
          if (to === from) return to
          moved(from, to)
          // A folder note takes its folder's name, unless it was chosen.
          const { folderNote, folderNoteChosen } = asked.node
          if (folderNote && !folderNoteChosen) {
            const note = folderNote.slice(folderNote.lastIndexOf("/") + 1)
            const extension = note.slice(note.lastIndexOf("."))
            moved(
              `${to}/${note}`,
              `${to}/${to.slice(to.lastIndexOf("/") + 1)}${extension}`,
            )
          }
          return to
        }
        const rewrites = await client.renameRewrites(from, name)
        if (rewrites.length > 0) {
          setPending({
            rewrites,
            plan: () => client.renameRewrites(from, name),
            from,
            run,
          })
          break
        }
        const to = await whileMoving(from, run)
        setError(undefined)
        if (to !== from) await tellUnread()
        made = { from, to }
        break
      }
    }
    // The field stays until the tree has the new name, so the old one never
    // shows again in between.
    try {
      if (made) await refreshTree()
    } finally {
      closeDraft(asked)
    }
    if (made) entryMoved(made.from ?? made.to, made.to)
  }

  return {
    vault,
    settings: vaultSettings,
    error,
    setError,
    draft,
    setDraft,
    newIn,
    setSelected,
    showTrash,
    setShowTrash,
    showSettings,
    setShowSettings,
    offerProfile,
    chooseProfile,
    treeState,
    retryTree,
    opened,
    toggleRow,
    toggleRows,
    target,
    pending,
    setPending,
    dialogFocus,
    exportVault,
    refreshTree,
    finishPending,
    trash,
    makeCopy,
    moveNode,
    moving,
    setMoving,
    cloning,
    setCloning,
    renaming,
    setRenaming,
    showAlsoIn,
    folderAsked,
    setFolderAsked,
    changeFolder,
    changeFolderIcon,
    chooseFolderNote,
    templating,
    setTemplating,
    draftFrom,
    openVault,
    settingsSaved,
    openNote,
    openFile,
    submit,
  }
}

/** An entry by its path: a note by its note name, anything else by its
 * file or folder name. */
export function displayNameOf(path: string): string {
  return noteName(path.slice(path.lastIndexOf("/") + 1))
}

/** A note by its note name, anything else by its file or folder name. */
export function displayName(node: TreeNode): string {
  return node.kind === "note" ? noteName(node.name) : node.name
}

/** What the field for a new name of `node` starts with: no file's extension. */
export function nameToEdit(node: TreeNode): string {
  return node.kind === "file" ? stemOf(node.name) : displayName(node)
}

/** What the tree shows for `node`: the name chosen for it in the folder it is in,
 * or the title of a folder that has one. */
export function titleOf(node: TreeNode): string {
  return node.title ?? node.showAs ?? displayName(node)
}
