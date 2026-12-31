import type {
  Client,
  FolderChanges,
  FolderDetails,
  FolderItem,
  NoteSummary,
  TreeNode,
} from "@rocky/client"
import { Autocomplete, focusQuietly } from "@rocky/ui/components/autocomplete"
import { Button } from "@rocky/ui/components/button"
import { AppDialog, type AppDialogProps } from "@rocky/ui/components/dialog"
import { Input } from "@rocky/ui/components/input"
import { NativeSelect } from "@rocky/ui/components/native-select"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@rocky/ui/components/tabs"
import { FolderIcon } from "lucide-react"
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"

import {
  FolderItems,
  type FolderOrder,
  isClone,
  orderOf,
} from "./folder-items.tsx"
import { IconDialog } from "./icon-dialog.tsx"
import type { NewFileType } from "./new-files.ts"
import { IconOf, useIconOf } from "./note-icons.tsx"
import { noteNameOf } from "./paths.ts"
import { messageOf } from "./tab-state.tsx"
import { templatesIn } from "./templates.ts"
import { displayNameOf, entryAt, folderAt } from "./use-vault-sidebar.ts"

export type FolderSettingsDialogProps = {
  client: Pick<Client, "folderSettings" | "listNotes">
  /** The whole vault's tree. */
  tree: TreeNode
  /** The folder; "" is the vault itself. */
  folder: string
  /** The tab it opens on. */
  startsAt?: "settings" | "items"
  /** Whether the file tree shows a node. */
  visible?: (node: TreeNode) => boolean
  /** Whether hidden files are offered to be shown in the folder too. */
  showHidden?: boolean
  /** The types of note that new ones can have. */
  types: readonly NewFileType[]
  /** The folder the templates are in; undefined while templates are off. */
  templatesFolder: string | undefined
  /** Where the focus goes as it closes. */
  finalFocus?: AppDialogProps["finalFocus"]
  onClose: () => void
  /** Writes what was changed; a rejection is shown and the dialog stays. */
  onChange: (changes: FolderChanges) => Promise<void>
}

/** What is chosen in the dialog, which has nothing for what is not. */
type Chosen = {
  title: string
  icon: string | undefined
  index: string | undefined
  open: boolean
  templates: Record<string, string | false | undefined>
  order: FolderOrder
}

/** The settings as they were read, with the items that are shown in `items`. */
type Known = FolderDetails & { all: readonly FolderItem[] }

const nameIn = (path: string) => path.slice(path.lastIndexOf("/") + 1)

const firstField = (form: HTMLFormElement | null) =>
  form?.querySelector<HTMLElement>(
    "input, select, [data-item] button:not([tabindex='-1'])",
  )

/** What of `now` is not in the settings that were read. */
function changesOf(
  { settings, items, all }: Known,
  now: Chosen,
): FolderChanges | undefined {
  const changes: FolderChanges = {}
  const title = now.title.trim() || undefined
  if (title !== settings.title) changes.title = title ?? null
  if (now.icon !== settings.icon) changes.icon = now.icon ?? null
  if (now.index !== settings.index) changes.index = now.index ?? null
  if (now.open !== (settings.open ?? false)) changes.open = now.open || null
  const templates = Object.entries(now.templates).filter(
    ([type, template]) => template !== settings.templates[type],
  )
  if (templates.length > 0)
    changes.templates = Object.fromEntries(
      templates.map(([type, template]) => [type, template ?? null]),
    )
  const to = now.order.items.map(({ item }) => item)
  if (JSON.stringify(to) !== JSON.stringify(items))
    // Sorting by name takes the settings of those that are not shown too, but
    // for clones, which are nowhere else.
    changes.items =
      now.order.sorted && !all.some(isClone)
        ? { from: [...all], to: null }
        : { from: items, to }
  return Object.keys(changes).length > 0 ? changes : undefined
}

/** Asks for the settings of a folder (ADR-0043). Nothing is written before
 * Confirm. */
