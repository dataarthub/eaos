// Adapted from dataarthub/appkit MIT maintenance tooling. Copyright ALNEAS.
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
export const gitleaksVersion = '8.30.1';
export const gitleaksChecksums = {
  darwin_arm64: 'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',
  darwin_x64: 'dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709',
  linux_arm64: 'e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080',
  linux_x64: '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb',
};
export const localGitleaks = path.resolve(import.meta.dirname, '../.verification/tools/gitleaks/gitleaks');

export function qualityTool(root, name) {
  if (name === 'gitleaks') {
    return path.resolve(root, '.verification/tools/gitleaks', process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks');
  }
  if (name === 'biome') {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const pkgPath = realpathSync(path.resolve(root, 'node_modules/@biomejs/biome/package.json'));
    const pkgRequire = createRequire(pkgPath);
    return pkgRequire.resolve(`@biomejs/cli-${process.platform}-${process.arch}/biome${ext}`);
  }
  throw Error(`Unknown quality tool: ${name}`);
}


// Establish source-build flags before containment adds its own NODE_OPTIONS preload.
export function sourceVerificationEnvironment(env = process.env) {
  return { ...env, NODE_OPTIONS: env.NODE_OPTIONS || '--max-old-space-size=8192' };
}

// The receipt UUID identifies this invocation; it is not an input to the tested source.
// Keep actual runtime flags and GitHub identity intact, and restore the UUID for receipts.
export async function withSourceProofEnvironment(verify, env = process.env) {
  const present = Object.hasOwn(env, 'EAOS_VERIFICATION_RUN');
  const runId = env.EAOS_VERIFICATION_RUN;
  const nodeOptions=env.NODE_OPTIONS;
  // Only our process-containment preload is launcher state; retain all real Node flags.
  const containment=' --require='+JSON.stringify(path.resolve(import.meta.dirname,'browser-containment.cjs'));
  if(env.NODE_OPTIONS?.endsWith(containment))env.NODE_OPTIONS=env.NODE_OPTIONS.slice(0,-containment.length);
  delete env.EAOS_VERIFICATION_RUN;
  try {
    return await verify();
  } finally {
    if(nodeOptions===undefined)delete env.NODE_OPTIONS;else env.NODE_OPTIONS=nodeOptions;
    if (present) env.EAOS_VERIFICATION_RUN = runId;
    else delete env.EAOS_VERIFICATION_RUN;
  }
}
