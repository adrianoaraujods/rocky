import { LanguageDescription } from "@codemirror/language"
import { languages } from "@codemirror/language-data"

/** Names people give a code block that CodeMirror has no language for. */
const ALIASES: Record<string, string> = {
  asm: "Gas",
  assembly: "Gas",
  riscv: "Gas",
  "c#": "csharp",
}

/** The language of a code block, by what follows its fence. */
export function languageOf(info: string): LanguageDescription | null {
  const name = /^[^\s{]+/.exec(info)?.[0]?.toLowerCase()
  if (!name) return null
  return LanguageDescription.matchLanguageName(
    languages,
    ALIASES[name] ?? name,
    false,
  )
}

/** Markdown with the code in its blocks highlighted, each by its language. */
export const markdownLanguage = LanguageDescription.of({
  name: "Markdown",
  extensions: ["md", "markdown", "mkd"],
  load: async () => {
    const { markdown } = await import("@codemirror/lang-markdown")
    return markdown({ codeLanguages: languageOf })
  },
})

/** The languages Rocky's editors highlight, by file name. */
export const codeLanguages = [markdownLanguage, ...languages]
