// Single source of truth for every brand-derived name. A product rename edits
// product-identity.json only; runtime code imports these constants instead of
// hardcoding literals.
// Legacy `orca`/`ORCA_*` compatibility names are intentionally NOT derived here.
import identity from './product-identity.json'

export const PRODUCT_IDENTITY = identity
export const PRODUCT_PUBLIC_LINKS: Readonly<
  Record<'website' | 'source' | 'social', string | null>
> = identity.publicLinks

/** Human-facing product name, e.g. window titles, app bundle names. */
export const PRODUCT_NAME: string = identity.name
/** Base reverse-DNS bundle / AppUserModel id. */
export const PRODUCT_APP_ID: string = identity.appId
/** Apple Developer ID team that signs every macOS release; updates signed by any other team are refused. */
export const PRODUCT_MAC_TEAM_ID: string = identity.macTeamId
/** CLI command and lowercase executable name. */
export const PRODUCT_COMMAND: string = identity.command
/** Desktop executable file name on macOS (Contents/MacOS/<name>) and Windows (<name>.exe). */
export const PRODUCT_EXECUTABLE_NAME: string = identity.executableName
/** Linux desktop executable, AppImage launcher and .desktop name. */
export const PRODUCT_LINUX_EXECUTABLE_NAME: string = identity.ideCommand
/** Publisher named in Windows version resources and package metadata. */
export const PRODUCT_PUBLISHER: string = identity.publisher
/**
 * Optional short alias of the command. Installed only when nothing else answers to it on PATH: the
 * name belongs to other software on many machines (Unity Technologies, a user's own tools).
 */
export const PRODUCT_COMMAND_ALIAS: string = identity.commandAlias
export const PRODUCT_DEV_COMMAND = identity.devCommand
export const PRODUCT_IDE_COMMAND = identity.ideCommand
/** Home-relative state directory (e.g. `~/<stateDirectory>`). */
export const PRODUCT_STATE_DIR: string = identity.stateDirectory
/** Remote-host install root under the login home (server runtimes, claims, relay state). */
export const PRODUCT_REMOTE_INSTALL_DIR: string = identity.remoteInstallDirectory
/** Per-uid /tmp socket base used when HOME exceeds sun_path. */
export const PRODUCT_RELAY_SOCKET_DIR_PREFIX: string = identity.relaySocketDirPrefix
/** Platform userData / config directory name. */
export const PRODUCT_USER_DATA_DIR: string = identity.userDataDirectory
/** Shared dev profile directory name. */
export const PRODUCT_DEV_PROFILE_DIR: string = identity.devProfileDirectory
/** Per-worktree dev profiles directory name. */
export const PRODUCT_DEV_WORKTREE_PROFILES_DIR: string = identity.devWorktreeProfilesDirectory
/** Prefix for product-owned environment variables. */
export const PRODUCT_ENV_PREFIX: string = identity.envPrefix
/** Custom URL scheme (without `://`). */
export const PRODUCT_URL_SCHEME: string = identity.urlScheme
export const PRODUCT_DEV_DISPLAY_NAME: string = identity.devDisplayName
export const PRODUCT_DEV_DOCK_TITLE_PREFIX: string = identity.devDockTitlePrefix
export const PRODUCT_COMPUTER_USE_APP_NAME: string = identity.computerUseAppName
export const PRODUCT_COMPUTER_USE_APP_BUNDLE = `${identity.computerUseAppName}.app`
export const PRODUCT_TERMINAL_HOST_APP_NAME: string = identity.terminalHostAppName
export const PRODUCT_RUNTIME_METADATA_FILE: string = identity.runtimeMetadataFile
export const PRODUCT_SERVE_SERVICE_NAME: string = identity.serveServiceName
/** User-visible name of the headless server daemon (upstream: `orcad`): its log, slots and messages. */
export const PRODUCT_SERVER_DAEMON_NAME: string = identity.serverDaemonName
/** Provider launcher executable (upstream: `orca-provider-exec`). */
export const PRODUCT_PROVIDER_EXEC_NAME: string = identity.providerExecName
/** The one place every product web host derives from (site, docs, app links, cloud services). */
export const PRODUCT_SERVICE_DOMAIN: string = identity.serviceDomain
/** TODO(owner): the service domain is provisional until the final domain is decided. */
export const PRODUCT_SERVICE_DOMAIN_PROVISIONAL: boolean = identity.serviceDomainProvisional
/**
 * False until Unity runs its own backends: every data-sending service (feedback, diagnostics, push,
 * relay, connector webhooks, artifact upload, cloud sign-in, catalog fetches) refuses before any request.
 */
