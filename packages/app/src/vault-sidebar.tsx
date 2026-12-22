import {
  type Client,
  type TreeNode,
  type VaultRef,
  type WorkspaceSettings,
  vaultName,
} from "@rocky/client"
import { ROCKY_DRAG_PATH_TYPE } from "@rocky/editor"
import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"
import {
  DownloadIcon,
  FileIcon,
  FilePlusIcon,
  FileTypeIcon,
  FileTextIcon,
  FolderIcon,
  FolderPlusIcon,
  PencilIcon,
  SettingsIcon,
  Trash2Icon,
  TrashIcon,
  TriangleAlertIcon,
  UnlinkIcon,
} from "lucide-react"
import { type ReactNode, useState, type RefObject } from "react"

import { isInternetShortcut } from "./internet-shortcut.ts"
import type { OpenedPluginFile } from "./layout.ts"
import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  type PluginManifest,
  type PluginPlatform,
  pluginEnabled,
} from "./plugins.ts"
import { ProfilePicker } from "./profile-picker.tsx"
import type { InstalledPlugin } from "./third-party-plugins.ts"
import { TrashView } from "./trash-view.tsx"
import {
  creatableNoteTypes,
  displayName,
  displayNameOf,
  type Draft,
  type NoteType,
  noteName,
  useVaultSidebar,
} from "./use-vault-sidebar.ts"
import { VaultPicker } from "./vault-picker.tsx"
import { WorkspaceSettingsPanel } from "./workspace-settings.tsx"

/** A note opened from the vault, with its text as it was read. */
export type OpenedNote = { path: string; name: string; text: string }

/** What the sidebar can be asked to do from outside, such as by the
 * empty main zone's shortcuts. */
export type SidebarActions = {
  /** Opens the new note's name field in the tree: for the note type with id
   * `documentType`, or the vault's default (issue #98). */
  newNote: (documentType?: string) => void
  /** Opens the new folder's name field in the tree. */
  newFolder: () => void
  /** Reads the tree again, after a file was made outside it. */
  refreshTree: () => Promise<void>
  /** Opens the workspace settings dialog. */
  showSettings: () => void
  /** Opens the Trash dialog. */
  showTrash: () => void
  /** Exports a browser vault, where that transport supports it. */
  exportVault?: () => void
  /** Closes the open vault, back to the vault picker. */
  switchVault: () => void
}

export type VaultSidebarProps = {
  client: Client
  /** The already-open vault this tree joins, rather than showing a picker. */
  initialVault?: VaultRef
  /**
   * This is the tool's permanent instance, which can switch the vault even
   * when it joined an open one (a restored layout mounts it anew).
   */
  permanent?: boolean
  /** Reports a vault opened through this tree's picker. */
  onVaultOpen?: (
    ref: VaultRef,
    settings: WorkspaceSettings | undefined,
  ) => Promise<void> | void
  onVaultOpening?: (opening: boolean) => void
  /** This instance's vault-relative root folder ("" is the whole vault). */
  root?: string
  onRootChange?: (root: string) => void
  /** Asks the user for a vault to open (see `VaultPicker`). */
  pickVault?: () => Promise<VaultRef | undefined>
  /** What the button that calls `pickVault` says. */
  pickVaultLabel?: string
  /** Offers the browser vault next to `pickVault` (see `VaultPicker`). */
  offerBrowserVault?: boolean
  /** Opens a note, or closes the open one (undefined). */
  onOpenNote: (note: OpenedNote | undefined) => void | Promise<void>
  onOpenInternetShortcut?: (path: string) => Promise<void>
  /** Opens a file through its enabled plugin's document-type contribution. */
  onOpenPluginFile?: (
    file: OpenedPluginFile,
    pluginId: string,
    documentType: string,
  ) => void
  /**
   * Runs before a note or folder is renamed, so the open note's unsaved
   * edits reach its old path first.
   */
  onBeforeRename?: () => Promise<void>
  /** A note or folder was renamed from `from` to `to`. */
  onRenamed?: (from: string, to: string) => void
  /**
   * Runs before a note, file or folder is moved into another folder, so
   * the open note's unsaved edits reach its old path first.
   */
  onBeforeMove?: () => Promise<void>
  /** A note, file or folder was moved from `from` to `to`. */
  onMoved?: (from: string, to: string) => void
  /**
   * Runs before a note, file or folder is deleted, so the open note's
   * unsaved edits reach it before it goes to the trash.
   */
  onBeforeTrash?: () => Promise<void>
  /** The note, file or folder at `path` went to the trash. */
  onTrashed?: (path: string) => void
  /** Receives the sidebar's actions while a vault is open (see
   * `SidebarActions`), so shortcuts outside can invoke them. */
  actionsRef?: RefObject<SidebarActions | undefined>
  /** The open vault's settings were read or changed (the `[[` picker habit
   * and link targets reach the editor through them). */
  onSettingsChanged?: (settings: WorkspaceSettings) => void
  /** The plugins that can run here; the built-in ones by default. */
  plugins?: readonly PluginManifest[]
  /**
   * The plugins the workspace settings list, including those that cannot run
   * here; `plugins` by default.
   */
  settingsPlugins?: readonly PluginManifest[]
  /** The folders of the vault's `.rocky/plugins/`, for the plugins tab. */
  installedPlugins?: readonly InstalledPlugin[]
  /** Where Rocky runs, for the plugins tab. */
  platform?: PluginPlatform
}

