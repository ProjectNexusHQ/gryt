import { spawnSync } from 'node:child_process'
import type { SpawnSyncOptionsWithStringEncoding } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const upstream = 'Gryt-chat/gryt'
const upstreamClient = 'https://github.com/Gryt-chat/client.git'
const fork = 'ProjectNexusHQ/gryt'
const forkClient = 'ProjectNexusHQ/gryt-client'
const integration = 'nos-party-chat'
const pinPath = 'nexus/upstream.json'
const gitUrl = (repo: string) => `https://github.com/${repo}.git`

type RunOptions = Pick<SpawnSyncOptionsWithStringEncoding, 'cwd' | 'env'>

function output(command: string, args: string[], options: RunOptions = {}) {
  const run = spawnSync(command, args, {
    encoding: 'utf8', windowsHide: true, timeout: 1_800_000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' }, ...options,
  })
  if (run.error) throw run.error
  return run
}

function execute(command: string, args: string[], options?: RunOptions) {
  const run = output(command, args, options)
  if (run.status !== 0) {
    const failure = [run.stdout, run.stderr].filter(Boolean).join('\n').trim().slice(-6000)
    throw new Error(`${command} ${args[0]} exited ${run.status}\n${failure}`)
  }
  return run.stdout.trim()
}

function git(directory: string, ...args: string[]) {
  return execute('git', args, { cwd: directory })
}

function github<T>(path: string): T {
  return JSON.parse(execute('gh', ['api', path])) as T
}

function version(tag: string) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)
  if (!match) throw new Error(`Expected a stable Gryt version, got ${tag}`)
  return match.slice(1).map(Number)
}

function newer(tag: string, current: string) {
  const candidate = version(tag)
  const pinned = version(current)
  const firstDifference = candidate.findIndex((part, index) => part !== pinned[index])
  return firstDifference >= 0 && candidate[firstDifference] > pinned[firstDifference]
}

function head(directory: string) {
  return git(directory, 'rev-parse', 'HEAD')
}

function requireAncestor(directory: string, ancestor: string, descendant: string) {
  if (!/^[a-f0-9]{40}$/.test(ancestor)) throw new Error('Invalid upstream commit pin')
  git(directory, 'merge-base', '--is-ancestor', ancestor, descendant)
}

function clone(repo: string, ref: string, destination: string, directory: string) {
  git(directory, 'clone', '--filter=blob:none', '--single-branch', '--branch', ref, gitUrl(repo), destination)
  return join(directory, destination)
}

function push(directory: string, branch: string) {
  git(directory, '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
    'push', 'origin', `HEAD:refs/heads/${branch}`)
}

function buildClient(directory: string, runDir: string) {
  const corepack = process.env.NEXUS_GRYT_COREPACK
  const browser = process.env.NEXUS_GRYT_CHROMIUM
  if (!corepack || !browser || !existsSync(corepack) || !existsSync(browser)) {
    throw new Error('Configure the verified Corepack script and Chromium executable before upgrading Gryt')
  }
  const cache = resolve(runDir, '..', '..')
  mkdirSync(cache, { recursive: true })
  const env = {
    ...process.env,
    COREPACK_HOME: join(cache, 'corepack'), npm_config_cache: join(cache, 'npm-cache'),
    ELECTRON_SKIP_BINARY_DOWNLOAD: '1', VITE_GRYT_NOS_SERVER: '',
  }
  const node = (args: string[]) => execute(process.execPath, args, { cwd: directory, env })
  node([corepack, 'yarn@1.22.22', 'install', '--frozen-lockfile', '--ignore-scripts', '--non-interactive',
    '--cache-folder', join(cache, 'gryt-yarn-cache')])
  node(['node_modules/typescript/bin/tsc', '-b', '--pretty', 'false'])
  const dist = join(runDir, 'client-dist')
  node(['node_modules/vite/bin/vite.js', 'build', '--outDir', dist])
  const smoke = fileURLToPath(new URL('./check-embedded-client.mts', import.meta.url))
  return node([smoke, directory, dist, browser])
}

