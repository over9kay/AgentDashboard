// File names as Git prints them. A name with special characters comes in quotes, with escapes, and its bytes can be octal.

const ESCAPES: Record<string, string> = {a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v'}

/** The name as it is on disk. */
export function plainName(name: string): string {
 if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name
 // Every second part is the code of one escape. The bytes of a letter outside ASCII only make sense together.
 const parts = name.slice(1, -1).split(/\\([0-7]{3}|.)/)
 const bytes = parts.map((part, i) => {
  if (i % 2 === 0) return Buffer.from(part)
  return part.length === 3 ? Buffer.from([Number.parseInt(part, 8)]) : Buffer.from(ESCAPES[part] ?? part)
 })
 return Buffer.concat(bytes).toString('utf8')
}

/** The files of a run as Git listed them, one per line. */
export function changedFiles(files: string | undefined): string[] {
 return (files || '').split(/\r?\n/).filter(Boolean).map(plainName)
}
