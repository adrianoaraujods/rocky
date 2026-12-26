import { type ChildProcess, spawn } from "node:child_process"
import { EventEmitter, once } from "node:events"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import {
  createServer,
  type IncomingMessage,
  request as httpRequest,
} from "node:http"
import { type AddressInfo, connect } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { Page } from "@playwright/test"

import { expect, test as base } from "../../web/e2e/fixtures.ts"
import { password, port as sharedPort } from "./server.ts"

/** A server of the test's own, to stop and start again. */
type OwnServer = {
  url: string
  start(): Promise<void>
  stop(): Promise<void>
  read(path: string): string
  /** As another program does. */
  write(path: string, text: string): void
}

const test = base.extend<{ server: OwnServer }>({
  server: async ({ baseURL: _baseURL }, use) => {
    const home = mkdtempSync(join(tmpdir(), "rocky-reconnect-"))
    const vault = join(home, "Notes")
    mkdirSync(join(vault, ".rocky"), { recursive: true })
    // With settings, no profile is offered.
    writeFileSync(
      join(vault, ".rocky/settings.json"),
      JSON.stringify({ enabledPlugins: ["markdown"] }),
    )
    const port = sharedPort + 100
    const url = `http://localhost:${port}`
    let running: ChildProcess | undefined
    const server: OwnServer = {
      url,
      async start() {
        running = spawn(
          resolve(import.meta.dirname, "../../../target/debug/rocky-server"),
          [],
          {
            stdio: "inherit",
            env: {
              ...process.env,
              ROCKY_VAULT: vault,
              ROCKY_PASSWORD: password,
              ROCKY_ADDR: `127.0.0.1:${port}`,
              ROCKY_SECURE_COOKIE: "false",
            },
          },
        )
        await expect
          .poll(() =>
            fetch(`${url}/api/session`).then(
              ({ ok }) => ok,
              () => false,
            ),
          )
          .toBe(true)
      },
      async stop() {
        if (!running) return
        const gone = once(running, "exit")
        running.kill("SIGKILL")
        await gone
        running = undefined
      },
      read: (path) => readFileSync(join(vault, path), "utf8"),
      write: (path, text) => writeFileSync(join(vault, path), text),
    }
    await use(server)
    await server.stop()
    rmSync(home, { recursive: true, force: true })
  },
})

/**
 * A proxy in front of `server`, as users have one. It can keep a request to
 * itself for a while, for the server's answer to it to come late.
 */
async function slowProxy(server: OwnServer) {
  const { port } = new URL(server.url)
  let holding = ""
  const held = new EventEmitter<{ request: [forward: () => void] }>()
  const proxy = createServer((request, response) => {
    const forward = () => {
      const { method, url, headers } = request
      const onward = httpRequest(
        { host: "127.0.0.1", port, method, path: url, headers },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.rawHeaders)
          answer.pipe(response)
        },
      )
      onward.on("error", () => response.destroy())
      request.pipe(onward)
    }
    if (holding && request.url === holding) {
      holding = ""
      held.emit("request", forward)
    } else forward()
  })
  proxy.on("upgrade", (request: IncomingMessage, socket) => {
    const onward = connect(Number(port), "127.0.0.1", () => {
      const headers = Array.from(
        { length: request.rawHeaders.length / 2 },
        (_, index) =>
          `${request.rawHeaders[2 * index]}: ${request.rawHeaders[2 * index + 1]}\r\n`,
      )
      onward.write(`GET ${request.url} HTTP/1.1\r\n${headers.join("")}\r\n`)
      onward.pipe(socket).pipe(onward)
    })
    for (const [one, other] of [
      [onward, socket],
      [socket, onward],
    ] as const) {
      one.on("error", () => other.destroy())
      one.on("close", () => other.destroy())
    }
  })
  proxy.listen(0, "127.0.0.1")
  await once(proxy, "listening")
  return {
    url: `http://localhost:${(proxy.address() as AddressInfo).port}`,
    /** Keeps the next request for `path`; resolves with what sends it on. */
    async hold(path: string): Promise<() => void> {
      holding = path
      const [forward] = await once(held, "request")
      return forward
    },
    close() {
      proxy.close()
      proxy.closeAllConnections()
    },
  }
}

// The first compile loads the engine's WASM and fonts in a worker.
test.setTimeout(120_000)

const tree = (page: Page) => page.getByRole("navigation", { name: "Vault" })

async function signIn(page: Page) {
  await page.getByLabel("Password").fill(password)
  await page.getByRole("button", { name: "Sign in" }).click()
}

async function openHome(page: Page, server: OwnServer) {
  await page.goto(server.url)
  await signIn(page)
  await page.getByRole("button", { name: "Open server vault" }).click()
  await tree(page).getByRole("button", { name: "Home", exact: true }).click()
  await expect(page.locator(".cm-line", { hasText: "two" })).toBeVisible()
}

async function typeAtEnd(page: Page, text: string) {
  await page.locator(".cm-content").click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(text)
}