export function FolderSettingsDialog({
  client,
  tree,
  folder,
  startsAt = "settings",
  visible = () => true,
  showHidden = false,
  types,
  templatesFolder,
  finalFocus,
  onClose,
  onChange,
}: FolderSettingsDialogProps) {
  const [details, setDetails] = useState<Known>()
  const [chosen, setChosen] = useState<Chosen>()
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [pickingIcon, setPickingIcon] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const node = folderAt(tree, folder)
  const notes = useNotes(client)

  // The rest stays where it is in the folder's file.
  const listed = useEffectEvent((items: readonly FolderItem[]) => {
    const hidden = new Set(
      node?.children.flatMap((child) =>
        visible(child) ? [] : [child.clone ? `/${child.path}` : child.name],
      ),
    )
    return items.filter((item) => !("path" in item && hidden.has(item.path)))
  })
  useEffect(() => {
    let stale = false
    client.folderSettings(folder).then(
      (read) => {
        if (stale) return
        const {
          title = "",
          icon,
          index,
          open = false,
          templates,
        } = read.settings
        const items = listed(read.items)
        setDetails({ ...read, items, all: read.items })
        const order = orderOf(items)
        setChosen({ title, icon, index, open, templates, order })
      },
      (cause: unknown) => {
        if (!stale)
          setError(`The settings could not be read: ${messageOf(cause)}`)
      },
    )
    return () => {
      stale = true
    }
  }, [client, folder])

  const ready = chosen !== undefined
  useLayoutEffect(() => {
    if (ready) focusQuietly(firstField(form.current))
  }, [ready])

  const change = (part: Partial<Chosen>) =>
    setChosen((now) => now && { ...now, ...part })
  const file = folder ? `${folder}/.rocky.json` : ".rocky.json"
  const locked = saving || details?.problem !== undefined

  async function confirm() {
    if (!details || !chosen || locked) return
    const changes = changesOf(details, chosen)
    if (!changes) return onClose()
    setSaving(true)
    try {
      await onChange(changes)
    } catch (cause) {
      setSaving(false)
      setError(`The settings could not be saved: ${messageOf(cause)}`)
      return
    }
    onClose()
  }

  return (
    <AppDialog
      open
      title={`Folder settings: ${folder ? displayNameOf(folder) : "top level"}`}
      // While it saves, a failure still has to be told here.
      onOpenChange={(open) => !open && !saving && onClose()}
      initialFocus={() => {
        const field = firstField(form.current)
        focusQuietly(field)
        return !field
      }}
      finalFocus={finalFocus}
    >
      {details?.problem !== undefined && (
        <p role="alert" className="text-destructive text-sm wrap-anywhere">
          {file} is not valid JSON, so the settings can't be shown or changed
          here: {details.problem}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm wrap-anywhere">
          {error}
        </p>
      )}
      <form
        ref={form}
        onSubmit={(event) => {
          event.preventDefault()
          void confirm()
        }}
      >
        {details && chosen ? (
          <fieldset disabled={locked} className="min-w-0 text-sm">
            <Tabs defaultValue={startsAt}>
              <TabsList>
                <TabsTab value="settings">Settings</TabsTab>
                <TabsTab value="items">Items</TabsTab>
              </TabsList>
              <TabsPanel value="settings" className="flex flex-col gap-4 pt-3">
                {folder && (
                  <OwnFields
                    notes={notes}
                    tree={tree}
                    folder={folder}
                    chosen={chosen}
                    onChange={change}
                    onPickIcon={() => setPickingIcon(true)}
                  />
                )}
                {templatesFolder === undefined ? (
                  <p className="text-muted-foreground text-xs">
                    New notes can start from a template once the Templates
                    plugin is on, in the workspace settings.
                  </p>
                ) : (
                  <TemplateFields
                    tree={tree}
                    types={types}
                    templatesFolder={templatesFolder}
                    inherited={details.inherited}
                    chosen={chosen.templates}
                    onChange={(type, template) =>
                      change({
                        templates: { ...chosen.templates, [type]: template },
                      })
                    }
                  />
                )}
              </TabsPanel>
              <TabsPanel value="items" className="pt-3">
                <FolderItems
                  tree={tree}
                  folder={node}
                  visible={visible}
                  showHidden={showHidden}
                  order={chosen.order}
                  disabled={locked}
                  notes={notes}
                  onChange={(order) => change({ order })}
                />
              </TabsPanel>
            </Tabs>
          </fieldset>
        ) : (
          error === undefined && (
            <p className="text-muted-foreground text-sm">Loading…</p>
          )
        )}
        <div className="flex justify-end gap-2 pt-4">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!chosen || locked}>
            Confirm
          </Button>
        </div>
      </form>
      {pickingIcon && (
        <IconDialog
          title={`Change the icon of ${displayNameOf(folder)}`}
          value={chosen?.icon}
          onClose={() => setPickingIcon(false)}
          onPick={(icon) => change({ icon })}
        />
      )}
    </AppDialog>
  )
}

