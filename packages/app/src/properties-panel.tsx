import "./link.css"

import type {
  NoteProperties,
  Property,
  PropertyHiding,
  PropertyType,
  PropertyValue,
} from "@rocky/client"
import { describeLinkState, type LinkChipState } from "@rocky/editor"
import { focusQuietly } from "@rocky/ui/components/autocomplete"
import { Button } from "@rocky/ui/components/button"
import { Input } from "@rocky/ui/components/input"
import { cn } from "@rocky/ui/lib/utils"
import {
  ChevronRightIcon,
  PlusIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import {
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { flushSync } from "react-dom"

import { DatePicker } from "./date-picker.tsx"
import { IconSuggestions } from "./icon-suggestions.tsx"
import { readIsoDate } from "./iso-date.ts"
import { asksNewTab } from "./new-tab-click.ts"
import {
  isScalar,
  listItems,
  type PropertyLink,
  type PropertyLinks,
  propertyPieces,
  propertyText as show,
} from "./property-links.ts"
import { KindIcon, PropertyButton, PropertyMenu } from "./property-menu.tsx"
import { KeySuggestions, ValueSuggestions } from "./property-suggestions.tsx"
import { type KeyType, misfit, usePropertyTypes } from "./property-types.tsx"
import { messageOf } from "./tab-state.tsx"
import {
  NEW,
  rowBeside,
  useFocusLeavesHidden,
  useHiddenProperties,
} from "./use-hidden-properties.ts"
import { usePropertyDrag } from "./use-property-drag.ts"

/** Reserved properties that hold a list of text (ADR-0020). */
const LISTS: ReadonlySet<string> = new Set([
  "aliases",
  "tags",
  "parents",
  "cssclasses",
])

/** The note's icon, which has suggestions of its own. */
const ICON = "icon"

/** Where the note is shown too: notes, which are chosen with the link picker. */
const PARENTS = "parents"

// A field reads as text until it is pointed at or edited. Its border is only
// ever recoloured, so nothing moves when it is.
const FIELD =
  "truncate border-transparent bg-transparent not-read-only:hover:border-input focus-visible:ring-2 pointer-coarse:not-read-only:border-input"

// The name over the value in a narrow panel, beside it otherwise.
const ROW =
  "group/row relative grid grid-cols-1 items-start gap-x-2 @xs:grid-cols-4"

/** What the note asks of its panel. */
export type PropertiesPanelHandle = {
  /** Makes the edits of what is typed in the fields and not entered yet. */
  enter: () => void
}

export type PropertiesPanelProps = {
  ref?: Ref<PropertiesPanelHandle>
  read: NoteProperties
  /** True in read mode: the properties are shown but cannot be changed. */
  readOnly: boolean
  /** Why the last edit could not be written, if it could not. */
  writeError?: string
  /**
   * Whether the note has a source view, where what cannot be edited here is.
   * A drawing has none.
   */
  source?: boolean
  /**
   * Whether the note's text shows the header now, as in source view. The panel
   * then only tells of problems, and keeps what could not be entered.
   */
  inText?: boolean
  /** Shows, follows and makes the links in the properties. */
  links?: PropertyLinks
  /** Called with every property, in order, after an edit, which was to `key`. */
  onChange: (properties: Property[], key: string) => void
  /** Moves a property right before another, or last without one. */
  onMove: (key: string, before: string | undefined) => void
  /**
   * Called with what enters the text typed in a field, as leaving the field
   * would, and with nothing once there is none.
   */
  onTyped?: (enter: (() => void) | undefined) => void
}

/**
 * A note's properties, shown above the note in place of its YAML header and
 * edited in place. Each edit hands back the whole list, which the note
 * writes into its header.
 */
export function PropertiesPanel({
  ref,
  read,
  readOnly,
  writeError,
  source = true,
  inText = false,
  links,
  onChange,
  onMove,
  onTyped,
}: PropertiesPanelProps) {
  const { properties, error } = read
  // The property the last edit was to, which a failed write is shown beside.
  const [edited, setEdited] = useState<string>()
  // The last property added, as typed, to give back when it is not saved.
  const [added, setAdded] = useState<{ name: string; value: string }>()
  const enterField = useRef<() => void>(undefined)
  const enterNew = useRef<() => void>(undefined)
  useImperativeHandle(
    ref,
    () => ({
      enter() {
        enterField.current?.()
        enterNew.current?.()
      },
    }),
    [],
  )
  // A header that could not be read in full is fixed in source view, so an
  // edit never overwrites what the panel could not show. Without that view, one
  // that was read, with a property of the wrong kind, is fixed here.
  const locked =
    readOnly || (error !== null && (source || properties.length === 0))

  const saveError =
    writeError && `The properties could not be saved: ${writeError}`
  const { typeOf, choose, hidingOf, hide } = usePropertyTypes()
  // Why the last choice for a key could not be kept, and for which.
  const [choiceError, setChoiceError] = useState<{
    key: string
    text: string
  }>()
  // The property whose menu is open, or closing, and what then has the focus.
  const [menu, setMenu] = useState<{
    property: Property
    button: HTMLElement
    focus: HTMLElement | null | undefined
  }>()
  const [menuOpen, setMenuOpen] = useState(false)
  const hidden = useHiddenProperties({
    properties,
    hidingOf,
    // A header with an error does not say which property has it.
    isExposed: (key) =>
      error !== null ||
      choiceError?.key === key ||
      (!!saveError && edited === key),
    menuKey: menuOpen ? menu?.property.key : undefined,
  })
  const { shown } = hidden
  const shownKeys = new Set(shown.map(({ key }) => key))

  const list = useRef<HTMLDListElement>(null)
  const hiddenLine = useRef<HTMLButtonElement>(null)
  const focusFrom = (row: Element) => {
    const beside = rowBeside(row)?.querySelector<HTMLElement>("button, input")
    focusQuietly(beside ?? hiddenLine.current)
  }
  useFocusLeavesHidden(list, focusFrom)
  const movable = !locked && !inText && shown.length > 1
  const move = (key: string, before: string | undefined) => {
    setEdited(key)
    onMove(key, before)
  }
  const { drag, press } = usePropertyDrag(list, movable, move)
  const choosing = useRef(0)
  const keep = (key: string, choice: Promise<void>, failed: string) => {
    const request = ++choosing.current
    choice.then(
      () => {
        if (request === choosing.current) setChoiceError(undefined)
      },
      (cause: unknown) => {
        if (request === choosing.current)
          setChoiceError({ key, text: `${failed}: ${messageOf(cause)}` })
      },
    )
  }
  const chooseType = (key: string, type: PropertyType | null) =>
    keep(key, choose(key, type), "The type could not be changed")
  const chooseHiding = (key: string, hiding: PropertyHiding | null) => {
    if (hiding) hidden.release(key)
    keep(
      key,
      hide(key, hiding),
      `The property could not be ${hiding ? "hidden" : "shown"}`,
    )
  }
  // Where the keyboard moved a property to, for screen readers.
  const [told, setTold] = useState("")
  const step = (event: KeyboardEvent<HTMLElement>, key: string) => {
    const { altKey, ctrlKey, metaKey, shiftKey } = event
    if (!altKey || ctrlKey || metaKey || shiftKey) return
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
    event.preventDefault()
    const from = shown.findIndex((property) => property.key === key)
    const to = event.key === "ArrowUp" ? from - 1 : from + 1
    const past = shown[to]
    if (!past) return
    setTold(`${key}: ${to + 1} of ${shown.length}`)
    // What follows it can be hidden.
    const after = properties[properties.indexOf(past) + 1]
    move(key, to < from ? past.key : after?.key)
  }

  if (properties.length === 0 && !error && readOnly) return null

  const change = (key: string, value: PropertyValue) => {
    setEdited(key)
    onChange(
      properties.some((property) => property.key === key)
        ? properties.map((property) =>
            property.key === key ? { key, value } : property,
          )
        : [...properties, { key, value }],
      key,
    )
  }
  const remove = (key: string, from: HTMLElement) => {
    // What removed it goes with its row, so focus moves to a field that stays.
    const row = from.closest("[data-property]")
    const next =
      rowBeside(row) ?? row?.closest("section")?.querySelector("form")
    const field = next?.querySelector("input")
    focusQuietly(field)
    setEdited(key)
    onChange(
      properties.filter((property) => property.key !== key),
      key,
    )
    return field
  }
  const beside = properties.some((property) => property.key === edited)
  const failedAdd =
    saveError && !beside && added && added.name === edited
      ? { ...added, error: saveError }
      : undefined

  // The menu stays until it has closed, also when its property is gone.
  const inMenu =
    menu &&
    (properties.find(({ key }) => key === menu.property.key) ?? menu.property)

  return (
    <section
      aria-label="Properties"
      hidden={inText && !error && !saveError}
      className="@container -mx-2 border-b pb-3 text-sm"
    >
      {error && (
        <p role="alert" className="text-destructive px-2 pb-1 break-words">
          The properties could not be read: {error.message}.
          {source && !inText && " Fix them in source view."}
        </p>
      )}
      {saveError && (inText || (!beside && !failedAdd)) && (
        <FieldError>{saveError}</FieldError>
      )}
      <div hidden={inText}>
        {properties.length > 0 && (
          <dl ref={list} className="flex flex-col gap-0.5">
            {properties.map(({ key, value }) => (
              <div
                key={key}
                data-property={key}
                // It keeps what its field has while it is hidden.
                hidden={!shownKeys.has(key)}
                className={cn(
                  ROW,
                  hidden.revealed &&
                    hidden.hides({ key, value }) &&
                    "opacity-60 focus-within:opacity-100",
                  drag?.key === key && "opacity-50",
                )}
                {...hidden.focusOf(key)}
              >
                {drag?.before === key && <LandingLine className="-top-0.5" />}
                {drag?.before === null && key === shown.at(-1)?.key && (
                  <LandingLine className="-bottom-0.5" />
                )}
                <dt className="text-muted-foreground flex min-w-0 items-center gap-1.5 px-2 pt-1 @xs:py-1.5">
                  {locked ? (
                    <KindIcon
                      name={key}
                      value={value}
                      type={typeOf(key, value)?.type}
                    />
                  ) : (
                    <PropertyButton
                      name={key}
                      value={value}
                      type={typeOf(key, value)?.type}
                      open={menuOpen && menu?.property.key === key}
                      onOpen={(button) => {
                        setMenu({
                          property: { key, value },
                          button,
                          focus: button,
                        })
                        setMenuOpen(true)
                      }}
                      onPress={
                        movable ? (event) => press(event, key) : undefined
                      }
                      onStep={movable ? (event) => step(event, key) : undefined}
                    />
                  )}
                  <span title={key} className="truncate">
                    {key}
                  </span>
                </dt>
                <PropertyField
                  name={key}
                  value={value}
                  readOnly={locked}
                  source={source}
                  keyType={typeOf(key, value)}
                  error={key === edited ? saveError : undefined}
                  choiceError={
                    choiceError?.key === key ? choiceError.text : undefined
                  }
                  links={links}
                  onCommit={(next) => change(key, next)}
                  onRemove={(from) => remove(key, from)}
                  onTyped={(enter) => {
                    enterField.current = enter
                    hidden.typing(key, enter !== undefined)
                    onTyped?.(enter)
                  }}
                />
              </div>
            ))}
          </dl>
        )}
        {menu && inMenu && (
          <PropertyMenu
            open={menuOpen && !locked && !inText}
            anchor={menu.button}
            name={inMenu.key}
            value={inMenu.value}
            keyType={typeOf(inMenu.key, inMenu.value)}
            hiding={hidingOf(inMenu.key)}
            hidden={hidden.hides(inMenu)}
            onClose={() => setMenuOpen(false)}
            focusAfter={() => {
              const row = menu.focus?.closest("[data-property][hidden]")
              if (row) focusFrom(row)
              else focusQuietly(menu.focus)
            }}
            onChoose={(type) => chooseType(inMenu.key, type)}
            onHide={(hiding) => chooseHiding(inMenu.key, hiding)}
            onRemove={() =>
              setMenu({ ...menu, focus: remove(inMenu.key, menu.button) })
            }
          />
        )}
        <span aria-live="polite" className="sr-only">
          {told}
        </span>
        {!locked && (
          <NewProperty
            enterRef={enterNew}
            out={hidden.newOut}
            focus={hidden.focusOf(NEW)}
            onTaken={hidden.hold}
            taken={properties.map((property) => property.key)}
            failed={failedAdd}
            links={links}
            typeOf={(key) => typeOf(key, undefined)?.type}
            onAdd={(name, text, picked) => {
              setAdded({ name, value: text })
              hidden.hold(name)
              const type = typeOf(name, undefined)?.type
              change(name, parse(name, text, undefined, picked, type))
            }}
          />
        )}
        {hidden.count > 0 && (
          <Button
            ref={hiddenLine}
            variant="ghost"
            size="sm"
            aria-expanded={hidden.revealed}
            className="text-muted-foreground px-2 text-xs"
            onClick={hidden.toggle}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(hidden.revealed && "rotate-90")}
            />
            {hidden.count} hidden
          </Button>
        )}
      </div>
    </section>
  )
}

/** Where a dragged property will land. */
function LandingLine({ className }: { className: string }) {
  return (
    <div
      aria-hidden
      data-property-landing=""
      className={cn(
        "bg-info pointer-events-none absolute inset-x-2 z-20 h-0.5 rounded-full",
        className,
      )}
    />
  )
}

/** Whether suggestions show under `field`, which Escape then puts away. */
const suggests = (field: HTMLInputElement) =>
  field.getAttribute("aria-expanded") === "true"

/** What went wrong with a field, right under it. */
function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p
      id={id}
      role="alert"
      className="text-destructive px-2 py-0.5 text-xs break-words"
    >
      {children}
    </p>
  )
}

