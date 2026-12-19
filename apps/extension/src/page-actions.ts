import { searchLogins } from "./login-search"
import { openTools } from "./tools-window"
import { browser, type Browser } from "wxt/browser"
import {
  accountWebsites,
  websiteMatches,
  accountProject,
  siteProjects,
  normalizeWebsite,
  submissionSchema,
  type Account,
  type Project,
  type Sync,
} from "@workspace/shared"
import {
  canSelectProject,
  matchPage,
  localAddress,
  sameIdentity,
  tabIdentity,
} from "./local-identity"
import { forbidden } from "./site-permissions"
import { readUiSettings } from "./ui-settings"
import type { Fill, Message, PageContext, Pending } from "./messages"

type Candidate = Pending & { password: string; tabId: number; origin: string }
export function pageActions(deps: {
  sync: (force?: boolean) => Promise<Sync>
  api: <T>(path: string, options?: RequestInit) => Promise<T>
  configuration: () => Promise<{ origin: string }>
  invalidate: (notify?: boolean) => void
  reserve: (
    tabId: number,
    projectId: string,
    automatic: boolean
  ) => Promise<void>
}) {
  // Secrets live only in service-worker memory, expire in two minutes, and are
  // lost on a service-worker restart. No form values go into extension storage.
  const candidates = new Map<number, Candidate>()
  const saving = new Set<number>()
  const prune = () => {
    for (const [id, value] of candidates)
      if (value.expires < Date.now()) candidates.delete(id)
  }
  setInterval(prune, 15_000)
  browser.tabs.onRemoved.addListener((id) => candidates.delete(id))
  // Content scripts now run on every tab; cache the profile so tabs do not each poll it.
  let meCache: { at: number; value: Me } | null = null
  type Me = { is_admin: boolean; can_edit: boolean; approved: boolean }
  async function profile(fresh: boolean) {
    if (!fresh && meCache && Date.now() - meCache.at < 60_000)
      return meCache.value
    const value = await deps.api<Me>("/api/me")
    meCache = { at: Date.now(), value }
    return value
  }
  async function page(
    sender: Browser.runtime.MessageSender,
    action: Message["type"]
  ): Promise<PageContext> {
    if (sender.frameId !== 0 || !sender.tab?.id || !sender.url)
      throw new Error("Unsupported page")
    const { origin } = await deps.configuration()
    const { excluded = [] } = await browser.storage.local.get("excluded")
    if (forbidden(sender.url, origin, excluded as string[]))
      throw new Error("Global Login is disabled on this website")
    if (
      !(await browser.permissions.contains({
        origins: [new URL(sender.url).origin + "/*"],
      }))
    )
      throw new Error("Enable Global Login on this site first")
    const manual = [
      "page",
      "suggest-fill",
      "search-logins",
      "fill-once",
    ].includes(action)
    const filling = action === "suggest-fill" || action === "fill-once"
    const freshProfile =
      filling || ["observe", "confirm", "pending"].includes(action)
    const local = localAddress(sender.url)
    const data = await deps.sync(
      filling || (local && action !== "search-logins")
    )
    const matched = await matchPage(
      siteProjects(data, sender.url),
      sender.url,
      sender.tab.id
    )
    const project =
      matched.project ??
      (manual ? matched.manualProjects?.[0] : undefined) ??
      null
    const folders = new Map(data.projects.map((folder) => [folder.id, folder]))
    const me = await profile(freshProfile)
    if (!me.approved) {
      candidates.delete(sender.tab.id)
      meCache = null
      deps.invalidate()
      throw new Error("Administrator approval is required")
    }
    return {
      backend: origin,
      settings: await readUiSettings(),
      project,
      accounts: project
        ? data.accounts.filter(
            (a) =>
              (!local ||
                (manual
                  ? canSelectProject(matched, a.project_id)
                  : a.project_id === project.id)) &&
              accountWebsites(a, folders.get(a.project_id)).some((site) =>
                websiteMatches(site, sender.url!)
              )
          )
        : [],
      admin: me.is_admin || me.can_edit,
    }
  }
  async function instruction(
    account: Account,
    project: Project
  ): Promise<Fill> {
    const password =
      account.login_type === "password"
        ? (
            await deps.api<{ password: string }>(
              `/api/accounts/${account.id}/password`,
              { method: "POST", body: "{}" }
            )
          ).password
        : ""
    return { type: "fill", account, project, password, submit: false }
  }
  async function handle(
    message: Message,
    sender: Browser.runtime.MessageSender
  ) {
    prune()
    const context = await page(sender, message.type)
    const tabId = sender.tab!.id!
    switch (message.type) {
      case "page":
        return context
      case "open-profiles":
        await openTools("choose-profile", tabId, sender.url)
        return null
      case "manage":
        await browser.tabs.create({ url: (await deps.configuration()).origin })
        return null
      case "search-logins":
        return searchLogins(
          await deps.sync(),
          context.accounts,
          sender.url!,
          message.query
        )
      case "fill-once": {
        const data = await deps.sync()
        const account = data.accounts.find((a) => a.id === message.result.id)
        const folder = data.projects.find((p) => p.id === account?.project_id)
        const address = new URL(sender.url!)
        const destination = address.origin + address.pathname
        const sites = account && folder ? accountWebsites(account, folder) : []
        const source = sites.length ? new URL(sites[0]!.url).host : folder?.name
        if (
          !account ||
          !folder ||
          account.login_type !== "password" ||
          source !== message.result.source ||
          sites.some((site) => websiteMatches(site, sender.url!)) ||
          account.email !== message.result.email ||
          account.label !== message.result.label ||
          destination !== message.destination
        )
          throw new Error("Login or destination changed. Search again.")
        const tab = await browser.tabs.get(tabId)
        if (!tab.active || tab.url !== sender.url)
          throw new Error("Return to the original tab and try again.")
        const identity = await tabIdentity(tabId)
        if (!sameIdentity(message.identity, identity))
          throw new Error("Page changed. Search again.")
        // Use the destination's form settings without changing the saved login.
        const target = {
          ...folder,
          urls: [address.origin],
          login_path: "",
          selectors: context.project?.selectors ?? {
            email: "",
            password: "",
            submit: "",
            google: "",
          },
        }
        const fill = await instruction(account, target)
        fill.destination = destination
        fill.identity = identity
        fill.submit = context.settings.submitAfterFill
        fill.submitIfValid = true
        if (fill.submit) await deps.reserve(tabId, folder.id, false)
        if (context.admin) {
          fill.pendingId = crypto.randomUUID()
          candidates.set(tabId, {
            id: fill.pendingId,
            tabId,
            kind: "login",
            addWebsite: true,
            project: folder,
            projects: data.projects,
            matches: [account],
            origin: address.origin,
            website: destination,
            email: account.email,
            password: fill.password,
            expires: Date.now() + 120_000,
          })
        }
        return fill
      }
      case "suggest-fill": {
        const account = context.accounts.find((a) => a.id === message.accountId)
        if (!account || !context.project)
          throw new Error("Account does not match this website")
        const matched = await matchPage(
          siteProjects(await deps.sync(), sender.url),
          sender.url!,
          tabId
        )
        if (
          localAddress(sender.url!) &&
          !canSelectProject(matched, account.project_id)
        )
          throw new Error(
            "Project identity changed. Focus the login field again."
          )
        const folder = (await deps.sync()).projects.find(
          (p) => p.id === account.project_id
        )
        if (!folder) throw new Error("Project no longer exists")
        const fill = await instruction(
          account,
          accountProject(folder, account, sender.url)
        )
        fill.identity = matched.identity
        fill.submit = context.settings.submitAfterFill
        fill.submitIfValid = true
        if (fill.submit) await deps.reserve(tabId, account.project_id, false)
        return fill
      }
      case "observe": {
        if (!context.admin || saving.has(tabId)) return null
        const input = submissionSchema.parse(message)
        const passwordAccounts = context.accounts.filter(
          (a) => a.login_type === "password"
        )
        const matches = input.email
          ? passwordAccounts.filter(
              (a) => a.email.toLowerCase() === input.email.toLowerCase()
            )
          : input.kind === "change"
            ? passwordAccounts
            : []
        if (!input.email && !matches.length) return null
        if (matches.length === 1) {
          const saved = await instruction(matches[0]!, context.project!)
          if (saved.password === input.password) return null
        }
        const current = candidates.get(tabId)
        if (
          current &&
          current.password === input.password &&
          current.email === input.email
        )
          return null
        const candidate: Candidate = {
          id: crypto.randomUUID(),
          project: context.project,
          projects: (await deps.sync()).projects,
          website: sender.url!,
          email: input.email,
          matches,
          kind: input.kind,
          expires: Date.now() + 120_000,
          password: input.password,
          tabId,
          origin: new URL(sender.url!).origin,
        }
        candidates.set(tabId, candidate)
        return { id: candidate.id }
      }
      case "pending": {
        const candidate = candidates.get(tabId)
        if (
          !candidate ||
          candidate.origin !== new URL(sender.url!).origin ||
          !context.admin
        )
          return null
        const {
          password: _password,
          tabId: _tab,
          origin: _origin,
          ...metadata
        } = candidate
        return metadata
      }
      case "dismiss":
        if (candidates.get(tabId)?.id === message.id) candidates.delete(tabId)
        return null
      case "confirm": {
        if (saving.has(tabId)) throw new Error("Save already in progress")
        saving.add(tabId)
        try {
          const candidate = candidates.get(tabId)
          if (
            !context.admin ||
            !candidate ||
            candidate.id !== message.id ||
            candidate.origin !== new URL(sender.url!).origin
          )
            throw new Error("Confirmation expired. Submit the form again.")
          if (candidate.addWebsite && message.mode === "update") {
            const data = await deps.sync(true)
            const account = data.accounts.find(
              (a) => a.id === candidate.matches[0]?.id
            )
            const folder = data.projects.find(
              (p) => p.id === account?.project_id
            )
            if (
              !account ||
              !folder ||
              account.id !== message.accountId ||
              account.email !== candidate.email ||
              account.login_type !== "password"
            )
              throw new Error("Saved login changed. Search again.")
            const sites = accountWebsites(account, folder)
            if (
              !sites.some((site) => websiteMatches(site, candidate.website))
            ) {
              await deps.api(`/api/accounts/${account.id}`, {
                method: "PUT",
                body: JSON.stringify({
                  ...account,
                  websites: [
                    ...sites,
                    { url: normalizeWebsite(candidate.origin) },
                  ],
                }),
              })
            }
            candidates.delete(tabId)
            deps.invalidate(true)
            return null
          }
          if (
            !candidate.addWebsite &&
            candidate.project?.id !== context.project?.id
          )
            throw new Error("Project changed. Submit the form again.")
          let project =
            message.projectId === null
              ? null
              : message.projectId
                ? ((await deps.sync(true)).projects.find(
                    (p) => p.id === message.projectId
                  ) ?? null)
                : context.project
          if (message.projectId && !project)
            throw new Error("Project no longer exists")
          if (!project) {
            project = await deps.api<Project>("/api/projects", {
              method: "POST",
              body: JSON.stringify({
                name:
                  message.projectName?.trim() ||
                  new URL(candidate.website).host,
              }),
            })
            candidate.project = project
          }
          const account =
            candidate.matches.length && message.mode !== "new"
              ? context.accounts.find(
                  (a) =>
                    a.id === message.accountId &&
                    candidate.matches.some((m) => m.id === a.id)
                )
              : undefined
          if (candidate.matches.length && message.mode !== "new" && !account)
            throw new Error("Choose the account to update")
          const body = account
            ? { ...account, password: candidate.password }
            : {
                project_id: project.id,
                label: message.label?.trim() || candidate.email,
                email: candidate.email,
                password: candidate.password,
                environment: "",
                websites: [{ url: normalizeWebsite(candidate.origin) }],
                login_type: "password",
                is_default: false,
              }
          await deps.api(
            account ? `/api/accounts/${account.id}` : "/api/accounts",
            { method: account ? "PUT" : "POST", body: JSON.stringify(body) }
          )
          candidates.delete(tabId)
          deps.invalidate(true)
          return null
        } finally {
          saving.delete(tabId)
        }
      }
      default:
        throw new Error("Unsupported page action")
    }
  }
  return {
    handle,
    clear() {
      meCache = null
      candidates.clear()
    },
  }
}
