// Types the one Workers runtime import in monitor/worker.mjs with the official importable
// @cloudflare/workers-types definitions, without adding Workers globals.
declare module 'cloudflare:workers' {
 import {CloudflareWorkersModule} from '@cloudflare/workers-types'
 export import DurableObject = CloudflareWorkersModule.DurableObject
}
