export interface CF {
 account: string
 tokenId: string
 request: (path: string, method?: string, body?: any, full?: boolean) => Promise<any>
}
export type Plan = {
 repo: string
 worker: string
 existing: boolean
 domain: string
 private: boolean
 build: string
 deploy: string
 root: string
 template: string
 autoRollback: boolean
 preview: boolean
 trigger?: string
 tag?: string
 url?: string
 previewDeploy?: string
 previewTag?: string
}
export type Release = {id: string; status: string; sha: string; at: string; duration?: number; url?: string; version?: string; branch?: string}
