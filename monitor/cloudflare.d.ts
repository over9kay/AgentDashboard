// Types the one Workers runtime import in monitor/worker.mjs with the official importable
// @cloudflare/workers-types definitions, without adding Workers globals.
declare module 'cloudflare:workers' {
 export const DurableObject: typeof import('@cloudflare/workers-types').CloudflareWorkersModule.DurableObject
}
