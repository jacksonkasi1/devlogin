import { browser } from "wxt/browser"
import { matchProject, type Project } from "@workspace/shared"

export type PageIdentity = { title: string; application: string; site: string }
export type LocalBinding = {
  projectId: string
  origin: string
  identity: PageIdentity
}
export function localAddress(address: string) {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(
      new URL(address).hostname
    )
  } catch {
    return false
  }
}
// Only stable public identity hints; never form values, query strings, or passwords.
export function readPageIdentity(): PageIdentity {
  const clean = (value: string | null | undefined) =>
    (value ?? "").trim().replace(/\s+/g, " ").slice(0, 300)
  return {
    title: clean(document.title),
    application: clean(
      document
        .querySelector('meta[name="application-name"]')
        ?.getAttribute("content")
    ),
    site: clean(
      document
        .querySelector('meta[property="og:site_name"]')
        ?.getAttribute("content")
    ),
  }
}
export function sameIdentity(saved: PageIdentity, current: PageIdentity) {
  // A declared application name is more stable than a route-dependent title.
  if (!saved.title && !saved.application && !saved.site) return true
  const keys =
    saved.application || saved.site
      ? (["application", "site"] as const)
      : (["title"] as const)
  return (
    keys.some((key) => !!saved[key]) &&
    keys.every((key) => saved[key] === current[key])
  )
}
export async function tabIdentity(tabId: number): Promise<PageIdentity> {
  const [result] = await browser.scripting.executeScript({
    target: { tabId },
    func: readPageIdentity,
  })
  if (!result?.result)
    throw new Error("Enable Global Login on this site to identify it")
  return result.result
}
export async function matchPage(
  projects: Project[],
  address: string,
  tabId: number
) {
  if (!localAddress(address))
    return { project: matchProject(projects, address), identity: undefined }
  // Unknown sites have no project identity to verify. Avoid inspecting a tab
  // that may already be navigating after its login form was submitted.
  const eligible = projects.filter((project) =>
    matchProject([project], address)
  )
  if (!eligible.length) return { project: undefined, identity: undefined }
  const identity = await tabIdentity(tabId)
  const { localBindings = [] } =
    await browser.storage.local.get("localBindings")
  const bindings = (localBindings as LocalBinding[]).filter(
    (binding) =>
      binding.origin === new URL(address).origin &&
      eligible.some((p) => p.id === binding.projectId)
  )
  const matches = eligible.filter(
    (project) =>
      matchProject([project], address) &&
      bindings.some(
        (binding) =>
          binding.projectId === project.id &&
          binding.origin === new URL(address).origin &&
          sameIdentity(binding.identity, identity)
      )
  )
  if (bindings.length) {
    if (matches.length !== 1) return { project: undefined, identity }
    // A verified app can also use saved URLs from unbound folders manually.
    // Never include a project explicitly bound to another application.
    return {
      project: matches[0],
      identity,
      manualProjects: eligible.filter(
        (project) =>
          !bindings.some((binding) => binding.projectId === project.id)
      ),
    }
  }
  if (eligible.length === 1) return { project: eligible[0], identity }
  // Several projects share this port: recognise the running one by its declared name.
  const declared = [identity.application, identity.site, identity.title]
    .join(" ")
    .toLowerCase()
  const named = eligible.filter(
    (project) =>
      project.name.trim().length > 2 &&
      declared.includes(project.name.trim().toLowerCase())
  )
  // A title hint can rank a project, but it must not hide other saved URLs.
  // Only manual selection can use these alternatives on an unbound port.
  return {
    project: named.length === 1 ? named[0] : undefined,
    identity,
    manualProjects: eligible,
  }
}
export function canSelectProject(
  match: Awaited<ReturnType<typeof matchPage>>,
  projectId: string
) {
  return (
    match.project?.id === projectId ||
    !!match.manualProjects?.some((project) => project.id === projectId)
  )
}
export async function bindLocalProject(
  project: Project,
  address: string,
  tabId: number
) {
  if (!localAddress(address) || !matchProject([project], address))
    throw new Error("Choose a project with this localhost URL")
  const identity = await tabIdentity(tabId)
  if (!identity.title && !identity.application && !identity.site)
    throw new Error(
      "Add a page title or application-name meta tag before identifying this project"
    )
  const { localBindings = [] } =
    await browser.storage.local.get("localBindings")
  const bindings = localBindings as LocalBinding[]
  await browser.storage.local.set({
    localBindings: [
      ...bindings.filter(
        (item) =>
          !(
            item.origin === new URL(address).origin &&
            (item.projectId === project.id ||
              sameIdentity(item.identity, identity))
          )
      ),
      { projectId: project.id, origin: new URL(address).origin, identity },
    ],
  })
  return identity
}
