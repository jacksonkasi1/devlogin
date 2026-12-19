import type { Account, Sync } from "@workspace/shared"
import { accountWebsites, websiteMatches } from "@workspace/shared"
import type { LoginResult } from "./messages"

export function searchLogins(
  data: Sync,
  current: Account[],
  address: string,
  input: string
) {
  const query = input.trim().toLowerCase()
  if (!query) return []
  const folders = new Map(data.projects.map((p) => [p.id, p]))
  const local = new Set(current.map((item) => item.id))
  const results: LoginResult[] = []
  for (const account of data.accounts) {
    if (account.login_type !== "password") continue
    const folder = folders.get(account.project_id)
    if (!folder) continue
    const sites = accountWebsites(account, folder)
    // A conflicting local binding must not become a one-time override.
    if (
      !local.has(account.id) &&
      sites.some((site) => websiteMatches(site, address))
    )
      continue
    const { id, label, email } = account
    const source = sites.length ? new URL(sites[0]!.url).host : folder.name
    const terms = [
      label,
      email,
      folder.name,
      ...(folder.tags ?? []),
      ...(account.tags ?? []),
      ...sites.flatMap((site) => [site.url, new URL(site.url).host]),
    ].map((s) => s.toLowerCase())
    const rank = terms.includes(query)
      ? 3
      : terms.some((s) => s.startsWith(query))
        ? 2
        : query
              .split(/\s+/)
              .every((word) => terms.some((s) => s.includes(word)))
          ? 1
          : 0
    if (rank)
      results.push({ id, label, email, source, local: local.has(id), rank })
  }
  return results.sort(
    (a, b) =>
      b.rank - a.rank ||
      Number(b.local) - Number(a.local) ||
      a.label.localeCompare(b.label)
  )
}
