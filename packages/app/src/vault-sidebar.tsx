import {
  type Client,
  type TreeNode,
  type VaultRef,
  type WorkspaceSettings,
  vaultName,
} from "@rocky/client"
import { Button } from "@rocky/ui/components/button"
import { AppDialog } from "@rocky/ui/components/dialog"
import {
  DownloadIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  EyeIcon,
  EyeOffIcon,
  FolderPlusIcon,
  TriangleAlertIcon,
} from "lucide-react"
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useMemo,
  useState,
} from "react"

import { placesFor } from "./clones.ts"
import { FolderDialog } from "./folder-dialog.tsx"
import { FolderSettingsDialog } from "./folder-settings-dialog.tsx"
import { isHidden } from "./hidden-files.ts"
import { IconDialog } from "./icon-dialog.tsx"
import { isInternetShortcut } from "./internet-shortcut.ts"
import type { OpenedPluginFile } from "./layout.ts"
import {
  BUILT_IN_PLUGINS,
  documentTypeAt,
  type PluginManifest,
  type PluginPlatform,
  pluginEnabled,
} from "./plugins.ts"
import { NewFileButton, placeOf } from "./new-file-menu.tsx"
import { newFileTypes } from "./new-files.ts"
import { noteName } from "./paths.ts"
import { ProfilePicker } from "./profile-picker.tsx"
import type { InstalledPlugin } from "./third-party-plugins.ts"
import { TemplateDialog } from "./template-dialog.tsx"
import {
  offersTemplates,
  templatesFolder,
  typeOfTemplate,
} from "./templates.ts"
import type { ChangeOf } from "./text-merge.ts"
import {
  dropFolder,
  dropVerdict,
  rowsOf,
  rowsWithin,
  type TreeRow,
  treeLines,
} from "./tree-rows.ts"
import { RenameDialog } from "./rename-dialog.tsx"
import { TreeView } from "./tree-view.tsx"
import { TrashView } from "./trash-view.tsx"
import { useHeldWhilePressed } from "./use-pressed.ts"
import {
  displayName,
  displayNameOf,
  entryAt,
  folderAt,
  nameToEdit,
  newDraft,
  useVaultSidebar,
} from "./use-vault-sidebar.ts"
import { LinkList } from "./link-list.tsx"
import { VaultPicker } from "./vault-picker.tsx"
import type { AppWindow } from "./window-frame.tsx"
import { WorkspaceSettingsPanel } from "./workspace-settings.tsx"

/** A note opened from the vault, with its text as it was read. */
export type OpenedNote = { path: string; name: string; text: string }

/** A note to open; without a text, it is read as it opens. */
export type NoteToOpen = Omit<OpenedNote, "text"> & { text?: string }

/** What the sidebar can be asked to do from outside, such as by a
 * New tab. */