function folderAt(tree: TreeNode, path: string): TreeNode | undefined {
  if (!path) return tree
  if (tree.path === path && tree.kind === "folder") return tree
  for (const child of tree.children) {
    const found = folderAt(child, path)
    if (found) return found
  }
  return undefined
}

/** The open vault's folder tree, or a way to open a vault. */
export function VaultSidebar(props: VaultSidebarProps) {
  const {
    client,
    pickVault,
    pickVaultLabel,
    offerBrowserVault,
    root = "",
    onRootChange,
    plugins = BUILT_IN_PLUGINS,
  } = props
  const {
    vault,
    settings,
    error,
    setError,
    draft,
    setDraft,
    showTrash,
    setShowTrash,
    showSettings,
    setShowSettings,
    offerProfile,
    chooseProfile,
    dragging,
    setDragging,
    dropTarget,
    setDropTarget,
    pending,
    setPending,
    closeVault,
    exportVault,
    refreshTree,
    finishPending,
    trash,
    moveNode,
    openVault,
    settingsSaved,
    openNote,
    openFile,
    submit,
  } = useVaultSidebar(props)

  const field = (target: Draft) => (
    <NameField
      key={
        target.action === "rename"
          ? target.node.path
          : target.action === "child"
            ? `child:${target.parent}`
            : target.action === "note"
              ? `note:${target.documentType?.id ?? ""}`
              : target.action
      }
      label={fieldLabel(target)}
      initial={
        target.action === "rename"
          ? target.node.kind === "file"
            ? target.node.name.slice(0, -4)
            : displayName(target.node)
          : ""
      }
      onSubmit={(name) => submit(target, name)}
      onCancel={() => setDraft(undefined)}
    />
  )

  const noteTypes = creatableNoteTypes(plugins, settings?.enabledPlugins)
  const contributedType = (node: TreeNode) => {
    return documentTypeAt(plugins, node.path, (id) =>
      pluginEnabled(settings?.enabledPlugins, id),
    )
  }
  const showFile = (node: TreeNode) =>
    client.openFile !== undefined ||
    contributedType(node) !== undefined ||
    (!!props.onOpenInternetShortcut && isInternetShortcut(node.path))
  const rootFolder = vault ? folderAt(vault.tree, root) : undefined
  const treeNodes = root && !rootFolder ? [] : (rootFolder?.children ?? [])

  return (
    <nav
      aria-label="Vault"
      className="w-64 shrink-0 overflow-y-auto border-r p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {vault ? (
        <>
          <div className="flex items-center justify-between gap-2 px-2 pb-1">
            <h2 className="truncate font-medium">{vaultName(vault.ref)}</h2>
            {(!props.initialVault || props.permanent) && (
              <Button variant="ghost" size="sm" onClick={closeVault}>
                Switch vault
              </Button>
            )}
          </div>
          {vault.ref.kind === "browser" && (
            <div className="border-border bg-muted/50 mx-2 mb-1 flex flex-col gap-1.5 rounded-md border p-2 text-xs">
              <p className="flex items-start gap-1.5">
                <TriangleAlertIcon
                  className="mt-0.5 size-4 shrink-0"
                  aria-hidden
                />
                <span>
                  This vault's files live inside this browser, on this device
                  only. They are lost when the browser's storage is cleared;
                  export a copy to keep them.
                </span>
              </p>
              {client.exportVault && (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  onClick={() => void exportVault(vault.ref)}
                >
                  <DownloadIcon aria-hidden />
                  Export vault
                </Button>
              )}
            </div>
          )}
          <div className="flex justify-end gap-0.5 pb-1">
            <ActionButton
              label="Workspace settings"
              onClick={() => setShowSettings(true)}
            >
              <SettingsIcon />
            </ActionButton>
            <ActionButton
              label="New note"
              onClick={() => setDraft({ action: "note", folder: "" })}
            >
              <FilePlusIcon />
            </ActionButton>
            {noteTypes.map((type) => (
              <ActionButton
                key={type.id}
                label={`New ${type.name}`}
                onClick={() =>
                  setDraft({ action: "note", folder: "", documentType: type })
                }
              >
                <FileTypeIcon />
              </ActionButton>
            ))}
            <ActionButton
              label="New folder"
              onClick={() => setDraft({ action: "folder", folder: "" })}
            >
              <FolderPlusIcon />
            </ActionButton>
            <ActionButton label="Trash" onClick={() => setShowTrash(true)}>
              <TrashIcon />
            </ActionButton>
          </div>
          <AppDialog
            open={showSettings}
            onOpenChange={setShowSettings}
            title="Workspace settings"
            className="h-144 max-w-xl"
          >
            <WorkspaceSettingsPanel
              client={client}
              plugins={props.settingsPlugins ?? plugins}
              installedPlugins={props.installedPlugins}
              platform={props.platform}
              onSaved={settingsSaved}
            />
          </AppDialog>
          <ProfilePicker open={offerProfile} onChoose={chooseProfile} />
          <AppDialog open={showTrash} onOpenChange={setShowTrash} title="Trash">
            <TrashView client={client} onRestored={() => void refreshTree()} />
          </AppDialog>
          <AppDialog
            open={pending !== undefined}
            onOpenChange={(open) => {
              // Closing the dialog aborts the operation: nothing is renamed
              // or moved (issue #67).
              if (!open) setPending(undefined)
            }}
            title="Update links?"
          >
            {pending && (
              <>
                <p>
                  These links point at {displayNameOf(pending.from)}, which is
                  being renamed or moved:
                </p>
                <ul className="max-h-40 list-disc overflow-y-auto pl-5">
                  {pending.rewrites.map((rewrite, index) => (
                    <li key={index}>
                      {`${noteName(rewrite.note)}: ${rewrite.oldTarget} → ${rewrite.newTarget}`}
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => void finishPending(false)}
                  >
                    {"Don't update"}
                  </Button>
                  <Button onClick={() => void finishPending(true)}>
                    Update links
                  </Button>
                </div>
              </>
            )}
          </AppDialog>
          {(draft?.action === "note" || draft?.action === "folder") &&
            draft.folder === "" && <div className="pb-0.5">{field(draft)}</div>}
          {root && (
            <div className="flex items-center justify-between gap-1 px-2 pb-1 text-xs">
              <span className="min-w-0 truncate" title={root}>
                File tree root: {root}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  onRootChange?.(
                    root.includes("/")
                      ? root.slice(0, root.lastIndexOf("/"))
                      : "",
                  )
                }
              >
                Up one folder
              </Button>
            </div>
          )}
          <TreeList
            nodes={treeNodes}
            noteTypes={noteTypes}
            draft={draft}
            onRootChange={onRootChange}
            field={field}
            onDraft={setDraft}
            onOpenNote={openNote}
            onOpenFile={(node) => void openFile(node)}
            showFile={showFile}
            onTrash={(node) => void trash(node)}
            onMove={(path, folder) => void moveNode(path, folder)}
            dragging={dragging}
            dropTarget={dropTarget}
            onDragStartNode={setDragging}
            onDragEndNode={() => {
              setDragging(undefined)
              setDropTarget(undefined)
            }}
            onDragOverFolder={setDropTarget}
          />
        </>
      ) : (
        <VaultPicker
          client={client}
          pickVault={pickVault}
          pickVaultLabel={pickVaultLabel}
          offerBrowserVault={offerBrowserVault}
          onOpen={(ref) => void openVault(ref)}
          onError={setError}
        />
      )}
    </nav>
  )
}

