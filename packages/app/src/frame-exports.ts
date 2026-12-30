import type { FramePageFiles } from "./plugin-frame.tsx"
import { buildFrameDocument } from "./plugin-frame.tsx"
import { FRAME_PROTOCOL } from "./frame-api.ts"
import { keptAnswers, sizeOf } from "./kept-answers.ts"

/**
 * Asks a page for something, which it is not asked for again while the answer is
 * kept. What is no longer `wanted` when its turn comes is not asked, and fails.
 */
export type AskFrame<Question, Answer> = (
  question: Question,
  wanted?: () => boolean,
) => Promise<Answer>

export type FrameExportsOptions<Question, Answer> = {
  pageFiles: () => Promise<FramePageFiles>
  /**
   * What the page is asked for, and the first part of the messages about it: it
   * says `picture.exports` once it is ready, and answers each `picture.export`
   * with `picture.exported`.
   */
  topic: "picture" | "table"
  /** The same for questions with the same answer, and short: it is kept. */
  keyOf(question: Question): string
  /** What the page is told of a question. */
  tell(question: Question): object
  /** Reads what the page answered; undefined when it is no answer. */
  read(data: Record<string, unknown>): Answer | undefined
}

/** How long the page is kept for another question. */
const IDLE_MS = 30_000
/** A page that does not answer by now is given up. */
const TIMEOUT_MS = 30_000

type Request<Question, Answer> = {
  key: string
  /** Gone once it was asked: it may be a large file. */
  question?: Question
  /** Whether each of those who asked for it still wants it. */
  wanted: (() => boolean)[]
  resolve: (answer: Answer) => void
  reject: (cause: Error) => void
}

/**
 * Asks a plugin's page for what it can make of a file, such as a picture: a
 * sandboxed frame out of sight (ADR-0029), opened for the first question and
 * removed once none has come for a while. All questions share the one page.
 * Nothing it runs reaches the app, the vault or the network.
 */
export function frameExports<Question, Answer>({
  pageFiles,
  topic,
  keyOf,
  tell,
  read,
}: FrameExportsOptions<Question, Answer>): AskFrame<Question, Answer> {
  type Asked = Request<Question, Answer>
  // So that a preview drawn again shows them at once.
  const kept = keptAnswers<{ answer: Promise<Answer>; request: Asked }>()
  // One is asked at a time, so that a slow one is known, and fails alone.
  const queue: Asked[] = []
  let asking: { id: string; request: Asked } | undefined
  let next = 0
  let frame: HTMLIFrameElement | undefined
  let serving = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const close = () => {
    clearTimeout(timer)
    window.removeEventListener("message", onMessage)
    frame?.remove()
    frame = undefined
    serving = false
  }

  const giveUp = (cause: Error) => {
    const failed = asking?.request ?? queue.shift()
    asking = undefined
    close()
    failed?.reject(cause)
    askNext()
  }

  const forget = (request: Asked) => {
    if (kept.get(request.key)?.request === request) kept.delete(request.key)
  }

  /** Lets go of those that nobody waits for: a note scrolled past them. */
  const dropUnwanted = () => {
    for (const request of queue.splice(0))
      if (request.wanted.some((wanted) => wanted())) queue.push(request)
      else {
        // At once: whoever asks from now on is not to be given this failure.
        forget(request)
        request.reject(new Error(`The ${topic} is no longer wanted.`))
      }
  }

  /** Asks the next one, of a page that is opened when there is none. */
  function askNext() {
    if (asking) return
    clearTimeout(timer)
    dropUnwanted()
    if (queue.length === 0) {
      timer = setTimeout(close, IDLE_MS)
      return
    }
    timer = setTimeout(
      () => giveUp(new Error("The page that draws it did not answer.")),
      TIMEOUT_MS,
    )
    if (!frame) void open().catch(giveUp)
    const request = serving ? queue.shift() : undefined
    if (!request) return
    const { question } = request
    delete request.question
    asking = { id: String(++next), request }
    frame?.contentWindow?.postMessage(
      {
        rocky: FRAME_PROTOCOL,
        event: `${topic}.export`,
        requestId: asking.id,
        ...tell(question as Question),
      },
      "*",
    )
  }

  function onMessage({ source, data }: MessageEvent) {
    if (!frame || source !== frame.contentWindow) return
    if (data?.rocky !== FRAME_PROTOCOL) return
    if (data.event === "ready")
      frame.contentWindow?.postMessage(
        {
          rocky: FRAME_PROTOCOL,
          event: "init",
          context: { kind: "export" },
          theme: "light",
        },
        "*",
      )
    else if (data.event === `${topic}.exports`) {
      serving = true
      askNext()
    } else if (
      data.event === `${topic}.exported` &&
      asking?.id === data.requestId
    ) {
      const request = asking?.request
      asking = undefined
      const answer = read(data)
      if (answer === undefined) request?.reject(new Error(String(data.error)))
      else request?.resolve(answer)
      askNext()
    }
  }

  async function open() {
    const element = document.createElement("iframe")
    frame = element
    element.setAttribute("sandbox", "allow-scripts")
    element.referrerPolicy = "no-referrer"
    element.setAttribute("aria-hidden", "true")
    element.tabIndex = -1
    element.style.cssText =
      "position:fixed;inset:0 auto auto 0;width:800px;height:600px;border:0;visibility:hidden"
    window.addEventListener("message", onMessage)
    const files = await pageFiles()
    const html = await buildFrameDocument({
      entry: "index.html",
      permissions: [],
      read: async (path) => files[path] ?? null,
      builtIn: true,
    })
    if (frame !== element) return
    element.srcdoc = html
    document.body.append(element)
  }

  return (question, wanted = () => true) => {
    const key = keyOf(question)
    const known = kept.get(key)
    if (known) {
      known.request.wanted.push(wanted)
      return known.answer
    }
    const request: Asked = {
      key,
      question,
      wanted: [wanted],
      resolve: () => {},
      reject: () => {},
    }
    const answer = new Promise<Answer>((resolve, reject) => {
      Object.assign(request, { resolve, reject })
    })
    // Counted once it is there: until then it is only being asked for.
    kept.set(key, { answer, request }, 0)
    answer.then(
      (made) => {
        if (kept.get(key)?.request === request) kept.resize(key, sizeOf(made))
      },
      // A failure may pass.
      () => forget(request),
    )
    queue.push(request)
    askNext()
    return answer
  }
}