/** Whether the property `key`, which holds `value`, is edited as a list. */
function isList(
  key: string,
  value: PropertyValue | undefined,
  type: PropertyType | undefined,
): boolean {
  return LISTS.has(key) || Array.isArray(value) || type === "list"
}

/** The items of `value`, a list's, as they are shown. */
function itemTexts(value: PropertyValue | undefined): string[] {
  if (value === undefined || value === null || value === "") return []
  return (Array.isArray(value) ? value : [value]).map((item) => show(item))
}

/**
 * The value typed for `key`, given what it held before and its type. Lists split
 * at commas, but for those inside an item it had or was `picked`. What does not
 * fit the type is text.
 */
function parse(
  key: string,
  text: string,
  before: PropertyValue | undefined,
  picked: readonly string[],
  type: PropertyType | undefined,
): PropertyValue {
  const trimmed = text.trim()
  if (isList(key, before, type)) {
    const had = itemTexts(before)
    const items = listItems(text, had, picked).map(({ from, to }) => {
      const item = text.slice(from, to)
      const same = LISTS.has(key) ? -1 : had.indexOf(item)
      return Array.isArray(before) ? (before[same] ?? item) : item
    })
    // A list where the type is another stays one while it has several items.
    if (LISTS.has(key) || type === "list" || !type || items.length > 1)
      return items
  }
  const noText = before === null || before === undefined
  if (trimmed === "" && (noText || (type && type !== "text"))) return null
  // It is text even when it is all digits (ADR-0020).
  if (key === "title" || key === ICON) return text
  const number = Number(trimmed)
  if ((!type || type === "number") && trimmed !== "" && Number.isFinite(number))
    return number
  if (
    (!type || type === "checkbox") &&
    (trimmed === "true" || trimmed === "false")
  )
    return trimmed === "true"
  return text
}