test("a server that starts again gets the edits made meanwhile, and shows its own", async ({
  page,
  server,
}) => {
  server.write("Home.md", "one\n\ntwo\n")
  await server.start()
  await openHome(page, server)

  await server.stop()
  await typeAtEnd(page, "typed meanwhile")
  await expect(page.getByText(/Could not save/)).toBeVisible()
  await expect(
    page.getByRole("status", { name: /^The server is unreachable/ }),
  ).toBeVisible()
  server.write("Home.md", "ONE\n\ntwo\n")
  server.write("New.md", "new\n")
  await server.start()

  // It does not know its sessions any more; the tab stays behind this.
  await expect(
    page.getByRole("heading", { name: "Sign in again" }),
  ).toBeVisible({ timeout: 40_000 })
  await signIn(page)

  await expect
    .poll(() => server.read("Home.md"))
    .toBe("ONE\n\ntwo\ntyped meanwhile")
  await expect(page.locator(".cm-line", { hasText: "ONE" })).toBeVisible()
  await expect(page.getByText(/Could not save/)).toHaveCount(0)
  await expect(
    tree(page).getByRole("button", { name: "New", exact: true }),
  ).toBeVisible()

  // Changes come by themselves again.
  server.write("Newer.md", "newer\n")
  await expect(
    tree(page).getByRole("button", { name: "Newer", exact: true }),
  ).toBeVisible()
})

test("a refusal from before signing in again, come late, does not end the new session", async ({
  page,
  server,
}) => {
  server.write("Home.md", "one\n\ntwo\n")
  await server.start()
  const proxy = await slowProxy(server)
  try {
    await openHome(page, { ...server, url: proxy.url })
    const save = proxy.hold("/api/vault/writeFile")
    await typeAtEnd(page, "typed before")
    const sendOn = await save

    await server.stop()
    server.write("Home.md", "ONE\n\ntwo\n")
    await server.start()
    await expect(
      page.getByRole("heading", { name: "Sign in again" }),
    ).toBeVisible({ timeout: 40_000 })
    await signIn(page)
    await expect(page.getByLabel("Password")).toHaveCount(0)

    // With the old session's cookie, which the server does not know any more.
    const refused = page.waitForResponse(
      (response) =>
        response.url().endsWith("/writeFile") && response.status() === 401,
    )
    sendOn()
    await refused

    await expect
      .poll(() => server.read("Home.md"))
      .toBe("ONE\n\ntwo\ntyped before")
    await expect(page.getByLabel("Password")).toHaveCount(0)
    await expect(page.getByText(/Could not save/)).toHaveCount(0)

    // A session that does end brings the screen back, with the edits kept.
    await page.context().clearCookies()
    // One key: the screen may come before a second.
    await typeAtEnd(page, "!")
    await expect(
      page.getByRole("heading", { name: "Sign in again" }),
    ).toBeVisible()
    await signIn(page)
    await expect
      .poll(() => server.read("Home.md"))
      .toBe("ONE\n\ntwo\ntyped before!")
  } finally {
    proxy.close()
  }
})

test("one can sign in again whatever was open", async ({ page, server }) => {
  server.write("Home.md", "one\n\ntwo\n")
  await server.start()
  await openHome(page, server)
  await page.getByRole("button", { name: "Workspace settings" }).click()
  await expect(
    page.getByRole("dialog", { name: "Workspace settings" }),
  ).toBeVisible()

  await server.stop()
  await server.start()
  await expect(
    page.getByRole("heading", { name: "Sign in again" }),
  ).toBeVisible({ timeout: 40_000 })
  // By hand: nothing may take the keyboard away from the field.
  await page.getByLabel("Password").click()
  await page.keyboard.type(password)
  await page.keyboard.press("Enter")

  await expect(page.getByLabel("Password")).toHaveCount(0)
  await expect(
    page.getByRole("dialog", { name: "Workspace settings" }),
  ).toBeVisible()
})

test("what another device saved while this one was offline is not undone", async ({
  page,
  context,
  request,
  server,
}) => {
  server.write("Home.md", "one\n\ntwo\n")
  await server.start()
  await openHome(page, server)
  await request.post(`${server.url}/api/session`, { data: { password } })

  await context.setOffline(true)
  await typeAtEnd(page, "typed offline")
  await expect(page.getByText(/Could not save/)).toBeVisible()
  await request.post(`${server.url}/api/vault/writeNote`, {
    data: { path: "Home.md", text: "ONE\n\ntwo\n" },
  })
  await context.setOffline(false)

  await expect
    .poll(() => server.read("Home.md"))
    .toBe("ONE\n\ntwo\ntyped offline")
  await expect(page.locator(".cm-line", { hasText: "ONE" })).toBeVisible()
})

test("the connection beats, and closes with the vault", async ({
  page,
  server,
}) => {
  server.write("Home.md", "one\n\ntwo\n")
  await server.start()
  const connected = page.waitForEvent("websocket")
  const opened = openHome(page, server)
  const socket = await connected
  const beat = await socket.waitForEvent("framereceived")
  expect(beat.payload).toBe("beat")
  await opened

  await page
    .getByRole("region", { name: "Ribbon" })
    .getByRole("button", { name: "Switch vault" })
    .click()
  await expect(
    page.getByRole("button", { name: "Open server vault" }),
  ).toBeVisible()
  await expect.poll(() => socket.isClosed()).toBe(true)
})
