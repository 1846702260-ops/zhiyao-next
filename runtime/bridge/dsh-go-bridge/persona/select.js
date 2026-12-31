#!/usr/bin/env node
// List, inspect and switch the active persona version. Switching is a persona
// change: only confirmed versions and the pinned rollback can be selected, and a running
// DSH host picks up the choice on its next start.
import { pathToFileURL } from 'node:url';
import { PERSONA_DIR, PersonaError, activePersona, loadRegistry, readVersion, selectActive } from './loader.js';

function usage() {
  console.log(`Usage: node persona/select.js [--root <dir>] [--list] [--current] [--use <version-id>] [--show <version-id>]

  --list                versions in the registry, with approval state
  --current             version the host will use (including baseline fallback)
  --use <version-id>    activate a confirmed version or the pinned rollback
  --show <version-id>   print one version's identity and chat prefix
  --root <dir>          persona directory (default: ${PERSONA_DIR})`);
}

function parseArgs(argv) {
  const options = { root: PERSONA_DIR };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') options.list = true;
    else if (arg === '--current') options.current = true;
    else if (arg === '--use' || arg === '--show' || arg === '--root') {
      const value = argv[++i];
      if (value === undefined) throw new PersonaError(`${arg} needs a value`);
      if (arg === '--root') options.root = value;
      else options[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new PersonaError(`unknown argument: ${arg}`);
  }
  return options;
}

function listVersions(root) {
  const registry = loadRegistry(root);
  for (const id of Object.keys(registry.versions)) {
    let state = 'invalid';
    try { state = readVersion(id, { root }).approval.status; } catch (error) { state = error.message; }
    const marker = id === registry.active ? '*' : ' ';
    const baseline = id === registry.baseline ? ' (baseline)' : '';
    console.log(`${marker} ${id}${baseline} — ${state}`);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return usage();
  if (options.list) return listVersions(options.root);
  if (options.use) {
    const next = selectActive(options.use, { root: options.root });
    console.log(`active persona: ${next.active}`);
    console.log('Restart the DSH host to apply it; switching back to the baseline is the rollback.');
    return;
  }
  if (options.show) {
    const persona = readVersion(options.show, { root: options.root });
    console.log(JSON.stringify({
      id: persona.id, version: persona.version, name: persona.name, approval: persona.approval,
      source: persona.source, identity: persona.identity, chatPrefix: persona.chatPrefix,
    }, null, 2));
    return;
  }
  const persona = activePersona({ root: options.root });
  console.log(JSON.stringify({
    active: persona.id, approval: persona.approval.status, requested: persona.requested, fallback: persona.fallback,
    fallbackReason: persona.fallbackReason ?? null, version: persona.version,
    name: persona.name, identity: persona.identity,
    responsibilities: persona.responsibilities,
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`persona: ${error instanceof PersonaError ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