export type SidebarActions = {
  /** Opens the name field in the tree of a new note of the vault's default
   * type (issue #98), in `folder` or the one gone to in the tree. */
  newNote: (folder?: string) => void
  /** The same, of the file type with this key (see `NewFileType`). */
  newFile: (key: string, folder?: string) => void
  /** Opens the new folder's name field in the tree. */
  newFolder: (folder?: string) => void
  /** Asks for a template, and makes a file from it in `folder`, or
   * the open file's. */
  newFromTemplate: (folder?: string) => void
  /** Goes to the file or folder at `path` in the tree, which takes the focus. */
  showEntry: (path: string) => void
  /** Copies the file at `path` next to it, and opens the copy's name field. */
  makeCopy: (path: string) => void
  /** Asks for the folder to move the file at `path` to; for a folder note with
   * its folder's name, its folder moves. */
  moveEntry: (path: string, opener?: HTMLElement) => void
  /** Has the name of the file at `path` typed anew: in the tree when that shows,
   * else in a dialog, after which `opener` has the focus. For a folder note with
   * its folder's name, that of its folder. */
  renameEntry: (path: string, opener?: HTMLElement) => void
  /** Sends the file at `path` to the trash; false when that failed, which the
   * user is told. */
  trashEntry: (path: string) => Promise<boolean>
  /** The same for a folder or note to show it in too. */
  showAlsoIn: (path: string) => void
  /** Asks for the settings of `folder`, or the open file's. */
  showFolderSettings: (folder?: string) => void
  /** Asks for the order of what is in `folder`, or the open file's. */
  reorderItems: (folder?: string) => void
  /** Has the note at `path` be the folder note of its folder. */
  makeFolderNote: (path: string) => void
  /** Reads the tree again, after a file was made outside it. */
  refreshTree: () => Promise<void>
  /** Reads the tree again after a file became another with the links to it, and
   * tells of the files whose links could not be updated. */
  showMoved: () => Promise<void>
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
  /** Reports a vault opened through this tree's picker. */
  onVaultOpen?: (
    ref: VaultRef,
    settings: WorkspaceSettings | undefined,
  ) => Promise<void> | void
  /** `vault` is the one that is opening. */
  onVaultOpening?: (opening: boolean, vault?: VaultRef) => void
  /** `message` is why a vault could not be opened; else this tree says it. */
  onVaultFailed?: (message: string) => void
  /** `vault` opened; `unsaved` is why the device could not save that. */
  onVaultRemembered?: (vault: VaultRef, unsaved: string | undefined) => void
  /** The user took `vault` off the recent vaults. */
  onVaultRemoved?: (vault: VaultRef) => void
  /**
   * Rocky has just started: this tree opens the vault opened last, then calls
   * `onStarted`. Until then it shows nothing.
   */
  starting?: boolean
  /** Whether the user gave up on that vault, which was slow to open. */
  startLeft?: () => boolean
  /** `failed`: there was such a vault, or may have been, and it isn't open. */
  onStarted?: (result: { failed: boolean }) => void
  /**
   * Whether the vault is being offered a profile (issue #106). Whoever can
   * mount this tree anew (a restored layout does) keeps it; else the tree does.
   */
  offerProfile?: boolean
  onOfferProfile?: (offer: boolean) => void
  /** This instance's vault-relative root folder ("" is the whole vault). */
  root?: string
  onRootChange?: (root: string) => void
  /** The path open in the focused tab, marked in the tree. */
  activePath?: string
  /** Asks the user for a vault to open (see `VaultPicker`). */
  pickVault?: () => Promise<VaultRef | undefined>
  /** What the button that calls `pickVault` says. */
  pickVaultLabel?: string
  /** Offers the browser vault next to `pickVault` (see `VaultPicker`). */
  offerBrowserVault?: boolean
  /**
   * Opens a note, or closes the open ones (undefined). False when an edit that
   * cannot be saved keeps them open. Rejects when the note cannot be read.
   * `newTab` asks for a tab that stays.
   */
  onOpenNote: (
    note: NoteToOpen | undefined,
    newTab?: boolean,
  ) => boolean | void | Promise<boolean | void>
  /** Opens the web page `url`; `system` asks for the system's browser. */
  onOpenWebLink?: (url: string, system: boolean) => void
  /** A note was made at `path` and is about to open, to be written in. */
  onNoteCreated?: (path: string) => void
  /** Where the cursor goes in the note at `path`, in its text, once it opens. */
  onCursor?: (path: string, offset: number) => void
  onOpenInternetShortcut?: (path: string) => Promise<void>
  /** Opens a file through its enabled plugin's document-type contribution. */
  onOpenPluginFile?: (
    file: OpenedPluginFile,
    pluginId: string,
    documentType: string,
    newTab?: boolean,
  ) => void
  /**
   * Runs before the note, file or folder at `path` is renamed, so what is open
   * from there saves its edits to the old path first. Fails when it cannot.
   */
  onBeforeRename?: (path: string) => Promise<void>
  /**
   * Runs before what is at `path` is moved into another folder, for the same
   * reason.
   */
  onBeforeMove?: (path: string) => Promise<void>
  /**
   * Runs before the links in the notes at `paths`, or in any, are updated, so
   * what cannot take them with its edits saves those first. Fails when it
   * cannot.
   */
  onBeforeRewrite?: (paths?: readonly string[]) => Promise<void>
  /**
   * Runs what renames, moves or changes `path` or updates the links to it, which
   * `onMoved` and `onRewritten` tell of meanwhile, and has the open tabs follow.
   */
  whileMoving?: <T>(path: string, run: () => Promise<T>) => Promise<T>
  /** A note, file or folder was renamed or moved from `from` to `to`. */
  onMoved?: (from: string, to: string) => void
  /**
   * Rocky changed the files at `paths`: the links in notes, as a rule, or the
   * settings of a folder, for a clone removed.
   */
  onRewritten?: (paths: readonly string[], of?: ChangeOf) => void
  /** Saves the edits of the file at `path` before it is copied; fails when it
   * cannot, and nothing is copied then. */
  onBeforeCopy?: (path: string) => Promise<void>
  /** A copy of a file was made. */
  onCopied?: () => void
  /** The settings of a folder changed. */
  onFolderChanged?: () => void
  /**
   * Runs before what is at `path` is deleted, so what is open from there saves
   * its edits before they go to the trash with it.
   */
  onBeforeTrash?: (path: string) => Promise<void>
  /** The note, file or folder at `path` went to the trash. */
  onTrashed?: (path: string) => void
  /** Something came back from the trash. */
  onRestored?: () => void
  /** Whether the tree can be seen; what goes wrong while it cannot is told
   * through `onProblem` too. */
  treeShown?: () => boolean
  onProblem?: (message: string) => void
  /** Receives the sidebar's actions while a vault is open (see
   * `SidebarActions`), so shortcuts outside can invoke them. */
  actionsRef?: RefObject<SidebarActions | undefined>
  /** The open vault's settings were read or changed (the `[[` picker habit
   * and link targets reach the editor through them). */
  onSettingsChanged?: (settings: WorkspaceSettings) => void
  /** What reads each file tree of the vault again, for the others to call. */
  trees?: Set<() => void>
  /** The open vault's settings, when someone else keeps them up to date. */
  settings?: WorkspaceSettings
  /** Whether the tree lists hidden files. */
  showHidden?: boolean
  /** Has every tree of the vault show or hide them. */
  onToggleHidden?: () => void
  /** The plugins that can run here; the built-in ones by default. */
  plugins?: readonly PluginManifest[]
  /**
   * The plugins the workspace settings list, including those that cannot run
   * here; `plugins` by default.
   */
  settingsPlugins?: readonly PluginManifest[]
  /** Whether this app has what a command runs. */
  offersCommand?: (runs: string) => boolean
  /** The folders of the vault's `.rocky/plugins/`, for the plugins tab. */
  installedPlugins?: readonly InstalledPlugin[]
  /** Where Rocky runs, for the plugins tab. */
  platform?: PluginPlatform
  /** The app's window, for its settings; only on the desktop. */
  appWindow?: AppWindow
}

