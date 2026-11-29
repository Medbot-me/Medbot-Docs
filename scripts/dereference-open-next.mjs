#!/usr/bin/env node
// Terraform's `archive_file` data source (hashicorp/terraform-provider-archive)
// does not correctly follow directory symlinks when zipping a source_dir.
//
// Next.js's standalone/OpenNext output for pnpm monorepos mirrors pnpm's
// content-addressable store layout: a package (e.g. "next") and its own
// direct dependencies (e.g. "react", "@swc/helpers") are colocated as
// *siblings* inside a private `node_modules/.pnpm/next@.../node_modules/`
// folder, and `apps/web/node_modules/next` is just a symlink into that
// folder. Node's module resolution relies on walking up from the resolved
// (dereferenced) *real* path, so it naturally finds those siblings - but
// once the tree is zipped by `archive_file`, symlinked directories get
// flattened incorrectly and sibling packages are silently dropped, causing
// `Cannot find module 'react'` / `'@swc/helpers'` errors at Lambda cold
// start.
//
// Fix: for every server/edge function bundle that Terraform zips, flatten
// *every* package found anywhere in the bundle's nested node_modules
// folders into the bundle's single top-level `node_modules`, and
// dereference all symlinks. Node always checks the top-level node_modules
// as the final step when walking up from any file in the bundle, so this
// guarantees every dependency is resolvable regardless of nesting - and
// with no remaining symlinks, `archive_file` can zip the tree correctly.
//
// Usage: node scripts/dereference-open-next.mjs <appDir>
//   e.g. node scripts/dereference-open-next.mjs apps/patient
// Run after `open-next build` for every app deployed with OpenNext (the
// deploy pipeline lives in github.com/Medbot-me/Medbot-Deploy).
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const appArg = process.argv[2];
if (!appArg) {
  console.error('usage: node scripts/dereference-open-next.mjs <appDir>');
  process.exit(1);
}
const openNextDir = join(resolve(appArg), '.open-next');

if (!existsSync(openNextDir)) {
  console.warn(
    `dereference-open-next: no .open-next directory found at ${openNextDir}, skipping`
  );
  process.exit(0);
}

/** Recursively find every `node_modules` directory under `root`. */
function findNodeModulesDirs(root) {
  const results = [];
  const stack = [root];

  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;

      const fullPath = join(dir, entry.name);
      let isDir;
      try {
        isDir = statSync(fullPath).isDirectory();
      } catch {
        continue; // broken symlink
      }
      if (!isDir) continue;

      if (entry.name === 'node_modules') {
        results.push(fullPath);
      }
      stack.push(fullPath);
    }
  }

  return results;
}

/** List package names (including @scope/name) directly inside a node_modules dir. */
function listPackages(nodeModulesDir) {
  const packages = [];
  let entries;
  try {
    entries = readdirSync(nodeModulesDir, { withFileTypes: true });
  } catch {
    return packages;
  }

  for (const entry of entries) {
    if (entry.name === '.bin' || entry.name === '.pnpm') continue;

    if (entry.name.startsWith('@')) {
      const scopeDir = join(nodeModulesDir, entry.name);
      let scoped;
      try {
        scoped = readdirSync(scopeDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const pkg of scoped) {
        packages.push(`${entry.name}/${pkg.name}`);
      }
    } else {
      packages.push(entry.name);
    }
  }

  return packages;
}

function flattenBundle(bundleDir) {
  if (!existsSync(bundleDir)) return;

  const topLevelNodeModules = join(bundleDir, 'node_modules');
  mkdirSync(topLevelNodeModules, { recursive: true });

  const nodeModulesDirs = findNodeModulesDirs(bundleDir).filter(
    (dir) => dir !== topLevelNodeModules
  );

  let copied = 0;
  for (const nodeModulesDir of nodeModulesDirs) {
    for (const pkgName of listPackages(nodeModulesDir)) {
      const dest = join(topLevelNodeModules, pkgName);
      if (existsSync(dest)) continue;

      const src = join(nodeModulesDir, pkgName);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(src, dest, { recursive: true, dereference: true });
      copied += 1;
    }
  }

  // Dereference any remaining symlinks left in the tree (e.g. nested
  // app-level `node_modules/next` -> `.pnpm/...` links) so `archive_file`
  // has only real files/directories to zip.
  dereferenceSymlinks(bundleDir);

  console.log(
    `dereference-open-next: flattened ${copied} package(s) into ${topLevelNodeModules}`
  );
}

function dereferenceSymlinks(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);

    if (entry.isSymbolicLink()) {
      let realTarget;
      try {
        realTarget = realpathSync(fullPath);
      } catch {
        continue; // broken symlink, leave as-is
      }
      rmSync(fullPath, { recursive: true, force: true });
      cpSync(realTarget, fullPath, { recursive: true, dereference: true });
      // The copied-in content may itself contain further symlinks
      // (e.g. nested workspace packages); recurse into it too.
      if (statSync(fullPath).isDirectory()) {
        dereferenceSymlinks(fullPath);
      }
    } else if (entry.isDirectory()) {
      dereferenceSymlinks(fullPath);
    }
  }
}

const bundleDirs = [
  join(openNextDir, 'image-optimization-function'),
  join(openNextDir, 'revalidation-function'),
  join(openNextDir, 'warmer-function'),
];

const serverFunctionsDir = join(openNextDir, 'server-functions');
if (existsSync(serverFunctionsDir)) {
  for (const name of readdirSync(serverFunctionsDir)) {
    bundleDirs.push(join(serverFunctionsDir, name));
  }
}

for (const bundleDir of bundleDirs) {
  flattenBundle(bundleDir);
}
