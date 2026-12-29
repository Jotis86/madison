// Where a connection to a person's own MCP server may go. The check runs on the addresses that the socket really uses: a
// `lookup` of the connection itself for a name (job-fetch.ts), and on the address for one typed as numbers, which has no lookup.
//
// By default: a public address. With "On my own network", which a person sets for one server, also this computer and private
// networks. Never, whatever is set: the addresses where a cloud gives out its credentials, addresses that lead to another one,
// and Madison's own services.

import { BlockList, isIP, type LookupFunction } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { CustomProblem } from '@madison/chat-tools'
import { checkedLookup, isPrivateAddress, type ResolveAll, systemResolve } from './job-fetch.ts'
import { isPrivateIp } from './web-page.ts'

/** Refused also on the person's own network. A list for each kind: a BlockList compares an IPv4 address with its IPv6 networks too. */
const NEVER_4 = new BlockList()
const NEVER_6 = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  // Link-local, with the metadata service of most clouds, and the ones of Alibaba, Oracle and Azure.
  ['169.254.0.0', 16],
  ['100.100.100.200', 32],
  ['192.0.0.0', 24],
  ['168.63.129.16', 32],
  ['224.0.0.0', 3],
] as const)
  NEVER_4.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  // The unspecified address, and each IPv4 address written inside IPv6 (::ffff:a.b.c.d, ::a.b.c.d). `::1` is let through in isNever.
  ['::', 80],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
  // The metadata services over IPv6: AWS, Google, Oracle, Scaleway.
  ['fd00:ec2::', 32],
  ['fd20:ce::254', 128],
  ['fd00:c1::a9fe:a9fe', 128],
  ['fd00:42::42', 128],
  // IPv6 addresses that lead to an IPv4 one: that one would not be checked.
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2002::', 16],
] as const)
  NEVER_6.addSubnet(network, prefix, 'ipv6')

const plain = (address: string): string => address.replace(/^\[|\]$/g, '')

function isNever(address: string): boolean {
  const kind = isIP(address)
  if (kind === 4) return NEVER_4.check(address, 'ipv4')
  if (kind !== 6 || address.includes('%')) return true
  if (address === '::1') return false
  return NEVER_6.check(address, 'ipv6')
}

const isPublic = (address: string): boolean => !isPrivateAddress(address) && !isPrivateIp(address)

/** The names of Madison's services in compose.yaml. */
const SERVICES = ['web', 'scheduler', 'agent', 'postgres', 'claude-login']
/** This computer, as a container of Docker sees it. */
const DOCKER_HOST = 'host.docker.internal'
/** The ports of Madison's services on this computer, as compose.yaml sets them: web app, agent service, scheduler, login, database, and the answers of a login. */
const SERVICE_PORTS = [3000, 8787, 8788, 8789, 5432, ...Array.from({ length: 8 }, (_, n) => 28470 + n)]

export type AddressRules = {
  resolve?: ResolveAll
  /** The web app's address (MADISON_APP_CALLBACK_URL), and the port of this service: never a person's server. */
  appUrl?: string | null
  port?: number
  /** Tests only: the addresses of this computer. */
  own?: () => string[]
}

const interfaceAddresses = (): string[] =>
  Object.values(networkInterfaces())
    .flat()
    .flatMap((i) => (i ? [i.address.replace(/%.*$/, '')] : []))

/** Why a server's address is refused. Its text holds no address. */
export class AddressError extends Error {
  override name = 'AddressError'
  readonly problem: CustomProblem
  constructor(problem: CustomProblem) {
    super(problem)
    this.problem = problem
  }
}

/**
 * The `lookup` for one connection to `url`, after the checks that need no lookup of the server. Throws an AddressError for an
 * address that is refused; the lookup refuses the addresses of a name with one too. One private address among several refuses the
 * name. Call it for each connection: nothing is kept, so a name that changes is checked again.
 */
export async function lookupFor(url: URL, ownNetwork: boolean, rules: AddressRules = {}): Promise<LookupFunction> {
  const resolve = rules.resolve ?? systemResolve
  const host = plain(url.hostname).toLowerCase().replace(/\.$/, '')
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  const app = appOf(rules.appUrl)
  if (SERVICES.includes(host) || (app && host === app.host && isIP(host) === 0 && host !== 'localhost'))
    throw new AddressError('own_service')
  // Public addresses only: none of Madison's services has one, so their names need no look.
  const own = ownNetwork ? await ownServices(resolve, app, rules) : null
  const problemOf = (address: string): CustomProblem | null => {
    if (isNever(address)) return 'private_address'
    if (own === null) return isPublic(address) ? null : 'private_address'
    if (own.services.has(address)) return 'own_service'
    const here = /^127\./.test(address) || own.here.has(address)
    return here && own.ports.has(port) ? 'own_service' : null
  }
  if (isIP(host) !== 0) {
    const problem = problemOf(host)
    if (problem) throw new AddressError(problem)
  }
  return (hostname, options, callback) => {
    let problem: CustomProblem | null = null
    const refused = (address: string): boolean => {
      problem ??= problemOf(address)
      return problem !== null
    }
    checkedLookup(resolve, refused)(hostname, options, (err, address, family) =>
      callback(problem ? new AddressError(problem) : err, address, family),
    )
  }
}

function appOf(raw: string | null | undefined): { host: string; port: number } | null {
  if (!raw || !URL.canParse(raw)) return null
  const url = new URL(raw)
  return { host: plain(url.hostname).toLowerCase(), port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)) }
}

/** The addresses of Madison's services in Docker, the addresses of this computer, and the ports that are Madison's there. */
async function ownServices(resolve: ResolveAll, app: { host: string; port: number } | null, rules: AddressRules) {
  const addressesOf = (name: string) =>
    resolve(name).then(
      (all) => all.map((a) => a.address),
      (): string[] => [],
    )
  const names = [...SERVICES, ...(app && isIP(app.host) === 0 && app.host !== 'localhost' ? [app.host] : [])]
  const [services, dockerHost] = await Promise.all([
    Promise.all(names.map(addressesOf)).then((all) => new Set(all.flat())),
    addressesOf(DOCKER_HOST),
  ])
  const here = new Set(['::1', ...(rules.own ?? interfaceAddresses)(), ...dockerHost])
  // Without Docker a name such as `web` can lead to this computer itself: there the ports decide.
  for (const address of here) services.delete(address)
  for (const address of services) if (/^127\./.test(address)) services.delete(address)
  return { services, here, ports: new Set([...SERVICE_PORTS, ...(app ? [app.port] : []), ...(rules.port ? [rules.port] : [])]) }
}
