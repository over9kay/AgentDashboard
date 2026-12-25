type Delivery = {mode?: string; check?: string}
/** Why browser tests do not run although they are switched on, or an empty text. */
export function browserHint({mode, check}: Delivery): string {
 if (mode === 'direct') return 'Direct automatic merging runs no browser tests. Choose another merge mode in Settings → General.'
 if (!check?.trim()) return 'They run after the project test command, and this project has none. Save one in Settings → General.'
 return ''
}
