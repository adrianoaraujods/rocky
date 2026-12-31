// The link picker of the window, over a vault that says its files late.
import type { Client, TreeNode, WorkspaceSettings } from "@rocky/client"
import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useRef } from "react"
import { afterEach, expect, it, vi } from "vitest"

import { LinkPickerDialog } from "./link-picker-dialog.tsx"
import { type PickerRequest, useLinkPicker } from "./use-link-picker.ts"

afterEach(cleanup)

const tree: TreeNode = {
  name: "",
  path: "",
  kind: "folder",
  children: ["Aside.typ", "Ideas.typ"].map((path) => ({
    name: path,
    path,
    kind: "note",
    children: [],
  })),
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function setup() {
  const files = deferred<TreeNode>()
  const writes = { subscribe: () => () => {} }
  const setNotice = vi.fn<(notice: string) => void>()
  let picker!: ReturnType<typeof useLinkPicker>
  function Host() {
    const client = useRef({
      tree: () => files.promise,
      readSettings: async () => ({}) as WorkspaceSettings,
      linkTarget: async (_from: string, path: string) => path,
    } as Partial<Client> as Client)
    picker = useLinkPicker(client, writes, setNotice)
    return (
      picker.picker && (
        <LinkPickerDialog
          open
          onOpenChange={() => picker.closePicker()}
          files={picker.picker.files}
          onPick={(path) => void picker.pickLink(path)}
          onPickAddress={
            picker.picker.request.pickAddress && picker.pickAddress
          }
          onReady={picker.pickerReady}
        />
      )
    )
  }
  render(<Host />)
  return {
    files,
    setNotice,
    picker: () => picker,
    user: userEvent.setup(),
    open: (request: PickerRequest) =>
      act(async () => picker.openPicker(request)),
  }
}

it("links to the match of an early Enter, or says why there are no files", async () => {
  for (const fails of [false, true]) {
    const { files, setNotice, user, open } = setup()
    const place = vi.fn<() => void>()
    const pick = vi.fn<PickerRequest["pick"]>(async () => place)
    await open({ pick })
    await user.keyboard("idea{Enter}")
    expect(pick).not.toHaveBeenCalled()
    if (fails) files.reject(new Error("offline"))
    else files.resolve(tree)
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(place).toHaveBeenCalledTimes(fails ? 0 : 1)
    expect(setNotice.mock.calls).toEqual(
      fails ? [["The vault's files could not be read: Error: offline"]] : [],
    )
    cleanup()
  }
})

it("does nothing once Escape came after that Enter", async () => {
  const { files, user, open } = setup()
  const pick = vi.fn<PickerRequest["pick"]>()
  await open({ pick })
  await user.keyboard("idea{Enter}{Escape}")
  await act(async () => files.resolve(tree))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(pick).not.toHaveBeenCalled()
})

it("puts no link in place when it was closed while the link was made", async () => {
  const { files, setNotice, user, open } = setup()
  const place = vi.fn<() => void>()
  const made = deferred<() => void>()
  files.resolve(tree)
  await open({ pick: () => made.promise })
  await user.keyboard("idea{Enter}{Escape}")
  await act(async () => made.resolve(place))
  expect(place).not.toHaveBeenCalled()
  expect(setNotice).not.toHaveBeenCalled()
})

it("moves through the files with keys that come all at once", async () => {
  for (const isListed of [true, false]) {
    const { files, picker } = setup()
    if (isListed) files.resolve(tree)
    let press!: (key: string) => void
    let picked: unknown
    await act(async () => {
      const { signal } = new AbortController()
      void picker()
        .pickFrameLink("Plan.csv", signal, (given) => (press = given))
        .then((link) => (picked = link))
    })
    expect(screen.queryAllByRole("listitem")).toHaveLength(isListed ? 2 : 0)
    act(() => ["ArrowDown", "Enter"].forEach((key) => press(key)))
    await act(async () => files.resolve(tree))
    await waitFor(() => expect(picked).toMatchObject({ path: "Ideas.typ" }))
    cleanup()
  }
})

it("takes the keys a page heard before it, and none once it is closed", async () => {
  const { files, picker, open } = setup()
  let press!: (key: string) => void
  let picked: unknown
  await act(async () => {
    const { signal } = new AbortController()
    void picker()
      .pickFrameLink("Plan.csv", signal, (given) => (press = given))
      .then((link) => (picked = link))
  })
  act(() => [..."idea", "Enter"].forEach((key) => press(key)))
  await act(async () => files.resolve(tree))
  await waitFor(() => expect(picked).toMatchObject({ path: "Ideas.typ" }))

  await open({ pick: async () => () => {} })
  act(() => press("a"))
  expect(screen.getByLabelText<HTMLInputElement>("Filter files").value).toBe("")
})

/** What a page is answered once `text` and Enter are typed in the picker. */
async function typed(text: string, addresses: boolean) {
  const { files, picker, user } = setup()
  files.resolve(tree)
  let picked: unknown
  await act(async () => {
    const { signal } = new AbortController()
    void picker()
      .pickFrameLink("Plan.csv", signal, undefined, { addresses })
      .then((link) => (picked = link))
  })
  await user.keyboard(`${text}{Enter}`)
  const isOpen = screen.queryByRole("dialog") !== null
  cleanup()
  return isOpen ? "nothing" : picked
}

it("answers a page that takes them with a web address that was typed", async () => {
  expect(await typed("https://example.com/a", true)).toEqual({
    address: "https://example.com/a",
  })
  expect(await typed("www.example.com", true)).toEqual({
    address: "https://www.example.com",
  })
  expect(await typed("ideas", true)).toMatchObject({ path: "Ideas.typ" })
  expect(await typed("javascript:alert(1)", true)).toBe("nothing")
  expect(await typed("https://example.com/a", false)).toBe("nothing")
})

it("offers only the files asked for", async () => {
  const { files, picker, open } = setup()
  await open({
    offers: (path) => /\.(png|svg)$/i.test(path),
    pick: async () => () => {},
  })
  files.resolve({
    ...tree,
    children: ["Ideas.typ", "Rome.PNG", "Costs.xlsx", "Rome.svg"].map(
      (path) => ({ name: path, path, kind: "file", children: [] }),
    ),
  })
  await waitFor(() =>
    expect(picker().picker?.files?.map(({ path }) => path)).toEqual([
      "Rome.PNG",
      "Rome.svg",
    ]),
  )
})
