type Hints = {url: string | null; stored: string | null; remembered: string | null; boards: string[]}

// The project a freshly loaded screen opens: the one in the address, else the one this browser kept, else the
// one the engine remembers. A name without a project behind it is passed over, and the first project is the last resort.
export function startProject({url, stored, remembered, boards}: Hints): string {
 return [url, stored, remembered].find(name => name && boards.includes(name)) || boards[0] || ''
}
