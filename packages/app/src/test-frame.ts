import { vi } from "vitest"

/**
 * The port a plugin's page hands over with `ready`: what the page `heard`
 * through it, and how it makes a `call`. Not a real one: jsdom has none, and
 * Node's would hand over byte arrays that are not jsdom's.
 */
export function framePort() {
  const heard = vi.fn<(message: unknown) => void>()
  let listener: ((event: MessageEvent) => void) | undefined
  const port = {
    addEventListener: (
      _type: "message",
      added: (event: MessageEvent) => void,
    ) => {
      listener = added
    },
    start: () => {},
    postMessage: heard,
    close: () => {},
  }
  return {
    port: port as unknown as MessagePort,
    heard,
    call: (data: unknown) => listener?.(new MessageEvent("message", { data })),
  }
}
