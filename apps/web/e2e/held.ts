// Holds back what a dialog waits for, so that keys come before it.
import type { Page } from "@playwright/test"

type Holding = Window & { letGo?: () => void }

/**
 * Runs `act` before the page draws its next frame, as when a quick typist
 * presses the keys.
 */
export async function beforeNextFrame(page: Page, act: () => Promise<void>) {
  await page.evaluate(() => {
    const held: FrameRequestCallback[] = []
    const own = window.requestAnimationFrame
    window.requestAnimationFrame = (callback) => -held.push(callback)
    ;(window as Holding).letGo = () => {
      window.requestAnimationFrame = own
      for (const callback of held) own(callback)
    }
  })
  await act()
  await page.evaluate(() => (window as Holding).letGo?.())
}

/**
 * Keeps the vault from saying what files it has, from now until the function
 * this returns is called.
 */
export async function holdFileList(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    const lists = ["tree", "listNotes"]
    const held: (() => void)[] = []
    let isHeld = true
    const hold = (method: string | undefined, ask: () => void) => {
      if (isHeld && method && lists.includes(method)) held.push(ask)
      else ask()
    }
    // The browser's vault answers from a worker, the server's over HTTP.
    for (const { prototype } of [Worker, MessagePort]) {
      const post = prototype.postMessage as (...args: unknown[]) => void
      prototype.postMessage = function (this: unknown, ...args: unknown[]) {
        const { method } = (args[0] ?? {}) as { method?: string }
        hold(method, () => post.apply(this, args))
      }
    }
    const own = window.fetch
    window.fetch = (input, init) =>
      new Promise((resolve, reject) => {
        const url = input instanceof Request ? input.url : String(input)
        hold(url.split("/").at(-1), () => {
          own(input, init).then(resolve, reject)
        })
      })
    ;(window as Holding).letGo = () => {
      isHeld = false
      for (const ask of held) ask()
    }
  })
  return () => page.evaluate(() => (window as Holding).letGo?.())
}