/** What only a folder has, and not the vault itself. */
function OwnFields({
  notes: known,
  tree,
  folder,
  chosen,
  onChange,
  onPickIcon,
}: {
  notes: readonly NoteSummary[] | undefined
  tree: TreeNode
  folder: string
  chosen: Chosen
  onChange: (part: Partial<Chosen>) => void
  onPickIcon: () => void
}) {
  const id = useId()
  const node = folderAt(tree, folder)
  const notes = useMemo(() => {
    const inside = (node?.children ?? [])
      .filter(({ kind, clone }) => kind === "note" && !clone)
      .map(({ path }) => path)
    if (node?.folderNote) inside.push(node.folderNote)
    return inside.toSorted((a, b) => a.localeCompare(b))
  }, [node])
  const named = notes.find((path) => noteNameOf(path) === nameIn(folder))
  const isMissing =
    chosen.index !== undefined && !notes.includes(`${folder}/${chosen.index}`)
  const note =
    chosen.index === undefined || isMissing
      ? named
      : `${folder}/${chosen.index}`
  const noteIcon = useIconOf(note ?? "")
  const summary = known?.find(({ path }) => path === note)
  // What was there before filters nothing.
  const [typed, setTyped] = useState(false)
  const names = new Set([summary?.title ?? "", ...(summary?.aliases ?? [])])
  const query = typed ? chosen.title.trim().toLowerCase() : ""
  const suggested = [...names].filter(
    (name) =>
      name && name !== chosen.title && name.toLowerCase().includes(query),
  )
  return (
    <>
      <Field
        label="Title"
        id={`${id}-title`}
        help={`Shown in place of ${nameIn(folder)} in the file tree and above the open file. Paths and links keep the real name.`}
      >
        <Autocomplete
          value={chosen.title}
          groups={[
            {
              label: note && `From the folder note ${displayNameOf(note)}`,
              items: suggested,
            },
          ]}
          onPick={(title) => {
            setTyped(false)
            onChange({ title })
          }}
        >
          <Input
            id={`${id}-title`}
            aria-describedby={`${id}-title-help`}
            autoComplete="off"
            placeholder={nameIn(folder)}
            value={chosen.title}
            onChange={(event) => {
              setTyped(true)
              onChange({ title: event.target.value })
            }}
          />
        </Autocomplete>
      </Field>
      <fieldset className="flex min-w-0 flex-col gap-1">
        <legend className="mb-1 font-medium">Icon</legend>
        <div className="flex min-h-8 items-center gap-2">
          <IconOf
            value={chosen.icon ?? noteIcon}
            otherwise={FolderIcon}
            className="size-4 shrink-0"
          />
          <span className="text-muted-foreground min-w-0 flex-1 truncate">
            {chosen.icon ??
              (note && noteIcon !== undefined
                ? `From the folder note ${displayNameOf(note)}`
                : "A folder")}
          </span>
          {chosen.icon !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onChange({ icon: undefined })}
            >
              Remove icon
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={onPickIcon}>
            Change icon
          </Button>
        </div>
      </fieldset>
      <Field
        label="Folder note"
        id={`${id}-note`}
        help="Opens from the folder's name in the file tree."
        problem={
          isMissing
            ? `${chosen.index} is not a note in this folder any more.`
            : undefined
        }
      >
        <NativeSelect
          id={`${id}-note`}
          aria-describedby={`${id}-note-help`}
          value={chosen.index ?? ""}
          onChange={({ target }) =>
            onChange({ index: target.value || undefined })
          }
        >
          <option value="">
            {named
              ? `The note with the folder's name: ${nameIn(named)}`
              : "The note with the folder's name, once there is one"}
          </option>
          {isMissing && (
            <option value={chosen.index}>{chosen.index} (missing)</option>
          )}
          {notes
            .filter((path) => path !== named || nameIn(path) === chosen.index)
            .map((path) => (
              <option key={path} value={nameIn(path)}>
                {nameIn(path)}
              </option>
            ))}
        </NativeSelect>
      </Field>
      <label className="flex min-h-6 w-fit cursor-pointer items-center gap-2">
        <input
          type="checkbox"
          className="accent-primary"
          checked={chosen.open}
          onChange={({ target }) => onChange({ open: target.checked })}
        />
        Open by default in the file tree
      </label>
    </>
  )
}

