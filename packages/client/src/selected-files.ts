/** A file explicitly selected by the user, identified by a session handle. */
export type SelectedFile = { id: string; name: string }

export interface SelectedFilesHost {
  pick(): Promise<SelectedFile | null>
  read(id: string): Promise<Uint8Array>
  write(id: string, bytes: Uint8Array): Promise<void>
  open(id: string): Promise<void>
  /**
   * Asks where to save a new file, offering `name`, and writes it there; false
   * when the user cancels. Undefined where the shell cannot.
   */
  saveAs?(name: string, bytes: Uint8Array): Promise<boolean>
}