function fieldLabel(draft: Draft): string {
  switch (draft.action) {
    case "note":
      return draft.documentType
        ? `${draft.documentType.name} name`
        : "Note name"
    case "child":
      return "Note name"
    case "folder":
      return "Folder name"
    case "rename":
      return `New name for ${displayName(draft.node)}`
  }
}

type TreeListProps = {
  nodes: TreeNode[]
  /** The note types to create besides the default; none with Typst alone. */
  noteTypes: NoteType[]
  draft: Draft | undefined
  /** Roots this file-tree instance at a folder ("" is the vault root). */
  onRootChange?: (root: string) => void
  field: (draft: Draft) => ReactNode
  onDraft: (draft: Draft) => void
  onOpenNote: (node: TreeNode) => void
  /** Opens a non-note file in its plugin view or system application. */
  onOpenFile: (node: TreeNode) => void
  /** Whether this file belongs in the tree on this transport and settings. */
  showFile: (node: TreeNode) => boolean
  onTrash: (node: TreeNode) => void
  /** Moves the entry at `path` into the folder `folder`. */
  onMove: (path: string, folder: string) => void
  /** The path picked up by a drag, undefined when nothing is dragged. */
  dragging: string | undefined
  /** The folder a drag hovers, marked as the drop target. */
  dropTarget: string | undefined
  /** A row was picked up by a drag. */
  onDragStartNode: (path: string) => void
  /** The drag ended, wherever it was dropped. */
  onDragEndNode: () => void
  /** The pointer moved over (`undefined` when off) the folder `path`. */
  onDragOverFolder: (path: string | undefined) => void
}

