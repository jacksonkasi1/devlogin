import { send } from "./client"
import { readPageIdentity } from "./local-identity"
import type { Fill, LoginResult } from "./messages"

// Keep other sites' labels and usernames out of the host page's readable DOM.
export function privateIdentity(result: LoginResult) {
  const host = document.createElement("span")
  host.className = "fp-identity"
  const root = host.attachShadow({ mode: "closed" })
  const avatar = document.createElement("span")
  avatar.setAttribute("aria-hidden", "true")
  avatar.textContent = result.label.slice(0, 2).toUpperCase()
  avatar.style.cssText =
    "grid-row:1 / 4;align-self:center;display:grid;place-items:center;width:32px;height:32px;border-radius:8px;background:light-dark(#e8efff,#283856);color:light-dark(#22499c,#c1d5ff);font-size:12px;font-weight:600"
  root.append(avatar)
  host.style.gridTemplateColumns = "32px minmax(0, 1fr)"
  host.style.columnGap = "10px"
  const title = document.createElement("strong")
  const email = document.createElement("small")
  const source = document.createElement("small")
  title.textContent = result.label
  email.textContent = result.email
  source.textContent = "Other site · " + result.source
  for (const line of [title, email, source]) {
    line.style.cssText =
      "display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px"
    root.append(line)
  }
  title.style.fontSize = "13px"
  source.style.opacity = "0.8"
  return host
}

export async function selectLogin(
  result: Pick<LoginResult, "id"> | LoginResult,
  fill: (instruction: Fill) => Promise<unknown>
) {
  if ("source" in result && !result.local) {
    const destination = location.origin + location.pathname
    const identity = readPageIdentity()
    if (
      !window.confirm(
        `Use ${result.email} from ${result.source} on ${location.origin}?\n\nThis site will receive your password. Only continue if you trust it.`
      )
    )
      return false
    await fill(
      await send<Fill>({ type: "fill-once", result, destination, identity })
    )
  } else {
    await fill(await send<Fill>({ type: "suggest-fill", accountId: result.id }))
  }
  return true
}