/**
 * Opens the link picker when `[[` is typed in the field `input`, and has
 * `insert` take the text with the link in place of the brackets. They stay when
 * nothing is picked, to write the link by hand.
 */
function usePickedLinks(
  links: PropertyLinks | undefined,
  property: string,
  input: RefObject<HTMLInputElement | null>,
  insert: (text: string, link: string) => void,
) {
  // The field loses focus to the picker, which is not leaving it.
  const picking = useRef(false)
  const latest = useRef(insert)
  useLayoutEffect(() => {
    latest.current = insert
  })
  const typed = (event: FormEvent<HTMLInputElement>) => {
    const { value, selectionStart: caret } = event.currentTarget
    const { data } = event.nativeEvent as InputEvent
    if (!links?.pick || caret === null || !data?.endsWith("[")) return
    if (value.slice(0, caret).match(/\[+$/)?.[0].length !== 2) return
    picking.current = true
    links.pick(property, {
      insert(link) {
        const field = input.current
        if (field?.value !== value) throw new Error("the property has changed")
        const before = value.slice(0, caret - 2) + link
        latest.current(before + value.slice(caret), link)
        field.setSelectionRange(before.length, before.length)
      },
      closed() {
        picking.current = false
        focusQuietly(input.current)
      },
    })
  }
  return { picking, typed }
}

/** A link in a property, which looks and works as those in the note. */
function PropertyAnchor({
  link,
  links,
}: {
  link: PropertyLink
  links: PropertyLinks
}) {
  const { kind, target, label } = link
  const [state, setState] = useState<LinkChipState | "folder">()
  useEffect(() => {
    if (kind === "web") return
    let latest = 0
    const look = () => {
      const request = ++latest
      const mark = (next: LinkChipState | "folder") => {
        if (request === latest) setState(next)
      }
      links.resolve({ kind, target, label }).then(mark, () => mark("missing"))
    }
    look()
    const stop = links.watch(look)
    return () => {
      latest = -1
      stop()
    }
  }, [links, kind, target, label])

  // A folder without a note is a parent, with nothing to open.
  if (state === "folder") return label
  const web = kind === "web"
  const broken = state !== undefined && state !== "resolved"
  return (
    <a
      href={target}
      {...(web && { target: "_blank", rel: "noopener noreferrer" })}
      {...(broken && { "aria-description": describeLinkState(state) })}
      // oxlint-disable-next-line shadcn/no-unknown-classes -- it is in link.css
      className="rocky-link pointer-events-auto"
      data-link-state={state}
      draggable={false}
      onMouseDown={(event) => {
        // Else the page starts to scroll with the pointer.
        if (!web && event.button === 1) event.preventDefault()
      }}
      onAuxClick={(event) => {
        if (web) return
        event.preventDefault()
        if (event.button === 1) links.follow(link, event.currentTarget, true)
      }}
      onClick={(event) => {
        const newTab = asksNewTab(event)
        if (!web) {
          event.preventDefault()
          links.follow(link, event.currentTarget, newTab)
        } else if (links.openWeb(target, newTab || event.shiftKey))
          event.preventDefault()
      }}
    >
      {label}
    </a>
  )
}

type PropertyFieldProps = {
  name: string
  value: PropertyValue
  readOnly: boolean
  source: boolean
  /** The type of its key; none for a reserved one. */
  keyType: KeyType | undefined
  /** Why this property's last edit could not be saved. */
  error?: string
  /** Why what was chosen last in its menu could not be kept. */
  choiceError?: string
  links?: PropertyLinks
  onCommit: (value: PropertyValue) => void
  /** Removes the property, whose row holds the given element. */
  onRemove: (from: HTMLElement) => void
  onTyped: PropertiesPanelProps["onTyped"]
}

/** The field of a value that is true or false. */
function Checkbox(props: ComponentProps<"input">) {
  return (
    <span className="flex h-8 items-center px-2">
      <input
        type="checkbox"
        className="accent-primary size-4 pointer-coarse:size-5"
        {...props}
      />
    </span>
  )
}

/** One property's value; Enter or leaving the field saves it. */
function PropertyField({
  name,
  value,
  readOnly,
  source,
  keyType,
  error,
  choiceError,
  links,
  onCommit,
  onRemove,
  onTyped,
}: PropertyFieldProps) {
  const errorId = useId()
  const warningId = useId()
  const saved = show(value)
  const type = keyType?.type
  const warning = keyType && misfit(keyType, value)
  // Nested mappings and lists are edited in source view.
  const nested =
    !isScalar(value) && !(Array.isArray(value) && value.every(isScalar))
  // What is typed and not saved yet, and what was last sent to be saved.
  const [draft, setDraft] = useState<string>()
  const [sent, setSent] = useState<string>()
  // The saved text replaces a draft only once that draft is what was sent:
  // typing on while a save is under way is kept.
  const [seen, setSeen] = useState(saved)
  if (seen !== saved) {
    setSeen(saved)
    if (draft === sent) setDraft(undefined)
  }
  // A failed save keeps the text that could not be saved, to try again.
  const shown = draft ?? (error ? sent : undefined) ?? saved

  const input = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [caret, setCaret] = useState(0)
  // What the picker put here, whose commas do not part items.
  const [picked, setPicked] = useState<readonly string[]>([])

  const items = useMemo(
    () =>
      !nested && isList(name, value, type)
        ? listItems(shown, itemTexts(value), picked)
        : undefined,
    [nested, name, value, type, shown, picked],
  )
  const pieces = useMemo(
    () => (!links || nested ? [] : propertyPieces(name, shown, items)),
    [links, nested, name, shown, items],
  )
  const linked = pieces.some((piece) => typeof piece !== "string")
  const editing = focused && !readOnly
  const dated =
    !readOnly &&
    !warning &&
    (type === "date" || type === "datetime") &&
    (shown.trim() === "" || readIsoDate(shown) !== undefined)
  const described =
    [error && errorId, warning && warningId].filter(Boolean).join(" ") ||
    undefined

  const commit = (retry: boolean) => {
    if (readOnly || nested) return
    if (draft === undefined && !(retry && error)) return
    if (!retry && draft === sent && error) return
    save(shown, picked)
  }
  const save = (text: string, whole: readonly string[]) => {
    const next = parse(name, text, value, whole, type)
    // The same value, written another way ("a,b" for "a, b").
    if (show(next) === saved && !error) {
      setDraft(undefined)
      return
    }
    setDraft(text)
    setSent(text)
    onCommit(next)
  }
  const pickValue = (text: string, item: string, end: number) => {
    const all = [...picked, item]
    flushSync(() => {
      setPicked(all)
      save(text, all)
    })
    input.current?.setSelectionRange(end, end)
  }
  const { picking, typed } = usePickedLinks(
    links,
    name,
    input,
    (text, link) => {
      if (readOnly) throw new Error("the properties cannot be changed now")
      const all = [...picked, link]
      flushSync(() => {
        setPicked(all)
        save(text, all)
      })
    },
  )

  // Its tab can go while the field has the focus.
  const entered = draft === undefined || draft === sent
  useLayoutEffect(() => {
    if (entered) return
    onTyped?.(() => {
      if (!picking.current) commit(false)
    })
    return () => onTyped?.(undefined)
  })

  const control = (
    <Input
      ref={input}
      aria-label={name}
      aria-invalid={error ? true : undefined}
      aria-describedby={described}
      inputMode={type === "number" ? "decimal" : undefined}
      title={nested && source ? "Edit this property in source view" : shown}
      value={shown}
      readOnly={readOnly || nested}
      className={cn(
        FIELD,
        linked && "absolute inset-0 h-full",
        linked && !editing && "text-transparent",
      )}
      onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
      onChange={(event) => {
        setDraft(event.currentTarget.value)
        setCaret(event.currentTarget.selectionStart ?? 0)
        typed(event)
      }}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false)
        if (!picking.current) commit(false)
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === "Enter") {
          // Else it takes the highlighted suggestion.
          if (!event.currentTarget.getAttribute("aria-activedescendant"))
            commit(true)
        } else if (event.key === "Escape") {
          if (suggests(event.currentTarget)) return
          // What closes with Escape stays while there was something to undo.
          if (shown !== saved) event.preventDefault()
          setDraft(undefined)
          setSent(undefined)
        }
      }}
    />
  )

  const checkbox = type === "checkbox" && !warning && (
    <Checkbox
      ref={input}
      aria-label={name}
      aria-invalid={error ? true : undefined}
      aria-describedby={described}
      checked={saved === "true"}
      disabled={readOnly}
      onChange={(event) => onCommit(event.currentTarget.checked)}
    />
  )

  return (
    <dd className="min-w-0 @xs:col-span-3">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          {/* The links lie over the field, which takes the clicks beside them.
              They come first, so that the keyboard reaches both, and keep
              their room while it is edited, so that nothing moves. */}
          {links && linked && (
            <div
              data-property-links=""
              className={cn(
                "pointer-events-none relative z-10 min-h-8 border border-transparent px-2 py-1.25 break-words whitespace-pre-wrap",
                editing && "opacity-0 *:pointer-events-none",
              )}
            >
              {pieces.map((piece, index) =>
                typeof piece === "string" ? (
                  piece
                ) : (
                  <PropertyAnchor
                    key={`${index} ${piece.target}`}
                    link={piece}
                    links={links}
                  />
                ),
              )}
            </div>
          )}
          {checkbox ? (
            checkbox
          ) : readOnly || nested || name === PARENTS ? (
            control
          ) : name === ICON ? (
            <IconSuggestions
              value={shown}
              typed={draft !== undefined}
              onPick={(icon) => save(icon, picked)}
            >
              {control}
            </IconSuggestions>
          ) : (
            <ValueSuggestions
              name={name}
              value={shown}
              typed={draft !== undefined && draft !== sent}
              items={items}
              caret={caret}
              onPick={pickValue}
            >
              {control}
            </ValueSuggestions>
          )}
        </div>
        {dated && (
          <DatePicker
            name={name}
            value={shown}
            timed={type === "datetime" || !keyType?.fixed}
            field={input}
            onPick={(text) => save(text, picked)}
            // What is saved is no draft: it would hide a newer value.
            onType={(text) =>
              setDraft(text === saved && !error ? undefined : text)
            }
            onEnter={commit}
          />
        )}
        {!readOnly && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${name}`}
            title={`Remove ${name}`}
            // Out of the way until its row is in use, where there is a
            // pointer that can hover; its place is always kept.
            className="text-muted-foreground pointer-fine:not-group-hover/row:not-group-focus-within/row:opacity-0"
            onClick={(event) => onRemove(event.currentTarget)}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {warning && (
        <p
          id={warningId}
          className="text-muted-foreground flex gap-1 px-2 py-0.5 text-xs"
        >
          <TriangleAlertIcon
            aria-hidden
            className="text-warning mt-0.5 size-3 shrink-0"
          />
          <span className="min-w-0 break-words">{warning}</span>
        </p>
      )}
      {error && <FieldError id={errorId}>{error}</FieldError>}
      {choiceError && <FieldError>{choiceError}</FieldError>}
    </dd>
  )
}

/** The name or path in a wikilink that the picker made. */
function nameIn(link: string): string {
  return link.replace(/^\[\[(.*?)(#.*)?\]\]$/, "$1")
}

/** A name and a value for a new property. */
function NewProperty({
  enterRef,
  out,
  focus,
  onTaken,
  taken,
  failed,
  links,
  typeOf,
  onAdd,
}: {
  /** Receives what adds the property as it is typed, if it has a name. */
  enterRef: RefObject<(() => void) | undefined>
  /** Whether it is left out while nothing is typed in it. */
  out: boolean
  /** Takes the focus it gets and loses. */
  focus: Pick<ComponentProps<"form">, "onFocus" | "onBlur">
  /** The name typed is one the note already has. */
  onTaken: (name: string) => void
  /** The names the note already has. */
  taken: readonly string[]
  /** The property last added, when it could not be saved. */
  failed?: { name: string; value: string; error: string }
  links?: PropertyLinks
  /** The type that the vault has for a key, if any. */
  typeOf: (key: string) => PropertyType | undefined
  /** `picked` is what the link picker put in the value. */
  onAdd: (name: string, value: string, picked: readonly string[]) => void
}) {
  const errorId = useId()
  const nameField = useRef<HTMLInputElement>(null)
  const [name, setName] = useState("")
  const [value, setValue] = useState("")
  const [caret, setCaret] = useState(0)
  const valueField = useRef<HTMLInputElement>(null)
  const [picked, setPicked] = useState<readonly string[]>([])
  const { typed } = usePickedLinks(
    links,
    name.trim(),
    valueField,
    (text, link) =>
      flushSync(() => {
        setPicked([...picked, link])
        setValue(text)
      }),
  )
  const type = typeOf(name.trim())
  const list = isList(name.trim(), undefined, type)
  const items = useMemo(
    () => (list ? listItems(value, [], picked) : undefined),
    [list, value, picked],
  )
  const [error, setError] = useState<string>()
  const [seen, setSeen] = useState(failed?.error)
  if (seen !== failed?.error) {
    setSeen(failed?.error)
    if (failed) {
      setName(failed.name)
      setValue(failed.value)
      setError(failed.error)
    }
  }

  const add = () => {
    const key = name.trim()
    if (!key && !value.trim()) return
    if (!key) return setError("Give the property a name.")
    if (taken.includes(key)) {
      onTaken(key)
      return setError(`This note already has “${key}”. Change it above.`)
    }
    // Picked before the property had a name: `parents` holds plain names.
    const names = (text: string) =>
      key === PARENTS
        ? picked.reduce((all, link) => all.replace(link, nameIn(link)), text)
        : text
    onAdd(key, names(value), picked.map(names))
    setPicked([])
    setName("")
    setValue("")
  }
  useLayoutEffect(() => {
    enterRef.current = add
    return () => {
      enterRef.current = undefined
    }
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (name.trim() || value.trim()) focusQuietly(nameField.current)
    add()
  }

  const undo = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return
    if (suggests(event.currentTarget)) return
    if (!name && !value) return
    event.preventDefault()
    setName("")
    setValue("")
    setPicked([])
    setError(undefined)
  }

  const valueControl = (
    <Input
      ref={valueField}
      aria-label="New property value"
      placeholder="Value"
      inputMode={type === "number" ? "decimal" : undefined}
      value={value}
      className={FIELD}
      onKeyDown={undo}
      onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
      onChange={(event) => {
        setValue(event.currentTarget.value)
        setCaret(event.currentTarget.selectionStart ?? 0)
        typed(event)
      }}
    />
  )

  return (
    <form
      className={ROW}
      hidden={out && !name && !value && !error}
      onSubmit={submit}
      {...focus}
    >
      <div className="min-w-0">
        <KeySuggestions
          value={name}
          taken={taken}
          onPick={(key) => {
            setName(key)
            setError(undefined)
          }}
        >
          <Input
            ref={nameField}
            aria-label="New property name"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            placeholder="Add property"
            value={name}
            // Its text starts where the names above do, past their icons.
            className={cn(FIELD, "pl-7.25")}
            onKeyDown={undo}
            onChange={(event) => {
              setName(event.currentTarget.value)
              setError(undefined)
            }}
          />
        </KeySuggestions>
        {error && <FieldError id={errorId}>{error}</FieldError>}
      </div>
      <div className="flex items-center gap-1 @xs:col-span-3">
        {type === "checkbox" ? (
          <Checkbox
            ref={valueField}
            aria-label="New property value"
            checked={value.trim() === "true"}
            onKeyDown={undo}
            onChange={(event) => setValue(String(event.currentTarget.checked))}
          />
        ) : name.trim() === ICON ? (
          <IconSuggestions value={value} typed onPick={setValue}>
            {valueControl}
          </IconSuggestions>
        ) : name.trim() === PARENTS ? (
          valueControl
        ) : (
          <ValueSuggestions
            name={name.trim()}
            value={value}
            typed
            items={items}
            caret={caret}
            onPick={(text, item, end) => {
              flushSync(() => {
                setPicked([...picked, item])
                setValue(text)
              })
              valueField.current?.setSelectionRange(end, end)
            }}
          >
            {valueControl}
          </ValueSuggestions>
        )}
        {(type === "date" || type === "datetime"
          ? value === "" || readIsoDate(value)
          : !type && !list && name.trim() !== ICON && readIsoDate(value)) && (
          <DatePicker
            name={name.trim() || "the new property"}
            value={value}
            field={valueField}
            onPick={setValue}
            onType={setValue}
          />
        )}
        <Button
          type="submit"
          variant="ghost"
          size="icon-sm"
          aria-label="Add property"
          title="Add property"
          className="text-muted-foreground"
        >
          <PlusIcon />
        </Button>
      </div>
    </form>
  )
}
