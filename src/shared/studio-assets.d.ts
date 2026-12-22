// The Studio bundle that `node studio-build.mjs --worker` writes to .state-cloud/orbit-bundle.js.
// This types orbit-worker.mjs before the first build. The generated module carries the same JSDoc types.
declare module '*/.state-cloud/orbit-bundle.js' {
 /** The built index.html, served at /orbit/app. */
 export const html: string
 /** Gzip then base64 encoded asset bodies keyed by public path, such as /orbit/assets/index-[hash].js. */
 export const assets: Record<string, string>
}