function TreeList({
  nodes,
  noteTypes,
  draft,
  onRootChange,
  field,
  onDraft,
  onOpenNote,
  onOpenFile,
  showFile,
  onTrash,
  onMove,
  dragging,
  dropTarget,
  onDragStartNode,
  onDragEndNode,
  onDragOverFolder,
}: TreeListProps) {
  // Desktop shows every file for its system app. Elsewhere, enabled plugins
  // make the types they can show visible; other files stay indexed for links.
  // Folders are never filtered, including those containing only hidden files.
  const visibleNodes = nodes.filter(
    (node) => node.kind !== "file" || showFile(node),
  )
  return (
    <ul className="flex flex-col gap-0.5">
      {visibleNodes.map((node) => {
        const name = displayName(node)
        const renaming =
          draft?.action === "rename" && draft.node.path === node.path
        const creatingHere =
          ((draft?.action === "note" || draft?.action === "folder") &&
            node.kind === "folder" &&
            draft.folder === node.path) ||
          (draft?.action === "child" && draft.parent === node.path)
        const rename =
          node.kind === "file" && !isInternetShortcut(node.path) ? null : (
            <ActionButton
              label={`Rename ${name}`}
              onClick={() => onDraft({ action: "rename", node })}
            >
              <PencilIcon />
            </ActionButton>
          )
        return (
          <li key={`${node.cloneParent ?? ""}:${node.path}`}>
            {renaming ? (
              field(draft)
            ) : (
              <div
                data-path={node.path}
                data-clone-parent={node.cloneParent}
                draggable={!node.clone}
                onDragStart={(event) => {
                  if (node.clone) return
                  event.dataTransfer.setData(ROCKY_DRAG_PATH_TYPE, node.path)
                  // The drag serves two drops: moving the item onto a folder
                  // and linking to it in the editor, which answers with its
                  // own drop effect (issue #64). The browser only honours
                  // effects the source allows, so both are allowed here.
                  event.dataTransfer.effectAllowed = "linkMove"
                  onDragStartNode(node.path)
                }}
                onDragEnd={onDragEndNode}
                onDragOver={(event) => {
                  if (node.kind !== "folder") return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = "move"
                  onDragOverFolder(node.path)
                }}
                onDragLeave={(event) => {
                  if (
                    !(event.relatedTarget instanceof Node) ||
                    !event.currentTarget.contains(event.relatedTarget)
                  ) {
                    onDragOverFolder(undefined)
                  }
                }}
                onDrop={(event) => {
                  if (node.kind !== "folder") return
                  event.preventDefault()
                  const path = event.dataTransfer.getData(ROCKY_DRAG_PATH_TYPE)
                  if (path) onMove(path, node.path)
                }}
                className={`group hover:bg-muted/50 flex items-center gap-1 rounded-md pr-1 ${
                  dragging === node.path ? "opacity-60" : ""
                } ${
                  dropTarget === node.path &&
                  node.kind === "folder" &&
                  dragging !== node.path
                    ? "bg-accent ring-1 ring-primary/40 ring-inset"
                    : ""
                }`}
              >
                {node.kind === "note" ||
                node.folderNote ||
                (node.kind === "file" && showFile(node)) ? (
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left"
                    onClick={() =>
                      node.kind === "file" ? onOpenFile(node) : onOpenNote(node)
                    }
                  >
                    {node.kind === "folder" ? (
                      <FolderIcon className="size-4 shrink-0" aria-hidden />
                    ) : node.kind === "file" ? (
                      <FileIcon className="size-4 shrink-0" aria-hidden />
                    ) : (
                      <FileTextIcon className="size-4 shrink-0" aria-hidden />
                    )}
                    <span className="truncate">{name}</span>
                  </button>
                ) : (
                  <span className="text-muted-foreground flex min-w-0 flex-1 items-center gap-2 px-2 py-1">
                    {node.kind === "folder" ? (
                      <FolderIcon className="size-4 shrink-0" aria-hidden />
                    ) : (
                      <FileIcon className="size-4 shrink-0" aria-hidden />
                    )}
                    <span className="truncate">{name}</span>
                  </span>
                )}
                {node.clone && (
                  <span
                    className="border-border text-muted-foreground shrink-0 rounded border px-1 text-xs"
                    title="Extra tree position from the note's parents property; the note still has one home file"
                  >
                    Clone
                  </span>
                )}
                {node.nameProblem && (
                  <span
                    title={`This name breaks the note-name rules: ${node.nameProblem}. Rename it.`}
                    className="text-destructive shrink-0"
                  >
                    <TriangleAlertIcon
                      className="size-4"
                      aria-hidden={false}
                      aria-label={`This name breaks the note-name rules: ${node.nameProblem}`}
                    />
                  </span>
                )}
                {node.sameName && node.sameName.length > 0 && (
                  <SameNameWarning name={name} others={node.sameName} />
                )}
                <div className="flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                  {node.kind === "folder" && (
                    <>
                      {onRootChange && (
                        <ActionButton
                          label={`Root file tree at ${name}`}
                          onClick={() => onRootChange(node.path)}
                        >
                          <FolderIcon />
                        </ActionButton>
                      )}
                      <ActionButton
                        label={`New note in ${name}`}
                        onClick={() =>
                          onDraft({ action: "note", folder: node.path })
                        }
                      >
                        <FilePlusIcon />
                      </ActionButton>
                      {noteTypes.map((type) => (
                        <ActionButton
                          key={type.id}
                          label={`New ${type.name} in ${name}`}
                          onClick={() =>
                            onDraft({
                              action: "note",
                              folder: node.path,
                              documentType: type,
                            })
                          }
                        >
                          <FileTypeIcon />
                        </ActionButton>
                      ))}
                      <ActionButton
                        label={`New folder in ${name}`}
                        onClick={() =>
                          onDraft({ action: "folder", folder: node.path })
                        }
                      >
                        <FolderPlusIcon />
                      </ActionButton>
                    </>
                  )}
                  {node.kind === "note" && (
                    <ActionButton
                      label={`New note in ${name}`}
                      onClick={() =>
                        onDraft({ action: "child", parent: node.path })
                      }
                    >
                      <FilePlusIcon />
                    </ActionButton>
                  )}
                  {rename}
                  {node.clone ? (
                    <ActionButton
                      label={`Remove clone ${name}`}
                      onClick={() => onTrash(node)}
                    >
                      <UnlinkIcon />
                    </ActionButton>
                  ) : (
                    <ActionButton
                      label={`Delete ${name}`}
                      onClick={() => onTrash(node)}
                    >
                      <Trash2Icon />
                    </ActionButton>
                  )}
                </div>
              </div>
            )}
            {(creatingHere || node.children.length > 0) && (
              <div className="pl-4">
                {creatingHere && <div className="pb-0.5">{field(draft)}</div>}
                {node.children.length > 0 && (
                  <TreeList
                    nodes={node.children}
                    noteTypes={noteTypes}
                    draft={draft}
                    onRootChange={onRootChange}
                    field={field}
                    onDraft={onDraft}
                    onOpenNote={onOpenNote}
                    onOpenFile={onOpenFile}
                    showFile={showFile}
                    onTrash={onTrash}
                    onMove={onMove}
                    dragging={dragging}
                    dropTarget={dropTarget}
                    onDragStartNode={onDragStartNode}
                    onDragEndNode={onDragEndNode}
                    onDragOverFolder={onDragOverFolder}
                  />
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** Flags a note whose name other notes share: links to it are ambiguous. */
function SameNameWarning({ name, others }: { name: string; others: string[] }) {
  const warning = `Other notes are also named "${name}" (${others.join(", ")}), so links to "${name}" are ambiguous`
  return (
    <span title={warning} className="text-muted-foreground shrink-0">
      <TriangleAlertIcon
        className="size-4"
        aria-hidden={false}
        aria-label={warning}
      />
    </span>
  )
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

type NameFieldProps = {
  label: string
  initial: string
  /** Applies the name; a rejection is shown and the field stays open. */
  onSubmit: (name: string) => Promise<void>
  onCancel: () => void
}

/**
 * A name typed in place in the tree. Enter applies it, Escape (or leaving
 * the field) cancels, keeping the old name.
 */
function NameField({ label, initial, onSubmit, onCancel }: NameFieldProps) {
  const [name, setName] = useState(initial)
  const [problem, setProblem] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function apply() {
    setBusy(true)
    try {
      await onSubmit(name)
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-1 px-1 py-0.5"
      onSubmit={(event) => {
        event.preventDefault()
        void apply()
      }}
    >
      <input
        aria-label={label}
        aria-invalid={problem !== undefined}
        // Opened by a click on purpose, so the name can be typed right away.
        // oxlint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        value={name}
        readOnly={busy}
        onChange={(event) => {
          setName(event.target.value)
          setProblem(undefined)
        }}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return
          // Only the field: the drawer around it stays open.
          event.preventDefault()
          onCancel()
        }}
        onBlur={() => {
          if (!busy) onCancel()
        }}
        className="border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive w-full rounded-md border bg-transparent px-2 py-1 outline-none focus-visible:ring-3"
      />
      {problem && (
        <p role="alert" className="text-destructive px-1 text-xs">
          {problem}
        </p>
      )}
    </form>
  )
}
