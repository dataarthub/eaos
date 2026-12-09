import { lstat } from 'node:fs/promises'
import { safePath } from '../../platform/files'

export const defaultOciPulumiDirectory = 'infra/pulumi'

async function hasProject(root: string, directory: string) {
  const file = await safePath(root, `${directory}/Pulumi.yaml`)
  try {
    if (!(await lstat(file)).isFile()) throw new Error('Expected a regular Pulumi.yaml file')
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

export async function resolveOciPulumiDirectory(root: string) {
  const legacy = 'pulumi'
  const [hasStandard, hasLegacy] = await Promise.all([
    hasProject(root, defaultOciPulumiDirectory),
    hasProject(root, legacy),
  ])
  if (hasStandard && hasLegacy) throw new Error('Both infra/pulumi and pulumi contain a Pulumi project')
  return hasLegacy ? legacy : defaultOciPulumiDirectory
}