export const PRODUCT_SERVICE_BACKENDS_AVAILABLE: boolean = identity.serviceBackendsAvailable
/**
 * Public URL of the agent CLI model-requirements list (TODO(owner): publish it from the releases
 * repository). Null: the app uses the list it shipped with and makes no request.
 */
export const PRODUCT_AGENT_MODEL_REQUIREMENTS_URL: string | null =
  identity.agentModelRequirementsUrl ?? null

/** `productServiceOrigin('app')` -> `https://app.<serviceDomain>`; no subdomain -> the apex site. */
export function productServiceOrigin(subdomain = ''): string {
  return `https://${subdomain ? `${subdomain}.` : ''}${PRODUCT_SERVICE_DOMAIN}`
}

/** `productServiceUrl('/docs', 'www')` -> `https://www.<serviceDomain>/docs`. */
export function productServiceUrl(path: string, subdomain = ''): string {
  return `${productServiceOrigin(subdomain)}${path}`
}

/** Default cloud relay director origin; overridable via envVar('RELAY_URL'). */
export const PRODUCT_RELAY_URL: string = productServiceOrigin('relay')

/** Thrown (or reported) instead of contacting a Unity backend that does not exist yet. */
export const PRODUCT_SERVICE_UNAVAILABLE_MESSAGE = `This ${identity.name} service is not available yet.`
export const PRODUCT_BUNDLE_IDS: Readonly<typeof identity.bundleIds> = identity.bundleIds

/** Mobile app ids: iOS bundle id and Android package. Variants append `.<variant>`. */
export const PRODUCT_MOBILE_APP_ID: string = identity.mobile.appId
export const PRODUCT_MOBILE_ANDROID_PACKAGE: string = identity.mobile.androidPackage
/**
 * False until Unity has its own push project (Firebase/APNs gateway): the mobile app then requests no
 * device push token, and the build carries no Firebase configuration of any other product.
 */
export const PRODUCT_MOBILE_PUSH_AVAILABLE: boolean = identity.mobile.pushProject !== null
const appStoreId: string | null = identity.mobile.appStoreId
/** This product's own App Store listing, or null while it has none (never another product's). */
export const PRODUCT_MOBILE_APP_STORE_URL: string | null = appStoreId
  ? `itms-apps://apps.apple.com/app/id${String(appStoreId)}`
  : null
/** This product's own Google Play listing, or null while it is not on Play. */
export const PRODUCT_MOBILE_PLAY_STORE_URL: string | null = identity.mobile.onGooglePlay
  ? `https://play.google.com/store/apps/details?id=${identity.mobile.androidPackage}`
  : null

/** `envVar('USER_DATA_PATH')` -> `<envPrefix>USER_DATA_PATH`. */
export function envVar(suffix: string): string {
  return `${PRODUCT_ENV_PREFIX}${suffix}`
}

/** `productUrl('pair')` -> `<scheme>://pair`. */
export function productUrl(path = ''): string {
  return `${PRODUCT_URL_SCHEME}://${path}`
}

/** Prefix shared by every product deep link: `<scheme>://`. */
export const PRODUCT_URL_PREFIX = productUrl()

/** `devDockTitle('main')` -> `<prefix>: main`. */
export function devDockTitle(label: string): string {
  return `${PRODUCT_DEV_DOCK_TITLE_PREFIX}: ${label}`
}

/**
 * Prefix of shipped helper and addon file names: the lower-case product name, the same form the
 * native sources (Package.swift, binding.gyp, Cargo.toml) and every mapped upstream literal use.
 * Only the names a user or another product can run into (CLI command, directories) use the command.
 */
const NATIVE_HELPER_NAMES: Readonly<Record<string, string>> = identity.nativeHelpers
const NATIVE_ADDON_NAMES: Readonly<Record<string, string>> = identity.nativeAddons

export const PRODUCT_FILE_PREFIX: string = PRODUCT_NAME.toLowerCase()

/** File name of a native helper the package ships (`unity-keyboard-layout`, ...). */
export function productHelperName(suffix: string): string {
  return NATIVE_HELPER_NAMES[suffix] ?? `${PRODUCT_FILE_PREFIX}-${suffix}`
}

/** File name of a native Node addon the package ships (`unity_menu_dead_key`, ...). */
export function productAddonName(suffix: string): string {
  return NATIVE_ADDON_NAMES[suffix] ?? `${PRODUCT_FILE_PREFIX}_${suffix}`
}

export const PRODUCT_TERMINAL_HOST_APP_BUNDLE = `${identity.terminalHostAppName}.app`
