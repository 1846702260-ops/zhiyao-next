// Versioned persona registry for the Chat and Work surfaces.
//
// This is configuration, not memory: owner identity and tool rights stay in
// DSH's permission/sandbox/approval flow, while preferences and experiences
// stay in MemOS. The baseline version mirrors the app's existing Chen Zhiyao
// baseline (app/lib/companion/companion_state.dart). An active version that is
// missing, fails its sha256 check, or is not owner-confirmed falls back to the
// registry baseline; the owner can switch back to the baseline explicitly.
import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PERSONA_DIR = dirname(fileURLToPath(import.meta.url));
const SCHEMA = 1;
const VERSION_ID = /^[a-z0-9][a-z0-9.-]{1,63}$/;
const TEXT_FILE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;

export class PersonaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PersonaError';
  }
}

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

function readJson(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new PersonaError(`${label} is unreadable: ${error?.message ?? error}`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new PersonaError(`${label} is not valid JSON: ${error?.message ?? error}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PersonaError(`${label} must be an object`);
  }
  return { text, value };
}

/** Validate the registry file without loading a version. */
export function loadRegistry(root = PERSONA_DIR) {
  const { value } = readJson(join(root, 'registry.json'), 'persona registry');
  if (value.schema !== SCHEMA) throw new PersonaError(`persona registry schema ${value.schema} is unsupported`);
  for (const field of ['active', 'baseline']) {
    if (typeof value[field] !== 'string' || !VERSION_ID.test(value[field])) {
      throw new PersonaError(`persona registry field ${field} is not a version id`);
    }
  }
  if (!value.versions || typeof value.versions !== 'object' || Array.isArray(value.versions)) {
    throw new PersonaError('persona registry has no version table');
  }
  if (value.versions[value.baseline] === undefined) {
    throw new PersonaError(`persona registry baseline ${value.baseline} is not listed`);
  }
  return value;
}

/**
 * Read a confirmed version or the pinned compatibility snapshot. The file name and sha256 come from the
 * registry, so a changed file cannot be loaded as the same version.
 */
export function readVersion(id, { root = PERSONA_DIR } = {}) {
  if (!VERSION_ID.test(id)) throw new PersonaError(`invalid persona version id: ${id}`);
  const registry = loadRegistry(root);
  const entry = registry.versions[id];
  if (entry === undefined) throw new PersonaError(`unknown persona version: ${id}`);
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new PersonaError(`persona ${id} has no registry entry`);
  }
  if (typeof entry.file !== 'string' || !TEXT_FILE.test(entry.file)) {
    throw new PersonaError(`persona ${id} has an invalid file name`);
  }
  if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    throw new PersonaError(`persona ${id} has no valid sha256`);
  }
  const { text, value } = readJson(join(root, entry.file), `persona version ${id}`);
  if (sha256(text) !== entry.sha256) {
    throw new PersonaError(`persona version ${id} failed its sha256 check`);
  }
  if (value.schema !== SCHEMA || value.id !== id) {
    throw new PersonaError(`persona version ${id} does not match its registry entry`);
  }
  // Only the exact shipped app baseline can run while its original source is pending.
  const compatibility = id === 'chen-zhiyao-v1.0' && registry.baseline === id
    && entry.sha256 === 'a4a195d02b698946105f795dbccf8776527def0ff10b69862f54f481d2762dea';
  if (!compatibility && value.approval?.status !== 'owner-confirmed') {
    throw new PersonaError(`persona version ${id} is not owner-confirmed`);
  }
  if (typeof value.identity !== 'string' || value.identity.trim() === '') {
    throw new PersonaError(`persona version ${id} has no identity text`);
  }
  const chat = value.behavior?.chat;
  if (!chat || typeof chat.rules !== 'string' || typeof chat.closing !== 'string') {
    throw new PersonaError(`persona version ${id} has no chat behavior`);
  }
  // Keep the existing app composition byte-for-byte:
  // companionPersonaCore = companionPersonaDefault + blank line + rules + newline + no-tools line.
  const chatPrefix = `${value.identity}\n\n${chat.rules}\n${chat.closing}`;
  return Object.freeze({
    id,
    version: typeof value.version === 'string' ? value.version : id,
    persona: typeof value.persona === 'string' ? value.persona : id,
    name: typeof value.name === 'string' ? value.name : '',
    label: typeof value.label === 'string' ? value.label : '',
    identity: value.identity,
    chatPrefix,
    responsibilities: value.responsibilities && typeof value.responsibilities === 'object'
      ? Object.freeze({ ...value.responsibilities })
      : Object.freeze({}),
    source: typeof value.source === 'string' ? value.source : null,
    approval: value.approval,
    root,
  });
}

/**
 * The version a host should use. A broken, unconfirmed or missing active
 * version never takes over the prompt: the baseline is loaded instead and the
 * returned record carries `fallback: true` for the caller's log.
 */
export function activePersona({ root = PERSONA_DIR } = {}) {
  const registry = loadRegistry(root);
  let activeError;
  try {
    return { ...readVersion(registry.active, { root }), requested: registry.active, fallback: false };
  } catch (error) {
    activeError = error;
  }
  if (registry.baseline === registry.active) throw activeError;
  try {
    const baseline = readVersion(registry.baseline, { root });
    return { ...baseline, requested: registry.active, fallback: true, fallbackReason: activeError.message };
  } catch (baselineError) {
    throw new PersonaError(
      `persona ${registry.active} is unavailable (${activeError.message}) and baseline ${registry.baseline} is invalid (${baselineError.message})`,
    );
  }
}

/**
 * Switch the active version. Only a confirmed version or the pinned rollback that passes its
 * checksum can be selected; the write is atomic. A running host picks the new
 * version up on its next start.
 */
export function selectActive(id, { root = PERSONA_DIR } = {}) {
  readVersion(id, { root });
  const registry = loadRegistry(root);
  if (registry.versions[id] === undefined) throw new PersonaError(`unknown persona version: ${id}`);
  const next = { ...registry, active: id };
  const file = join(root, 'registry.json');
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
  return next;
}
