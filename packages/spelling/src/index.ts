/**
 * `@rocky/spelling`: checks the spelling of notes with Hunspell dictionaries
 * (ADR-0044). The shells get one that runs in a Web Worker from
 * `@rocky/spelling/web`.
 */
export { createSpelling, type LanguageState, type Spelling } from "./client.ts"
