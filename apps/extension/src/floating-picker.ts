import brandSvg from "../../web/public/favicon.svg?raw"
import { send } from "./client"
import { privateIdentity, selectLogin } from "./search-selection"
import type { Fill, LoginResult } from "./messages"
import type { Account } from "@workspace/shared"

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text = ""
) {
  const el = document.createElement(tag)
  el.className = cls
  el.textContent = text
  return el
}

type Choice = Account | LoginResult
function identity(account: Choice) {
  if ("source" in account && !account.local) return [privateIdentity(account)]
  const avatar = element(
    "span",
    "fp-avatar",
    account.label.slice(0, 2).toUpperCase()
  )
  avatar.setAttribute("aria-hidden", "true")
  const text = element("span", "fp-identity")
  text.append(
    element("strong", "", account.label),
    element("small", "", account.email)
  )
  return [avatar, text]
}

export function floatingPicker(
  accounts: Account[],
  submit: boolean,
  fill: (instruction: Fill) => Promise<unknown>,
  dismiss: () => void
) {
  const box = element("section", "surface floating-login")
  box.setAttribute("aria-label", "Global Login saved sign-in")
  const action = submit ? "Sign in" : "Fill login"
  const bar = element("div", "fp-bar")
  const primary = element("button", "fp-action", action)
  const other = element("button", "fp-other", "Other logins")
  const close = () => {
    const button = element("button", "fp-close", "×")
    button.setAttribute("aria-label", "Dismiss floating login")
    button.onclick = dismiss
    return button
  }
  const error = element("small", "fp-error")
  error.setAttribute("role", "status")
  let busy = false
  async function use(account: Choice, event: Event) {
    if (!event.isTrusted || busy || !box.isConnected) return
    busy = true
    try {
      if (await selectLogin(account, fill)) dismiss()
    } catch (failure) {
      error.textContent =
        failure instanceof Error
          ? failure.message
          : "Could not fill this login. Try again."
    } finally {
      busy = false
    }
  }
  const first = accounts[0]
  if (first) {
    other.textContent =
      accounts.length > 1
        ? `Other logins (${accounts.length - 1})`
        : "Other logins"
    primary.onclick = (e) => void use(first, e)
    bar.append(...identity(first), primary, close())
  } else {
    primary.textContent = "Search saved logins"
    primary.onclick = () => expand()
    bar.append(primary, close())
    box.classList.add("fp-search-only")
  }
  function compact() {
    box.classList.remove("fp-expanded")
    box.replaceChildren(bar)
    if (first) box.append(other)
    box.append(error)
    other.setAttribute("aria-expanded", "false")
  }
  function expand(initial = "") {
    box.classList.add("fp-expanded")
    other.setAttribute("aria-expanded", "true")
    const header = element("div", "fp-searchbar")
    const mark = element("img", "fp-mark")
    mark.src = "data:image/svg+xml," + encodeURIComponent(brandSvg)
    mark.alt = ""
    mark.setAttribute("aria-hidden", "true")
    const search = element("input", "fp-search")
    search.placeholder = "Search all logins, emails or websites…"
    search.value = initial
    search.setAttribute("aria-label", "Find a saved login")
    search.autocomplete = "off"
    search.spellcheck = false
    search.setAttribute("role", "combobox")
    search.setAttribute("aria-expanded", "true")
    search.setAttribute("aria-controls", "fp-results")
    header.append(mark, search, close())
    const list = element("div", "fp-list")
    list.id = "fp-results"
    list.setAttribute("role", "listbox")
    list.setAttribute("aria-label", "Matching logins")
    const footer = element(
      "small",
      "fp-footer",
      "↵  " + action + "　 ↑ ↓  Select login"
    )
    box.replaceChildren(header, list, footer, error)
    let results: Choice[] = accounts
    let active = 0
    function highlight(index: number) {
      active = index
      Array.from(list.children).forEach((el, i) =>
        el.setAttribute("aria-selected", String(i === index))
      )
      const row = list.children[index]
      if (row) {
        search.setAttribute("aria-activedescendant", row.id)
        row.scrollIntoView({ block: "nearest" })
      } else search.removeAttribute("aria-activedescendant")
    }
    let version = 0
    async function render() {
      const current = ++version
      const query = search.value.trim()
      results = []
      error.textContent = ""
      try {
        const next = query
          ? await send<LoginResult[]>({ type: "search-logins", query })
          : accounts
        if (current !== version || !box.contains(search)) return
        results = next
      } catch {
        if (current !== version) return
        error.textContent = "Could not search saved logins."
      }
      list.replaceChildren()
      results.forEach((a, i) => {
        const row = element("button", "fp-row")
        row.type = "button"
        row.tabIndex = -1
        row.id = "fp-option-" + i
        row.setAttribute("role", "option")
        const key = element("span", "fp-key")
        key.setAttribute("aria-hidden", "true")
        row.append(...identity(a), key)
        row.onpointermove = () => {
          if (active !== i) highlight(i)
        }
        row.onpointerdown = (e) => e.preventDefault()
        row.onclick = (e) => {
          if (current === version) void use(a, e)
        }
        list.append(row)
      })
      if (!results.length && !error.textContent)
        list.append(
          element(
            "p",
            "fp-empty",
            query ? "No matching logins" : "Type to search all saved logins"
          )
        )
      highlight(results.length ? 0 : -1)
    }
    search.oninput = (event) => {
      if (event.isTrusted) void render()
    }
    search.onkeydown = (e) => {
      if (e.isComposing) return
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        compact()
        const trigger = first ? other : primary
        trigger.focus()
        return
      }
      if (!results.length) return
      if (e.key === "Enter") {
        e.preventDefault()
        e.stopPropagation()
        void use(results[active]!, e)
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        e.stopPropagation()
        highlight(
          (active + (e.key === "ArrowDown" ? 1 : -1) + results.length) %
            results.length
        )
      }
    }
    void render()
    search.focus({ preventScroll: true })
  }
  other.onclick = () => expand()
  compact()
  return { box, expand }
}