const NOTHING = { children: [] }

const expandableIds = (rows: readonly TreeRow[]) =>
  rows.filter((row) => row.expandable).map(({ id }) => id)

/** The open vault's folder tree, or a way to open a vault. */
export function VaultSidebar(props: VaultSidebarProps) {
  const {
    client,
    pickVault,
    pickVaultLabel,
    offerBrowserVault,
    root = "",
    onRootChange,
    onToggleHidden,
  } = props
  const {
    setError,
    setDraft,
    newIn,
    setSelected,
    showTrash,
    setShowTrash,
    showSettings,
    setShowSettings,
    dialogFocus,
    offerProfile,
    chooseProfile,
    retryTree,
    toggleRow,
    toggleRows,
    pending,
    setPending,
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
    ...current
  } = useVaultSidebar(props)
  // What the rows and the place of the tree come from. All at once: the entry
  // to go to is in the tree that came with it.
  const {
    vault,
    settings,
    error,
    draft,
    treeState,
    opened,
    target,
    plugins,
    showHidden,
  } = useHeldWhilePressed({
    ...current,
    plugins: props.plugins ?? BUILT_IN_PLUGINS,
    showHidden: props.showHidden ?? false,
  })

  const fileTypes = newFileTypes(plugins, settings)
  const hasTemplates = offersTemplates(plugins, settings)
  const contributedType = (node: TreeNode) => {
    return documentTypeAt(plugins, node.path, (id) =>
      pluginEnabled(settings?.enabledPlugins, id),
    )
  }
  // Whether an entry can be shown on this transport and settings.
  const showable = (node: TreeNode) =>
    node.kind !== "file" ||
    client.openFile !== undefined ||
    contributedType(node) !== undefined ||
    (!!props.onOpenInternetShortcut && isInternetShortcut(node.path))
  const visible = (node: TreeNode) =>
    (showHidden || !isHidden(node.path)) && showable(node)
  const rootFolder = vault ? folderAt(vault.tree, root) : undefined
  const top = rootFolder ?? NOTHING
  const treeNodes = top.children
  const home = (path: string) => vault && folderAt(vault.tree, path)
  const lines = treeLines(top, { root, opened, visible, home })
  const rows = rowsOf(lines)
  const isListed = (path: string) => {
    const node = vault && entryAt(vault.tree, path)
    return node !== undefined && visible(node)
  }
  // What the tree was asked to go to and does not list, until it does.
  const [soughtTarget, setSoughtTarget] = useState<typeof target>()
  const [unlisted, setUnlisted] = useState<string>()
  if (target !== soughtTarget && treeState === "ready") {
    setSoughtTarget(target)
    setUnlisted(
      target?.focus && !isListed(target.path) ? target.path : undefined,
    )
  } else if (unlisted !== undefined && isListed(unlisted))
    setUnlisted(undefined)
  const movingPath = moving?.node.path ?? ""
  const canMoveTo = useCallback(
    (folder: string) => dropVerdict(movingPath, folder) === "move",
    [movingPath],
  )
  const shownPath = cloning?.node.path
  const vaultTree = vault?.tree
  const canShowIn = useMemo(
    () => placesFor(vaultTree, shownPath),
    [vaultTree, shownPath],
  )
  const anyOpen = rows.some((row) => row.expanded)

  /** The tree's rows as they are with every one open. */
  const allRows = () =>
    rowsOf(treeLines(top, { root, opened: "all", visible, home }))

  /** Closes every row or, when none is open, opens every one. */
  function toggleAll() {
    toggleRows(expandableIds(allRows()), !anyOpen)
  }

  /** The same for a row and those under it, which goes to that row. */
  function toggleAllIn(row: TreeRow) {
    setSelected(dropFolder(row))
    toggleRows(expandableIds(rowsWithin(allRows(), row.id)), !row.expanded)
  }

  return (
    <nav
      aria-label="Vault"
      className="flex size-full flex-col overflow-y-auto p-2 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 py-1">
          {error}
        </p>
      )}
      {vault && unlisted !== undefined && (
        <p role="alert" className="text-destructive px-2 py-1">
          {unlisted} is not in the file tree.
        </p>
      )}
      {vault ? (
        <>
          <div className="flex items-center gap-2 pb-2 pl-2">
            <h2
              className="min-w-0 flex-1 truncate font-medium"
              title={vaultName(vault.ref)}
            >
              {vaultName(vault.ref)}
            </h2>
            <div className="text-muted-foreground flex shrink-0">
              <NewFileButton
                folder={newIn}
                types={fileTypes}
                onPick={(type, opener) =>
                  setDraft({ ...newDraft(type, newIn), opener })
                }
                onTemplate={
                  hasTemplates
                    ? (opener) => setTemplating({ folder: newIn, opener })
                    : undefined
                }
              />
              <ActionButton
                label="New folder"
                title={`New folder ${placeOf(newIn)}`}
                onClick={() => setDraft(newDraft("folder", newIn))}
              >
                <FolderPlusIcon />
              </ActionButton>
              {onToggleHidden && (
                <ActionButton
                  label="Show hidden files"
                  pressed={showHidden}
                  onClick={onToggleHidden}
                >
                  {showHidden ? <EyeIcon /> : <EyeOffIcon />}
                </ActionButton>
              )}
              <ActionButton
                label={anyOpen ? "Collapse all" : "Expand all"}
                disabled={!rows.some((row) => row.expandable)}
                onClick={toggleAll}
              >
                {anyOpen ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
              </ActionButton>
            </div>
          </div>
          <AppDialog
            open={showSettings}
            onOpenChange={setShowSettings}
            title="Workspace settings"
            finalFocus={dialogFocus}
            className="h-144 max-w-xl"
          >
            <WorkspaceSettingsPanel
              client={client}
              plugins={props.settingsPlugins ?? plugins}
              installedPlugins={props.installedPlugins}
              platform={props.platform}
              appWindow={props.appWindow}
              offersCommand={props.offersCommand}
              onSaved={settingsSaved}
            />
          </AppDialog>
          <ProfilePicker open={offerProfile} onChoose={chooseProfile} />
          <AppDialog
            open={showTrash}
            onOpenChange={setShowTrash}
            title="Trash"
            finalFocus={dialogFocus}
          >
            <TrashView
              client={client}
              onRestored={() => {
                props.onRestored?.()
                void refreshTree()
              }}
            />
          </AppDialog>
          {moving && (
            <FolderDialog
              title={`Move ${displayName(moving.node)} to…`}
              inputLabel={`Folder for ${displayName(moving.node)}`}
              tree={vault.tree}
              vaultName={vaultName(vault.ref)}
              showHidden={showHidden}
              offers={canMoveTo}
              noneMessage="There is no other folder to move it to"
              finalFocus={() =>
                moving.opener?.isConnected ? moving.opener : true
              }
              onClose={() => setMoving(undefined)}
              onPick={(folder) => {
                setMoving(undefined)
                void moveNode(moving.node.path, folder)
              }}
            />
          )}
          {renaming && (
            <RenameDialog
              name={displayName(renaming.node)}
              initial={nameToEdit(renaming.node)}
              finalFocus={() =>
                renaming.opener?.isConnected ? renaming.opener : true
              }
              onClose={() => setRenaming(undefined)}
              onSubmit={(name) => {
                const { node } = renaming
                return submit({ action: "rename", node, row: node.path }, name)
              }}
            />
          )}
          {cloning && (
            <FolderDialog
              asks="place"
              title={`Show ${displayName(cloning.node)} also in…`}
              inputLabel={`Folder or note to show ${displayName(cloning.node)} in`}
              tree={vault.tree}
              vaultName={vaultName(vault.ref)}
              showHidden={showHidden}
              offers={canShowIn}
              noneMessage="There is no other place to show it in"
              finalFocus={() =>
                cloning.opener?.isConnected ? cloning.opener : true
              }
              onClose={() => setCloning(undefined)}
              onPick={(place) => {
                setCloning(undefined)
                void showAlsoIn(cloning.node, place)
              }}
            />
          )}
          {folderAsked && folderAsked.what !== "icon" && (
            <FolderSettingsDialog
              startsAt={folderAsked.what}
              visible={visible}
              showHidden={showHidden}
              client={client}
              tree={vault.tree}
              folder={folderAsked.folder}
              types={fileTypes.filter((type) => type.note)}
              templatesFolder={
                hasTemplates ? templatesFolder(settings) : undefined
              }
              finalFocus={() =>
                folderAsked.opener?.isConnected ? folderAsked.opener : true
              }
              onClose={() => setFolderAsked(undefined)}
              onChange={(changes) => changeFolder(folderAsked.folder, changes)}
            />
          )}
          {folderAsked?.what === "icon" && (
            <IconDialog
              title={`Change the icon of ${displayNameOf(folderAsked.folder)}`}
              value={folderAt(vault.tree, folderAsked.folder)?.icon}
              finalFocus={() =>
                folderAsked.opener?.isConnected ? folderAsked.opener : true
              }
              onClose={() => setFolderAsked(undefined)}
              onPick={(icon) => void changeFolderIcon(folderAsked.folder, icon)}
            />
          )}
          {templating && (
            <TemplateDialog
              tree={vault.tree}
              folder={templatesFolder(settings)}
              typeOf={(template) => typeOfTemplate(template, plugins, settings)}
              finalFocus={() =>
                templating.opener?.isConnected ? templating.opener : true
              }
              onClose={() => setTemplating(undefined)}
              onPick={draftFrom}
            />
          )}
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
                <LinkList>
                  {pending.rewrites.map(
                    ({ note, oldTarget, newTarget }) =>
                      `${noteName(note)}: ${oldTarget} → ${newTarget}`,
                  )}
                </LinkList>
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
          {treeState === "loading" ? (
            <output className="text-muted-foreground px-2 py-1 transition-opacity delay-300 duration-150 starting:opacity-0">
              Reading the files…
            </output>
          ) : treeState === "failed" ? (
            <TreeMessage action={{ label: "Try again", run: retryTree }}>
              The files could not be read.
            </TreeMessage>
          ) : (
            <TreeView
              lines={lines}
              root={root}
              onToggle={toggleRow}
              onToggleAll={toggleAllIn}
              fileTypes={fileTypes}
              onSelectFolder={setSelected}
              activePath={props.activePath}
              target={target}
              draft={draft}
              onSubmit={submit}
              onDraft={setDraft}
              onRootChange={onRootChange}
              onOpenNote={(node, newTab) => void openNote(node, newTab)}
              onOpenFile={(node, newTab) => void openFile(node, newTab)}
              onTrash={(node) => void trash(node)}
              onCopy={(path) => void makeCopy(path)}
              onMoveTo={(node, opener) => setMoving({ node, opener })}
              onShowAlsoIn={(node, opener) => setCloning({ node, opener })}
              onTemplate={
                hasTemplates
                  ? (folder, opener) => setTemplating({ folder, opener })
                  : undefined
              }
              onMove={(path, folder) => void moveNode(path, folder)}
              onFolderSettings={(folder, opener) =>
                setFolderAsked({ folder, what: "settings", opener })
              }
              onReorder={(folder, opener) =>
                setFolderAsked({ folder, what: "items", opener })
              }
              onOpenLink={(url, system) => props.onOpenWebLink?.(url, system)}
              onFolderIcon={(folder, opener) =>
                setFolderAsked({ folder, what: "icon", opener })
              }
              onFolderNote={(path) => void chooseFolderNote(path)}
              empty={
                root && !rootFolder ? (
                  <TreeMessage>
                    This folder is no longer in the vault.
                  </TreeMessage>
                ) : !showHidden && treeNodes.some(showable) ? (
                  <TreeMessage
                    action={
                      onToggleHidden && {
                        label: "Show hidden files",
                        run: onToggleHidden,
                      }
                    }
                  >
                    All the files here are hidden.
                  </TreeMessage>
                ) : treeNodes.length > 0 ? (
                  <TreeMessage>
                    None of the files here can be shown. Plugins in the
                    workspace settings add more kinds of files.
                  </TreeMessage>
                ) : (
                  <TreeMessage
                    action={{
                      label: "Create a note",
                      run: () => setDraft({ action: "note", folder: root }),
                    }}
                  >
                    {root ? "This folder is empty." : "This vault is empty."}
                  </TreeMessage>
                )
              }
            />
          )}
          {/* At the foot of the panel, or after a tree that is longer. */}
          {vault.ref.kind === "browser" && (
            <div className="text-muted-foreground mt-auto flex flex-col gap-2 px-2 pt-6 pb-1 text-xs">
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
                  size="xs"
                  className="self-start"
                  onClick={() => void exportVault(vault.ref)}
                >
                  <DownloadIcon aria-hidden />
                  Export vault
                </Button>
              )}
            </div>
          )}
        </>
      ) : props.starting ? null : (
        <VaultPicker
          client={client}
          pickVault={pickVault}
          pickVaultLabel={pickVaultLabel}
          offerBrowserVault={offerBrowserVault}
          onOpen={(ref) => void openVault(ref)}
          onRemoved={props.onVaultRemoved}
          onError={setError}
        />
      )}
    </nav>
  )
}

/** What the tree says instead of rows. */
function TreeMessage({
  children,
  action,
}: {
  children: ReactNode
  action?: { label: string; run: () => void }
}) {
  return (
    <div className="text-muted-foreground flex flex-col items-start gap-2 px-2 py-1">
      <p>{children}</p>
      {action && (
        <Button variant="outline" size="sm" onClick={action.run}>
          {action.label}
        </Button>
      )}
    </div>
  )
}

function ActionButton({
  label,
  title = label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string
  /** Its tooltip, which also describes it when it says more than `label`. */
  title?: string
  /** Whether it is on, for one that turns something on and off. */
  pressed?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className="pointer-coarse:size-9"
      aria-label={label}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}