function update(workDir: string, stageOnly: boolean, checkOnly: boolean) {
  const { content } = github<{ content: string }>(`repos/${fork}/contents/${pinPath}?ref=${integration}`)
  const pin = JSON.parse(Buffer.from(content, 'base64').toString('utf8'))
  const release = github<{ tag_name: string; draft: boolean; prerelease: boolean }>(`repos/${upstream}/releases/latest`)
  if (release.draft || release.prerelease) throw new Error('Expected a published stable Gryt release')
  const tag = release.tag_name
  if (!newer(tag, pin.tag)) {
    console.log(`Gryt source is current at ${pin.tag}.`)
    return
  }
  if (checkOnly) {
    console.log(`Stable Gryt ${tag} is available. The current source pin is ${pin.tag}.`)
    return
  }

  mkdirSync(workDir, { recursive: true })
  const runDir = mkdtempSync(join(workDir, `${tag}-`))
  console.log(`Preparing Gryt ${tag} in ${runDir}`)
  const umbrella = clone(fork, integration, 'gryt', runDir)
  git(umbrella, 'fetch', '--no-tags', gitUrl(upstream), `refs/tags/${tag}`)
  const source = git(umbrella, 'rev-parse', 'FETCH_HEAD^{commit}')
  requireAncestor(umbrella, pin.commit, source)
  const clientEntry = git(umbrella, 'ls-tree', source, 'packages/client')
  const clientSource = /^160000 commit ([a-f0-9]{40})\tpackages\/client$/.exec(clientEntry)?.[1]
  if (!clientSource) throw new Error('The upstream release has no pinned Gryt client')

  const client = clone(forkClient, integration, 'client', runDir)
  git(client, 'fetch', '--no-tags', upstreamClient, clientSource)
  requireAncestor(client, pin.client, clientSource)
  git(client, 'merge', '--no-ff', '-m', `Bring Gryt ${tag} into Nexus OS Party Chat [skip ci]`, clientSource)
  const clientCommit = head(client)

  const merged = output('git', ['merge', '--no-commit', '--no-ff', source], { cwd: umbrella })
  if (merged.status !== 0 && git(umbrella, 'diff', '--name-only', '--diff-filter=U') !== 'packages/client') {
    throw new Error(`The Gryt update needs a merge review in ${umbrella}\n${merged.stdout}\n${merged.stderr}`)
  }
  if (git(umbrella, 'config', '-f', '.gitmodules', '--get', 'submodule.client.url') !== gitUrl(forkClient)) {
    throw new Error('The update replaced the Project Nexus client fork URL')
  }
  git(umbrella, 'update-index', '--cacheinfo', `160000,${clientCommit},packages/client`)
  writeFileSync(join(umbrella, pinPath), JSON.stringify({ tag, commit: source, client: clientSource }, null, 2) + '\n')
  git(umbrella, 'add', '--', pinPath)
  git(umbrella, 'diff', '--cached', '--check')
  git(umbrella, 'commit', '-m', `Advance the Gryt source to ${tag} [skip ci]`)

  console.log(buildClient(client, runDir))
  writeFileSync(join(runDir, 'verified.json'), JSON.stringify({ tag, source, clientSource, clientCommit, umbrellaCommit: head(umbrella) }, null, 2) + '\n')
  if (stageOnly) {
    console.log(`Verified Gryt ${tag} source update staged at ${runDir}.`)
    return
  }
  // The umbrella references a commit that must already be available in its client fork.
  // Both pushes are fast-forward only. A retry can reuse a client already advanced on a partial push.
  push(client, integration)
  push(umbrella, integration)
  console.log(`Verified Gryt ${tag} source is available on ${integration}.`)
}

const [workDir, ...flags] = process.argv.slice(2)
try {
  if (!workDir || flags.some(flag => flag !== '--stage-only' && flag !== '--check')) {
    throw new Error('Usage: node sync-upstream.mts <local working directory> [--check | --stage-only]')
  }
  update(resolve(workDir), flags.includes('--stage-only'), flags.includes('--check'))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