/** The names that the notes have, once they are read. */
function useNotes(
  client: Pick<Client, "listNotes">,
): readonly NoteSummary[] | undefined {
  const [notes, setNotes] = useState<readonly NoteSummary[]>()
  useEffect(() => {
    let stale = false
    client.listNotes().then(
      (listed) => {
        if (!stale) setNotes(listed)
      },
      (cause: unknown) =>
        console.warn(`The notes could not be listed: ${String(cause)}`),
    )
    return () => {
      stale = true
    }
  }, [client])
  return notes
}

/** What new notes start from, for each type of note. */
function TemplateFields({
  tree,
  types,
  templatesFolder,
  inherited,
  chosen,
  onChange,
}: {
  tree: TreeNode
  types: readonly NewFileType[]
  templatesFolder: string
  inherited: FolderDetails["inherited"]
  chosen: Chosen["templates"]
  onChange: (type: string, template: string | false | undefined) => void
}) {
  const id = useId()
  const templates = useMemo(
    () => templatesIn(tree, templatesFolder).filter(({ note }) => note),
    [tree, templatesFolder],
  )
  const isThere = (template: string) =>
    entryAt(tree, template.slice(1)) !== undefined
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 font-medium">Templates for new notes</legend>
      <p className="text-muted-foreground text-xs">
        {templates.length > 0
          ? "They hold in this folder and in those inside it that don't choose their own."
          : "There are no templates yet: they are the notes in the templates folder, which the workspace settings name."}
      </p>
      {types.map((type) => {
        const own = chosen[type.id]
        const around = inherited[type.id]
        const used = own ?? around?.template
        const fits = !used || type.extensions.some((end) => used.endsWith(end))
        const offered = templates
          .filter(({ path }) =>
            type.extensions.some((end) => path.endsWith(end)),
          )
          .map(({ path }) => `/${path}`)
        return (
          <Field
            key={type.key}
            label={type.name}
            id={`${id}-${type.id}`}
            problem={
              used && !isThere(used)
                ? `The template ${used} is not there any more, so new notes start empty.`
                : fits
                  ? undefined
                  : `The template ${used} is of another type, so new notes start empty.`
            }
          >
            <NativeSelect
              id={`${id}-${type.id}`}
              aria-describedby={`${id}-${type.id}-help`}
              value={own === undefined ? "" : own || "none"}
              onChange={({ target: { value } }) =>
                onChange(type.id, value === "none" ? false : value || undefined)
              }
            >
              <option value="">
                {around
                  ? `As in ${around.folder ? displayNameOf(around.folder) : "the vault"}: ${around.template ? displayNameOf(around.template) : "None"}`
                  : "Not chosen"}
              </option>
              <option value="none">None</option>
              {own && !offered.includes(own) && (
                <option value={own}>
                  {isThere(own) ? own : `${own} (missing)`}
                </option>
              )}
              {offered.map((path) => (
                <option key={path} value={path}>
                  {displayNameOf(path.slice(templatesFolder.length + 2))}
                </option>
              ))}
            </NativeSelect>
          </Field>
        )
      })}
    </fieldset>
  )
}

function Field({
  id,
  label,
  help,
  problem,
  children,
}: {
  /** The field's; it is described by the element `<id>-help`. */
  id: string
  label: string
  help?: string
  problem?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children}
      {(help || problem) && (
        <p id={`${id}-help`} className="text-muted-foreground text-xs">
          {problem ? (
            <span className="text-destructive wrap-anywhere">{problem} </span>
          ) : null}
          {help}
        </p>
      )}
    </div>
  )
}
