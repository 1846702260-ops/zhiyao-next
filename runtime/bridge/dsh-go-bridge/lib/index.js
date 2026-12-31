import {installCommandIsolation,isolatedModelHiddenTools} from './companion/command-effect-policy.js';
import {installManagedDeleteApproval} from './companion/effect-approval.js';
import {createHash} from 'node:crypto';
import {links} from './companion/control-scope.js';
import { ownerPolicy, nativeToolOwnerAction, companionPresetOwnsNativeTools, isNativePublicTool,nativePublicRouteRequired } from './companion/owner-policy.js';
import {selectedSearchRoutes} from './companion/search-router.js';
import {isPreparationCwd} from './companion/proactive-preparation.js';
import {parseScheduleDelivery,verifyScheduleDelivery} from './companion/control-schedule.js';
import {ownerBudgetRoute} from './companion/owner-budget-route.js';
import {includeVerification} from './companion/control-plan.js';
// dsh-go-bridge, host half (docs/design/plugin-seams.md §5.2, §9.2).
//
//   GET  /dsh-go/v1/inventory   wire format v1: release, packages with browser halves, the last
//                               slot occupancy report and `routeGuard`, measured on every
//                               read (see probeGuard)
//   POST /dsh-go/v1/occupancy   the browser half reports the live slot composition of its page
//   GET  /dsh-go/v1/capabilities protocol major and implemented route families (not permissions)
//
//   /dsh-go/v1/{contributions,views,invoke,assets} + WS /dsh-go/v1/stream
//                               native plugin protocol v1 (docs/design/native-plugins-protocol.md),
//                               backed by the `dshGo` service plugins get with ctx.inject(['dshGo'])
//
// Private bridge routes require the owner admitted by WebServer. Older hosts use
// Connection's Host/Origin and credential check; without the dsh-app route guard,
// the bridge also guards registered routes unless `guardRoutes: false`.
//
// Zero dependencies: the dsh-app runtime loads this file by absolute path, where no
// @deepseek-ai package resolves.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { STATUS_CODES, get as httpGet } from "node:http";
import { get as httpsGet } from "node:https";
import { injectPromiseWithResolvers } from "./web-promise.js";
import { injectArrayCopies } from "./web-array.js";
import {includeBrowser} from './companion/control-browser.js';
import { requestAdmission } from "./companion/request-admission.js";
import { createUsage } from "./usage.js";
import { createCompanionScreenLines } from "./companion/screen-lines.js";
import { mountOwnerContext } from './companion/owner-context.js';
import { createCompanionPromptContext, CHAT_PRESET, FULL_PRESET, contextId } from './companion/prompt-context.js';
import { mountChatReadReceipts } from './companion/chat-read.js';
import { mountCompanionPhoneOwnership } from './companion/phone-ownership.js';
import { createCompanionStore } from "./companion/store.js";
import { createRecallCoordinator } from "./companion/recall.js";
import { createRecallContexts } from "./companion/recall-context.js";
import { createCompanionSignals } from "./companion/signals.js";
import { NativeCore } from "./native/core.js";
import { effectiveLimits } from "./native/limits.js";
import { STREAM_PATH, createNativeRoutes } from "./native/routes.js";
import { EXEC_HOST_CHANNEL_PATH } from './exec-hosts/channel.js';
import { createExecHostRoutes } from './exec-hosts/routes.js';
import { AGENTS_CHANNEL_PATH, AGENTS_ROOT, createAgentRoutes } from './agents/routes.js';
import { mountAgentHost } from './agents/remote.js';
import { mountHostTerminals } from './terminals/mount.js';
import { createDshAsk } from './agents/dsh-ask.js';
import { createControl, includeChatControl } from './companion/control.js';
import {mountChatOrchestration} from './companion/chat-orchestration.js';
import {mountNativeWorkflowProjection} from './companion/native-workflow-projection.js';
import {readOwnerIntentSnapshot} from './companion/owner-intent-route.js';
import {inspectRuntimeCapabilities} from './companion/runtime-capabilities.js';
import { includeHandbook } from './companion/handbook.js';
import { includeNativePublicTools,nativePublicCompatibility } from './companion/native-public-tools.js';
import { createReviewRecovery } from './companion/review-recovery.js';
import { MUSE_TASKS_PATH, createMuseTaskRoutes } from './muse-tasks.js';
import { ROOT as ZY_LIFE_ROOT, createZyLifeRoutes } from './zy-life/routes.js';
import { createZyLifeGenerator } from './zy-life/generator.js';
import { mountGrowthFeedbackContext } from './zy-life/chat-feedback-context.js';
import { includeChatGrowth } from './zy-life/chat-growth-tool.js';
import { includeSpaceTools, mountScopedSpaceAuthority, createSpaceScheduleValidator } from './zy-life/chat-space-tool.js';
import { createIdeaEngine, defaultIdeaCapabilities, createIdeaSignalProbe } from './zy-life/idea-engine.js';
import { createGoalPlanner } from './zy-life/goal-engine.js';
import { createGoalPolicyAdapter } from './zy-life/goal-policy.js';
import { createWorkspaceDeliverableReader } from './zy-life/deliverable-reader.js';
import { createHostModelInspector } from './zy-life/model-adapter.js';
import { createMuseWorkAdapter } from './zy-life/work-adapter.js';
import { activePersona } from '../persona/loader.js';
import { createPersonaProfile } from '../persona/profile.js';
import { ownerIdentityRoute } from '../persona/routes.js';
import { createOwnerMainChat, ownerMainChatRoute } from './companion/main-chat.js';
import { ownerApprovalHistoryRoute } from './companion/approval-history.js';
import { createOwnerMessageSearch, ownerMessageSearchRoute } from './companion/message-search.js';
import { includePersonaGrowth } from '../persona/growth-tool.js';

export const name = "dsh-go-bridge";

const PREFIX = "/dsh-go";
/** Unauthenticated canary route: the guard self-test expects it to be refused without credentials. */
const CANARY = "/dsh-go-guard-canary";
const GUARD_PROBE_TTL_MS = 10000;
const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const CAPABILITIES = [
  "inventory", "occupancy", "native-ui", "native-stream", "native-media", "native-files",
  "plugin-config", "session-deletion", "companion", "companion-prompt-context", "companion-recall", "companion-signals",
  "speech", "exec-hosts", "agent-backends", "muse-tasks", "chat-model-selection", "work-model-selection",
];
const ORIGINAL = Symbol.for("cordis.original");
const GUARDED = Symbol.for("dsh-go.guarded");
const DEFAULT_OPEN_ROUTES = ["exact /connect", "exact /oauth/callback"];
const MAX_BODY = 512 * 1024;
const MAX_SLOTS = 400;
const MAX_OCCUPANTS = 200;
const SLOT_KEY = /^[A-Za-z0-9_.:-]{1,128}$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isOfficial = (pkg) => typeof pkg === "string" && pkg.startsWith("@deepseek-ai/");
const str = (v, max) => (typeof v === "string" && v.length <= max ? v : undefined);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const int = (v) => Math.round(num(v));

const PLUGIN_CONFIG_BASE = `${PREFIX}/v1/plugin-config`;
const SESSIONS_ROOT = `${PREFIX}/v1/sessions`;
const SPEECH_ROOT = `${PREFIX}/v1/speech`;
const COMPANION_ROOT = `${PREFIX}/v1/companion`;
const COMPANION_TASKS_ROOT = `${COMPANION_ROOT}/tasks`;

// A Plan B host can retire the legacy companion memory surface while keeping
// the bridge (tasks, tools, approvals) alive. The new Chat/Work path uses
// MemOS for long-term memory; no second long-term memory store may be exposed.
const LEGACY_COMPANION_MEMORY_PATHS = new Set([
  `${COMPANION_ROOT}/memories`,
  `${COMPANION_ROOT}/memories/delete`,
  `${COMPANION_ROOT}/memories/clear`,
  `${COMPANION_ROOT}/context`,
  `${COMPANION_ROOT}/export`,
  `${COMPANION_ROOT}/recall`,
  `${COMPANION_ROOT}/recall/bind`,
  `${COMPANION_ROOT}/recall/revoke`,
  `${COMPANION_ROOT}/phone-memory/bind`,
  `${COMPANION_ROOT}/phone-memory/rebind`,
]);

function legacyCompanionMemoryPath(path) {
  return LEGACY_COMPANION_MEMORY_PATHS.has(path) ||
    path.startsWith(`${COMPANION_ROOT}/recall/bindings/`);
}

// Keep 503 unavailable bodies lightweight so plugin-config.js and session-deletion.js
// can be lazily imported on their first matching request.
function sessionDeletionUnavailable(req) {
  try {
    const path = new URL(req.url ?? "/", "http://dsh-go.invalid").pathname;
    if (path === `${SESSIONS_ROOT}/deletion` || path === `${SESSIONS_ROOT}/delete`) {
      return { error: { code: "unavailable", message: "Safe session deletion is unavailable." } };
    }
  } catch {}
}

function pluginConfigUnavailable(req) {
  try {
    const path = new URL(req.url ?? "/", "http://dsh-go.invalid").pathname;
    if (path === PLUGIN_CONFIG_BASE || path.startsWith(`${PLUGIN_CONFIG_BASE}/`)) {
      return { v: 1, error: { code: "host-unavailable", message: "主机配置服务暂不可用，请稍后重试。" } };
    }
  } catch {}
}

function hasPersistedCompanionTasks(facility) {
  try {
    const raw = facility?.[ORIGINAL] ?? facility;
    const backendName = raw?.config?.routes?.companion_tasks ?? raw?.config?.backend;
    const backend = raw?.ctx?.storage?.backend?.get?.(backendName);
    const root = backend?.root;
    if (typeof root === "string" && root.length > 0) {
      return existsSync(join(root, "companion_tasks.json"));
    }
  } catch {}
  return typeof facility?.dshGoOpenCompanionTasks === "function";
}

/** `@scope/name/sub` -> `@scope/name`, `name/sub` -> `name`; paths and `cordis:` rows -> undefined. */
function packageOf(specifier) {
  if (typeof specifier !== "string" || specifier === "" || /^(\.|\/|file:|cordis:|[A-Za-z]:)/.test(specifier)) return undefined;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? (parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined) : parts[0];
}

function cachePath() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  return join(home, "cache", "dsh-go-bridge", "occupancy.json");
}

/** A right pane tab type (`sidebar.right.pane.tab(.title)` occupants): what it is called, how it opens. */
function sanitizeTab(t) {
  if (!isObject(t)) return undefined;
  const id = str(t.id, 214);
  const kind = str(t.kind, 214);
  if (id === undefined || kind === undefined) return undefined;
  const guide = (Array.isArray(t.guide) ? t.guide.slice(0, 20) : []).filter(isObject).map((g) => {
    const entry = { id: str(g.id, 214) ?? "", order: int(g.order) };
    const title = str(g.title, 256);
    if (title !== undefined) entry.title = title;
    return entry;
  }).filter((g) => g.id !== "");
  const out = { id, kind, guide };
  const title = str(t.title, 256);
  if (title !== undefined) out.title = title;
  if (t.multiple === true) out.multiple = true;
  return out;
}

/** One occupant in wire format; entries the page could not attribute to a package are dropped. */
function sanitizeOccupant(o) {
  if (!isObject(o)) return undefined;
  const pkg = str(o.package, 214);
  if (pkg === undefined || pkg === "" || pkg === name) return undefined;
  const out = {
    package: pkg,
    cell: str(o.cell, 256) ?? "",
    order: int(o.order),
    official: isOfficial(pkg),
    priority: int(o.priority),
    active: o.active === true,
  };
  const label = str(o.label, 256);
  if (label !== undefined) out.label = label;
  const registrant = str(o.registrant, 214);
  if (registrant !== undefined) out.registrant = registrant;
  const tab = sanitizeTab(o.tab);
  if (tab !== undefined) out.tab = tab;
  return out;
}

/** Validated occupancy report, or a status code. */
function parseReport(body) {
  if (!isObject(body) || !isObject(body.slots)) return 400;
  const bootRev = str(body.bootRev, 128);
  if (bootRev === undefined) return 400;
  const keys = Object.keys(body.slots);
  if (keys.length > MAX_SLOTS) return 413;
  const slots = {};
  for (const key of keys) {
    const list = body.slots[key];
    if (!SLOT_KEY.test(key) || !Array.isArray(list) || list.length > MAX_OCCUPANTS) return 400;
    const occupants = list.map(sanitizeOccupant).filter((o) => o !== undefined);
    if (occupants.length > 0) slots[key] = occupants;
  }
  const report = { bootRev, reportedAt: Date.now(), slots };
  const attribution = str(body.attribution, 16);
  if (attribution !== undefined) report.attribution = attribution;
  if (typeof body.unresolved === "number") report.unresolved = int(body.unresolved);
  return report;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    if (req.aborted || req.destroyed) return reject(new Error("request body was interrupted"));
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) over = true;
      else if (!over) chunks.push(chunk);
    });
    req.on("end", () => (over ? reject(Object.assign(new Error("body too large"), { status: 413 })) : resolve(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function send(res, status, body) {
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  const text = typeof body === "string" ? `${body}\n` : JSON.stringify(body);
  headers["content-type"] = typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
  res.writeHead(status, headers);
  res.end(text);
}

/** Owner admission for bridge routes, retaining the legacy Connection verdict. */
function rejectionOf(ctx, req, peer) {
  const admission = requestAdmission(ctx, req, peer);
  if (admission !== undefined) {
    return admission.rejection ?? (admission.peer.principal.kind === "owner" ? undefined : 403);
  }
  const connection = ctx.get("connection");
  if (connection === undefined) return 503;
  return connection.requestRejection(req);
}

/**
 * Fallback guard for webservers without the dsh-app route-guard patch: wraps every route
 * already in the tables and every later registration. Returns the guard state.
 */
function installFallbackGuard(webCtx, open) {
  // New Connection hosts own route authentication in WebServer, including
  // anonymous resources and the Peer passed to HTTP/upgrade handlers.
  const nativeAdmission = connection => typeof connection?.admit === "function"
    && typeof connection.requestRejection !== "function";
  if (nativeAdmission(webCtx.get("connection"))) return () => "native";
  const raw = webCtx.webServer[ORIGINAL] ?? webCtx.webServer;
  if (typeof raw.dshGoRouteRejection === "function") return () => "patched";
  if (raw[GUARDED]) return () => "bridge";
  let mode = "bridge";
  let undo;
  const openSet = new Set(open);
  const wrapHttp = (route) => {
    if (route[GUARDED] || openSet.has(`${route.kind} ${route.path}`)) return route;
    return {
      ...route,
      [GUARDED]: route,
      handler: async (req, res, peer) => {
        const status = rejectionOf(webCtx, req);
        if (status !== undefined) {
          const unavailable = status === 503 && (sessionDeletionUnavailable(req) || pluginConfigUnavailable(req));
          res.writeHead(status, { "cache-control": "no-store", "content-type": unavailable ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", "x-dsh-go-guard": "reject" });
          res.end(req.method === "HEAD" ? undefined : unavailable ? JSON.stringify(unavailable) : `${STATUS_CODES[status]}\n`);
          return;
        }
        return route.handler(req, res, peer);
      },
    };
  };
  const wrapUpgrade = (route) => {
    if (route[GUARDED] || openSet.has(`upgrade ${route.path}`)) return route;
    return {
      ...route,
      [GUARDED]: route,
      handler: (req, socket, head, peer) => {
        const status = rejectionOf(webCtx, req);
        if (status === undefined) return route.handler(req, socket, head, peer);
        socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\nX-Dsh-Go-Guard: reject\r\n\r\n`);
      },
    };
  };
  const rewrap = (table, wrap) => {
    for (const [path, route] of table) table.set(path, wrap(route));
  };
  const unwrap = (table) => {
    for (const [path, route] of table) if (route[GUARDED] && route[GUARDED] !== true) table.set(path, route[GUARDED]);
  };
  webCtx.effect(() => {
    rewrap(raw.exact, wrapHttp);
    rewrap(raw.prefixes, wrapHttp);
    rewrap(raw.upgrades, wrapUpgrade);
    const register = raw.register;
    const registerUpgrade = raw.registerUpgrade;
    raw.register = function (route) { return register.call(this, wrapHttp(route)); };
    raw.registerUpgrade = function (route) { return registerUpgrade.call(this, wrapUpgrade(route)); };
    raw[GUARDED] = true;
    let active = true;
    return undo = () => {
      if (!active) return;
      active = false;
      delete raw.register;
      delete raw.registerUpgrade;
      delete raw[GUARDED];
      unwrap(raw.exact);
      unwrap(raw.prefixes);
      unwrap(raw.upgrades);
    };
  }, "dsh-go-bridge: fallback route guard");
  webCtx.inject(["connection"], (connected) => {
    if (!nativeAdmission(connected.get("connection"))) return;
    undo();
    mode = "native";
  });
  return () => mode;
}

function packageList(ctx, graph) {
  const packages = new Map();
  for (const entry of graph?.entries ?? []) {
    if (typeof entry?.id === "string") packages.set(entry.id, { name: entry.id, hasClient: true, rev: entry.rev ?? null, official: isOfficial(entry.id) });
  }
  try {
    for (const entry of ctx.get("loader")?.entries() ?? []) {
      if (entry.disabled || entry.fiber === undefined) continue;
      const pkg = packageOf(entry.options?.name);
      if (pkg !== undefined && !packages.has(pkg)) packages.set(pkg, { name: pkg, hasClient: false, rev: null, official: isOfficial(pkg) });
    }
  } catch (error) {
    ctx.logger?.warn?.(error);
  }
  return [...packages.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function apply(ctx, config) {
  const options = isObject(config) ? config : {};
  const ownerSettings = ownerPolicy();
  const preparationIndexPath=join(process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'),'dsh-go','muse-tasks.json');
  const preparationCwd=agent=>isPreparationCwd(preparationIndexPath,agent?.session?.header?.cwd);
  ctx.provide('zyOwnerPolicy',ownerSettings);
  let currentTasks;
  let nativeWorkTurnKind=()=> 'unknown';
  const commandIsolation=installCommandIsolation(ctx,{
    verifiedAgent:agent=>!!agent?.session&&typeof agent.id==='string'&&ctx.get('agents')?.get?.(agent.id)===agent,
    policyRevision:()=>ownerSettings.snapshot().revision,
    home:process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'),
    // The explicit native stage tool copies only a verified chosen input.
    // No live owner workspace is automatically mounted into a command.
    readRoot:()=>null,readInputs:()=>[],
    onScratchRedirect:exec=>currentTasks?.recordCommandRedirect?.(exec),
  });
  // Do not advertise never-authorized model process producers as if they
  // were ordinary tools. The native execution guard stays authoritative for
  // stale clients, own-scope peer registrations and dynamic MCP definitions.
  const commandMasks=new Map();
  function maskModelCommandTools(agent){
    if(!agent?.session||commandMasks.has(agent.id)||ctx.get('agents')?.get?.(agent.id)!==agent)return;
    try{
      const tools=agent.ctx.get('tools');
      if(typeof tools?.restrict!=='function')return;
      const hidden=[...isolatedModelHiddenTools,...(process.platform==='linux'?[]:['bash'])];
      const release=tools.restrict({deny:hidden});
      commandMasks.set(agent.id,{agent,release});
    }catch{/* pre-execution guard and explicit catalog still prevent unsafe use */}
  }
  ctx.on('agent/created',({agent})=>maskModelCommandTools(agent));
  ctx.on('agent/pre-step',({agent},next)=>{maskModelCommandTools(agent);return next();},{prepend:true});
  ctx.on('agent/disposed',({agent})=>{const mask=commandMasks.get(agent.id);if(mask?.agent===agent){commandMasks.delete(agent.id);try{mask.release();}catch{}}});
  ctx.effect(()=>()=>{for(const mask of commandMasks.values())try{mask.release();}catch{}commandMasks.clear();},'dsh-go model command visibility');
  const effectApproval=installManagedDeleteApproval(ctx,{
    mustConfirm:async agent=>agent?.session&&typeof agent.id==='string'&&ctx.get('agents')?.get?.(agent.id)===agent?true:null,
    policyRevision:()=>ownerSettings.snapshot().revision,
  });
  // The owner settings are the single live policy for both legacy Chat
  // capabilities and their real native tools. Only companion presets are
  // narrowed; Work/analysis keep their native permissions and approvals.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const action = nativeToolOwnerAction(exec?.name);
    if(!action)return next();
    const preset=ctx.get('agentPresets')?.presetForSession(exec.agent?.session);
    const companion=companionPresetOwnsNativeTools(preset,CHAT_PRESET,FULL_PRESET);
    if(companion&&ownerSettings.blocked(action))
      return {kind:'deny',reason:`主人已关闭此能力（${action}），未执行。`};
    return next();
  }, {prepend:true});
  // Native around-dispatch runs only after the original call's policy,
  // approval, and guards, and validates the returned value against its
  // captured output schema. For a controlled owner scope use the exact same
  // public implementation under the original native call identity. Keep
  // independent manual Work's native provider and permission flow unchanged.
  ctx.on('tools/execute',async(exec,next)=>{
    if(!isNativePublicTool(exec?.name)||ctx.get('zyControlPolicy')?.enabled!==true)return next();
    const preset=ctx.get('agentPresets')?.presetForSession(exec.agent?.session);
    let managed;
    if(preset==='standard'){
      // A real current owner claim is independent of old managed rows and
      // of the availability of the Chat task index. A derived or unknown
      // claim must not borrow the manual route merely because an index row
      // is absent. The owner's explicit global public switches still apply.
      const kind=nativeWorkTurnKind(exec.agent);
      if(kind==='manual'){
        const action=nativeToolOwnerAction(exec.name);
        if(action&&ownerSettings.blocked(action))return nativePublicCompatibility(exec,async()=>JSON.stringify({ok:false,kind:'owner_disabled',message:'主人已关闭该全局公开联网能力。'}));
        return next();
      }
      managed=kind==='derived'?true:undefined;
    }
    if(!nativePublicRouteRequired({name:exec.name,preset,chatPreset:CHAT_PRESET,fullPreset:FULL_PRESET,controlled:true,managed}))return next();
    const reg=ctx.get('tools');
    const routedExec={...exec,signal:AbortSignal.any([exec.signal,AbortSignal.timeout(Math.max(1,Math.min(45000,exec.definition?.timeoutMs??45000)))])};
    return nativePublicCompatibility(routedExec,async(name,args)=>{
      const tool=reg?.get?.(name,exec.agent);
      if(typeof tool?.execute!=='function')return JSON.stringify({ok:false,kind:'unavailable',message:'统一公开工具当前不可用，未调用原生外部供应商。'});
      return tool.execute(args,routedExec);
    });
  });
  const legacyCompanionMemory = options.legacyCompanionMemory !== false;
  ctx.provide("dshGoCompanionPolicy", Object.freeze({ legacyMemory: legacyCompanionMemory }));
  // One versioned persona for Chat and Work. It is configuration only: owner
  // authentication, tools and approvals remain DSH's permission flow, and
  // preferences/experiences remain the MemOS plugin's single memory store.
  let persona,personaProfile;
  try {
    persona = activePersona();
    personaProfile=createPersonaProfile({baseline:persona});
    if (persona.fallback) {
      ctx.logger?.warn?.(`dsh-go-bridge: persona ${persona.requested} unavailable; using baseline ${persona.id}: ${persona.fallbackReason}`);
    }
  } catch (error) {
    ctx.logger?.error?.(`dsh-go-bridge: persona registry cannot be loaded: ${error?.message ?? error}`);
  }
  if (persona) {
    const effective=()=>personaProfile.effective();
    // Preserve the existing UI-facing approval marker, but report the actual
    // owner source revision rather than the compatibility baseline forever.
    const live=Object.fromEntries(['id','version','name','identity','chatPrefix','nativeChatPrefix','responsibilities'].map(key=>[key,null]));
    for(const key of Object.keys(live))Object.defineProperty(live,key,{enumerable:true,get:()=>effective()[key]});
    Object.defineProperty(live,'approvalStatus',{enumerable:true,get:()=>personaProfile.snapshot().source.status});
    ctx.provide("dshGoPersona", Object.freeze(live));
    // Work is the DSH standard agent in this profile. The Chat preset keeps
    // its complete own persona from the same registry; companion-full keeps
    // its app-supplied profile persona. Sharing identity must not widen tools.
    const identityPresets = new Set(Array.isArray(options.identityPresets)
      ? options.identityPresets.filter((id) => typeof id === "string" && id.length > 0)
      : ["standard"]);
    if (identityPresets.size > 0) {
      ctx.inject(["systemPrompt"], (promptCtx) => {
        const prompt = promptCtx.get("systemPrompt");
        if (typeof prompt?.section !== "function") return;
        const base = typeof prompt.getSectionOrder === "function" ? prompt.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX") : 0;
        const order = Number.isFinite(base) ? base + 1 : 1;
        promptCtx.effect(() => prompt.section({
          name: "dsh-go:identity",
          order,
          interpolate: false,
          text: ({ agent } = {}) => {
            if (!agent) return "";
            const preset = ctx.get("agentPresets")?.presetForSession?.(agent.session);
            if (typeof preset !== "string" || !identityPresets.has(preset)) return "";
            const livePersona=effective();
            return preset === "standard" ? livePersona.nativeWorkIdentity : livePersona.identity;
          },
        }), "dsh-go-bridge: shared identity");
      });
    }
  }
  // Truthful execution contract for ordinary manual Work as well as Chat
  // and its native children. This explanation does not authorize a tool.
  ctx.inject(['systemPrompt'],scope=>{
    const prompt=scope.get('systemPrompt');if(typeof prompt?.section!=='function')return;
    scope.effect(()=>prompt.section({name:'dsh-go:command-isolation',order:2,interpolate:false,
      text:({agent}={})=>agent?'通用命令只在本会话安全隔离目录运行，不能直接改真实工作区、联网或以提权/其他执行器绕过。普通文件读写仍走原生文件工具。明确需要加工已有文件时，工具可见才用 zy_stage_command_file 投入隔离副本；实际命令成果用 zy_publish_command_file 创建新工作区文件，再独立读回或交付。原样复制已有资料用 zy_copy_file。无法安全执行的宿主修改给主人具体方案，由本人决定和操作。不将隔离输出误称宿主修改。':''}), 'dsh-go command isolation contract');
  });
  const persist = options.persist !== false;
  const open = [...DEFAULT_OPEN_ROUTES, ...(Array.isArray(options.openRoutes) ? options.openRoutes.filter((r) => typeof r === "string") : [])];
  let occupancy;
  if (persist) {
    try {
      const stored = JSON.parse(readFileSync(cachePath(), "utf8"));
      const saved = parseReport(stored);
      if (typeof saved === "object") occupancy = { ...saved, reportedAt: num(stored.reportedAt) };
    } catch {}
  }
  const save = (value) => {
    if (!persist) return;
    try {
      const path = cachePath();
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(`${path}.tmp`, JSON.stringify(value));
      renameSync(`${path}.tmp`, path);
    } catch (error) {
      ctx.logger?.warn?.(error);
    }
  };

  // External agent sessions: one hub for the bridge's lifetime, served over HTTP/WS and Remote.
  // Its sessions and DSH's talk to each other (agents/peers.js); agent hosts elsewhere reach DSH through ask.json.
  const ask = createDshAsk(() => ctx.get('sessionController'));
  ctx.effect(() => () => ask.close(), 'dsh-go-bridge: ask_dsh');
  // Peer tools bypass a preset's native tool allowlist (Chat's zy_read, zy-analysis's none),
  // so only the standard Work preset may receive them, even when an agent CLI is on PATH.
  const agentHost = mountAgentHost(ctx, {
    skips: agent => ctx.get('agentPresets')?.presetForSession(agent.session) !== 'standard',
  });
  const hostTerminals = mountHostTerminals(ctx);
  ctx.inject(['sessionController'], () => {
    void ask.publish().catch(error => ctx.logger?.warn?.(`ask_dsh discovery unavailable (${error?.code ?? 'failed'})`));
  });
  // Native plugin protocol: the service exists whenever the bridge runs (no cost without plugins).
  const native = new NativeCore(ctx, effectiveLimits(options.native), VERSION);
  ctx.effect(() => () => native.dispose(), "dsh-go-bridge: native core");
  ctx.provide("dshGo", native.service);
  let companionRecall;
  const phoneOwnership = mountCompanionPhoneOwnership(ctx);
  const chatRead = mountChatReadReceipts(ctx);
  const companionPrompt = createCompanionPromptContext({
    chatRead, phoneOwnership,
    isCurrent: agent => ctx.get('agents')?.get(agent.id) === agent &&
      ctx.get('agentPresets')?.presetForSession(agent.session) === FULL_PRESET,
    allowMemory: agent => legacyCompanionMemory && companionRecall?.allowsQueryContext(agent) === true,
  });
  ctx.provide('dshGoCompanionContext', companionPrompt);
  ctx.effect(() => () => companionPrompt.clear(), 'dsh-go-bridge: companion prompt context');
  const companionScreenLines = createCompanionScreenLines({ ctx });
  ctx.provide('dshGoCompanionScreenLines', companionScreenLines);
  ctx.effect(() => () => companionScreenLines.dispose(), 'dsh-go-bridge: companion screen lines');
  const ownerContext=mountOwnerContext(ctx,ownerSettings);
  ctx.on('agent/pre-step', async ({ agent,turn,signal }, next) => {
    let decision = await next();
    const preset = ctx.get('agentPresets')?.presetForSession(agent.session);
    if(!currentTasks&&preparationCwd(agent))return {kind:'reject'};
    if(preset==='dsh-go-companion'&&currentTasks?.preparationReportGate)decision=await currentTasks.preparationReportGate(agent,decision);
    const nativeNoticeIds=d=>d?.kind==='enter'?(d.messages??[]).filter(m=>m.source?.kind==='plugin:dsh-go-bridge'&&m.source.plugin==='dsh-go-bridge'&&m.source.form==='notice'&&typeof m.id==='string').map(m=>m.id):[];
    if (preset==='standard' && currentTasks?.prepareWork){
      const prepared=await currentTasks.prepareWork(agent,decision);
      // A1's true managed Work brief is a native plugin notice, not a
      // human user message. Restore the current relationship/rules only for
      // its exact durable original prompt anchor, never arbitrary notices.
      let assigned=currentTasks.hasPlan?.(agent)===true;
      const promptIds=nativeNoticeIds(prepared);
      if(!assigned&&promptIds.length){
        try{assigned=(await currentTasks.index.byNativeWorkPrompts(agent.id,promptIds)).length>0;}catch{}
      }
      return ownerContext.prepare(agent,turn,prepared,preset,{assigned,signal});
    }
    const prepared = preset === 'dsh-go-companion' && ctx.get('zyControlPolicy')?.enabled
      ? await control.prepare(agent,decision) : decision;
    let assigned=false;
    if(preset==='dsh-go-companion'&&prepared?.kind==='enter'){
      const ids=nativeNoticeIds(prepared).filter(id=>id.startsWith('zy-review-'));
      // Managed natural result review is the exact in-process owner task,
      // not a new input from the user or an independent permission grant.
      if(ids.length)try{assigned=(await currentTasks?.index.byBudgetReviews(agent.id,ids)??[]).length>0;}catch{}
      // Reuse actual owner-authorized native schedule delivery; never infer
      // ownership from reminder-looking user/web text.
      if(!assigned&&!prepared.messages.some(m=>m.source?.kind==='user')){
        const occurrences=prepared.messages.flatMap(parseScheduleDelivery);
        for(const e of occurrences){
          try{if((await verifyScheduleDelivery(ctx.get('schedule'),e,agent.id,{signal,waitMs:250})).ok){assigned=true;break;}}catch{}
        }
      }
    }
    return ownerContext.prepare(agent,turn,prepared,preset,{assigned,signal});
  });
  const isCompanion = agent => ctx.get('agentPresets')?.presetForSession(agent.session) === FULL_PRESET;
  // Only the exact task association, never another budget or model record.
  // A reattached automated worker remains distinguishable from a manual
  // Work session if the budget binding is absent or the budget file fails.
  // Internal-only lookup for MemOS source classification. No model-accessible
  // operation, no task text, no new store and no permission grant.
  ctx.provide('zyNativeWorkProvenanceLookup',async(sessionId,promptIds)=>
    await currentTasks?.index?.byNativeWorkPrompts?.(sessionId,promptIds)??[]);
  ctx.provide('zyNativeLearningEvidence',async(sessionId,turn,promptIds)=>{
    try{return await currentTasks?.learningEvidence?.(sessionId,turn,promptIds)??{v:1,kind:'unknown',reason:'native-evidence-unavailable'};}
    catch{return {v:1,kind:'unknown',reason:'native-evidence-unavailable'};}
  });
  // Public scope for native workers: use exact task/prompt identity and the
  // actual owner messages in its bound original Chat, not the generated goal.
  ctx.provide('zyPublicWorkScope',async(sessionId,promptIds)=>{
    if(!currentTasks?.index||!promptIds.length)return null;
    const associations=await currentTasks.index.byNativeWorkPrompts(sessionId,promptIds);
    if(!associations.length)return {kind:'manual'};
    if(associations.length!==1)return null;
    const row=await currentTasks.index.byId(associations[0].taskId);
    if(!row||row.work?.sessionId!==sessionId||!promptIds.includes(row.work.promptRequestId)||row.preparation)return null;
    if(!row.originChatMessageId){
      // Goal/scheduled Work already bound by the scheduler's real owner
      // policy uses its durable scoped brief, never a new model purpose.
      return {kind:'managed',text:row.scheduleDelivery||row.growthSnapshotId?row.goal:null};
    }
    // A newly admitted Work has an exact immutable native source-event
    // locator, independent of how far the long-lived original Chat has
    // progressed. Read only that event from live/cold storage and reverify
    // its owner/message/RPC identity. A short confirmation is not the goal.
    if(row.scopeOwner){
      const scope=row.scopeOwner,signal=AbortSignal.timeout(2500);let handle;
      try{
        const live=ctx.get('sessions')?.get?.(row.chat.sessionId);
        let records;
        if(live?.id===row.chat.sessionId&&typeof live.readEvents==='function'){
          records=await live.readEvents(scope.eventSeq,scope.eventSeq+1);
        }else{
          const storage=ctx.get('sessionPersistence');
          if(typeof storage?.open!=='function')return null;
          handle=await storage.open(row.chat.sessionId,'read',{signal});
          if(handle.header?.id!==row.chat.sessionId)return null;
          records=(await handle.read(scope.eventSeq,1,{signal})).events;
        }
        const e=Array.isArray(records)&&records.length===1?records[0]:null,m=e?.data,source=m?.source;
        if(e?.seq!==scope.eventSeq||e.type!=='user/message'||m?.role!=='user'||m.id!==scope.messageId||
          source?.kind!=='user'||typeof source.rpcId!=='string'||source.principal&&source.principal.kind!=='owner'||
          (source.principal?.id??'owner')!==scope.ownerId||createHash('sha256').update(source.rpcId).digest('hex')!==scope.eventRef)return null;
        const text=(m.content??[]).filter(b=>b?.type==='text').map(b=>b.text).join('\n');
        if(!text)return null;
        return {kind:'managed',text,targetUrls:links(text)};
      }catch{return null;}finally{try{await handle?.close?.();}catch{}}
    }
    // ownerEventIds is a recent context/provenance list, not a set of
    // simultaneous permissions. Prior unrelated refusal, private material
    // or old tasks must not be concatenated into the current admitted owner
    // request. Only explicit, already-resolved prior URL references can add
    // a narrowly scoped target, and only if their original message matches.
    const refs=(row.intentTargets??[]).filter(ref=>ref?.kind==='url'&&ref.source==='previous-owner-message'&&typeof ref.messageId==='string'&&row.ownerEventIds?.includes(ref.messageId));
    const ids=new Set([row.originChatMessageId,...refs.map(r=>r.messageId)]),found=new Map();
    const ctl=ctx.get('sessionController');if(!ctl?.events)return null;
    const address={kind:'session',sessionId:row.chat.sessionId};let before=null,through=null;
    for(let i=0;i<6;i++){
      const page=await ctl.events({address,maxMessages:100,...(before===null?{}:{beforeSeq:before,throughSeq:through})},AbortSignal.timeout(2500));
      if(!Array.isArray(page?.records))return null;
      if(i===0)through=page.cursor;else if(page.cursor!==through)return null;
      const records=page.records.map(r=>r.event).filter(e=>Number.isSafeInteger(e?.seq));
      for(const e of records){
        const m=e.data,s=m?.source;
        if(e.type!=='user/message'||!ids.has(m?.id)||s?.kind!=='user'||(s.principal&&s.principal.kind!=='owner'))continue;
        if(found.has(m.id))return null;
        found.set(m.id,{seq:e.seq,text:(m.content??[]).filter(b=>b?.type==='text').map(b=>b.text).join('\n')});
      }
      if(found.size===ids.size||page.hasMore===false||!records.length)break;
      const first=Math.min(...records.map(e=>e.seq));if(before!==null&&first>=before)return null;before=first;
    }
    if(!found.has(row.originChatMessageId))return null;
    const current=found.get(row.originChatMessageId);
    if(!current.text)return null;
    const targetUrls=refs.filter(ref=>{const prior=found.get(ref.messageId);return prior&&prior.seq<current.seq&&links(prior.text).includes(ref.url);}).map(ref=>ref.url);
    if(targetUrls.length!==refs.length)return null;
    return {kind:'managed',text:current.text,targetUrls};
  });
  ctx.provide('zyResearchBudgetSessionLookup',async sessionId=>{
    const row=await currentTasks?.index?.byBudgetWorkSession?.(sessionId);
    if(!row)return null;
    return {managed:true,grantId:row.budgetGrant.id,purpose:row.budgetGrant.purpose,promptRequestId:row.work.promptRequestId,
      requestId:row.requestId,selection:row.selection,terminal:row.phase==='submit_failed'||['completed','failed'].includes(row.lastStatus)};
  });
  // Exact native review notices refer to the same existing task index; the
  // budget hook rechecks the actual Chat model when a real request is sent.
  ctx.provide('zyResearchBudgetReviewLookup',async(sessionId,reviewIds)=>
    await currentTasks?.index?.byBudgetReviews?.(sessionId,reviewIds)??[]);
  ctx.inject(['tools'],scope=>includeBrowser(scope,()=>currentTasks));
  ctx.inject(['tools'],scope=>includeVerification(scope,()=>currentTasks));
  ctx.on('tools/execute',(exec,next)=>currentTasks?.copyObserve?currentTasks.copyObserve(exec,next):next());
  ctx.on('fs/observed',(target,observation,exec)=>currentTasks?.nativeMutationObserved?.(target,observation,exec));
  // Only an in-memory mark on the exact native session can stop a plan.
  // No task-index read, tool allowlist or permission override for manual Work.
  ctx.on('tools/pre-execute',(exec,next)=>currentTasks?.preparationToolGate?currentTasks.preparationToolGate(exec,next):preparationCwd(exec.agent)?{kind:'deny',reason:'主动准备的原生任务作用域尚未恢复，未执行。'}:next(),{prepend:true});
  ctx.on('tools/pre-execute',async(exec,next)=>{
    if(!currentTasks?.planStopped?.(exec))return next();
    // A verified direct reference to this call's own scratch is still
    // denied, but the actual command boundary records one safe correction
    // before the general outside-workspace error would end the plan.
    const scratchDenied=await commandIsolation.scratchGuard(exec);
    return scratchDenied??{kind:'deny',reason:'计划已停止或验收已结束，请按真实结果汇报。'};
  },{prepend:true});
  mountNativeWorkflowProjection(ctx);
  const orchestration=mountChatOrchestration(ctx);
  ctx.provide('zyForegroundYield',orchestration);
  const control = createControl(() => currentTasks, { ctx,getService: (name) => ctx.get(name),markWorkAccepted:orchestration.markAccepted });
  const growthAuthority=mountGrowthFeedbackContext(ctx,()=>currentTasks?.ownerGrowthFeedback);
  ctx.inject(['tools'],scope=>includeChatGrowth(scope,()=>growthAuthority,()=>currentTasks?.ownerGrowthOperation));
  const scopedSpaceAuthority=mountScopedSpaceAuthority(ctx);
  ctx.inject(['tools'],scope=>includeSpaceTools(scope,()=>growthAuthority,()=>scopedSpaceAuthority,()=>currentTasks));
  if(personaProfile)ctx.inject(['tools'],scope=>includePersonaGrowth(scope,personaProfile,()=>growthAuthority));
  ctx.provide('zyControl', control);
  ctx.inject(['tools'],scope=>includeChatControl(scope));
  ctx.inject(['tools'],scope=>includeHandbook(scope));
  ctx.inject(['tools'],scope=>{
    nativeWorkTurnKind=includeNativePublicTools(scope,{isPreparation:preparationCwd})??(()=> 'unknown');
  });
  ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => {
    if (ctx.get('agentPresets')?.presetForSession(agent.session) === 'dsh-go-companion')
      control.claim(agent, message, turn);
    if (isCompanion(agent)) companionPrompt.claim(agent, message, turn);
  });
  ctx.on('agent/inbox/discarded', ({ agent, message }) => companionPrompt.discard(agent, message));
  const reviewRecovery = createReviewRecovery({
    getTasks:()=>currentTasks,
    isActiveChat:sid=>{
      const agent=ctx.get('agents')?.get(sid);
      return Boolean(agent&&ctx.get('agentPresets')?.presetForSession(agent.session)==='dsh-go-companion');
    },
    onError:()=>console.warn('zy-control: review unavailable'),
  });
  ctx.effect(()=>()=>reviewRecovery.dispose(),'dsh-go-bridge: scoped review recovery');
  const usage = createUsage();
  ctx.on('session/event', (session, event) => {
    usage.observe(event);
    control.observe(session,event);
    if (event.type === 'user/message') companionPrompt.commit(session, event.data, event.time);
    if (event.type === 'turn/end') {
      currentTasks?.finishPlan?.(session);
      control.end(session);
      companionPrompt.end(session);
      const preset=ctx.get('agentPresets')?.presetForSession(session);
      // Only exact native source sessions can need these reads. A Chat end
      // reconciles its own notices & pending workers in one scoped pass; a
      // native Work end reviews only associated tasks, never unrelated Chat.
      if(preset==='dsh-go-companion')reviewRecovery.chat(session.id);
      else if((preset==='standard'||preset==='zy-analysis')&&ctx.get('zyControlPolicy')?.enabled)
        reviewRecovery.work(session.id);
    }
  });
  // The original Chat may attach or become idle after a worker ended while
  // it was inactive; re-use the same coalesced scoped path. No global scan
  // on arbitrary turns; the existing startup recovery remains global once.
  ctx.on('api-session/added',summary=>{if(summary?.agentAvailable)reviewRecovery.chat(summary.sessionId);});
  ctx.on('api-session/status',(sid,running)=>{if(running===false)reviewRecovery.chat(sid);});
  ctx.on('agent/disposed', ({ agent }) => companionPrompt.retire(agent));
  const companionSignals = createCompanionSignals(ctx);
  ctx.effect(() => () => companionSignals.dispose(), "dsh-go-bridge: companion signals");
  // HTTP writes and engine admission share exactly one store/coordinator per
  // bridge generation. Missing or incompatible engine modules keep recall off.
  const companionStore = createCompanionStore();
  const companionContexts = createRecallContexts();
  let recallDisposed = false;
  const loadRecallAdapter = () => {
    if (recallDisposed) return undefined;
    return import("./companion/recall-engine.js")
      .then((module) => recallDisposed ? undefined : module.createRecallEngineAdapter(ctx, { contexts: companionContexts }))
      .then((adapter) => {
        if (!recallDisposed && adapter) ctx.provide("dshGoCompanionRecallEngine", adapter);
        return recallDisposed ? undefined : adapter;
      }).catch(() => undefined);
  };
  companionRecall = createRecallCoordinator({ store: companionStore, adapter: loadRecallAdapter, promptContext: companionPrompt });
  companionRecall.registerContext = companionContexts.registerContext;
  ctx.provide("dshGoCompanionRecall", companionRecall);
  ctx.effect(() => () => {
    recallDisposed = true;
    companionRecall.dispose();
    companionContexts.dispose();
  }, "dsh-go-bridge: companion recall");
  ctx.on("internal/plugin", () => native.markDirty());
  let pluginConfig;
  ctx.on("internal/status", (fiber) => { native.markDirty(); pluginConfig?.statusChanged(fiber); });

  let activeTaskCtx;
  let taskMount;
  const ensureCompanionTasks = () => {
    if (!activeTaskCtx) return Promise.resolve();
    const targetCtx = activeTaskCtx;
    return taskMount ??= import("./companion/task-service.js")
      .then(({ activateCompanionTasks }) => activeTaskCtx === targetCtx ? activateCompanionTasks(targetCtx) : undefined)
      .catch(() => {});
  };
  ctx.inject(["storageDomain", "fs", "agents", "sessions", "sessionPersistence"], (taskCtx) => {
    activeTaskCtx = taskCtx;
    taskMount = undefined;
    taskCtx.effect(() => () => {
      if (activeTaskCtx === taskCtx) { activeTaskCtx = undefined; taskMount = undefined; }
    }, "dsh-go-bridge: companion tasks gate");
    if (hasPersistedCompanionTasks(taskCtx.get("storageDomain"))) {
      void ensureCompanionTasks();
    }
  });

  ctx.inject(["webServer"], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.tapIndex(injectPromiseWithResolvers),
      "dsh-go-bridge: browser Promise.withResolvers");
    webCtx.effect(() => webCtx.webServer.tapIndex(injectArrayCopies),
      "dsh-go-bridge: browser array copies");
    const routeGuardMode = options.guardRoutes === false ? () => "off" : installFallbackGuard(webCtx, open);

    // Guard self-test: a credential-less request to an unauthenticated route registered like any
    // plugin route must be refused before its handler runs. Measured, never assumed, because the
    // app opens local web islands only when this holds.
    let canaryHits = 0;
    let guardProbe;   // { at, ok }
    webCtx.effect(() => webCtx.webServer.register({
      kind: "exact",
      path: CANARY,
      handler: (req, res) => {
        canaryHits++;
        send(res, 204);
      },
    }), "dsh-go-bridge: guard canary");
    const probeGuard = async () => {
      if (guardProbe !== undefined && Date.now() - guardProbe.at < GUARD_PROBE_TTL_MS) return guardProbe.ok;
      const before = canaryHits;
      let status = 0;
      try {
        const url = new URL(CANARY, webCtx.webServer.getOrigin());
        status = await new Promise((resolve) => {
          const fetchOwn = url.protocol === "https:" ? httpsGet : httpGet;
          const req = fetchOwn(url, { agent: false, timeout: 3000, rejectUnauthorized: false }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on("timeout", () => req.destroy());
          req.on("error", () => resolve(0));
        });
      } catch (error) {
        webCtx.logger?.warn?.(error);
      }
      const ok = (status === 401 || status === 403) && canaryHits === before;
      guardProbe = { at: Date.now(), ok };
      return ok;
    };

    const inventory = async () => {
      let graph;
      try {
        graph = webCtx.get("clientModules")?.graph();
      } catch (error) {
        webCtx.logger?.warn?.(error);
      }
      const currentRev = typeof graph?.rev === "string" ? graph.rev : null;
      return {
        v: 1,
        bridge: VERSION,
        release: isObject(graph?.release) ? graph.release : null,
        // bootRev names the boot graph the occupancy table was taken from; currentRev is the
        // graph a page loaded now would boot (they differ after a plugin change -> probe).
        ...(occupancy === undefined ? {} : { bootRev: occupancy.bootRev }),
        currentRev,
        packages: packageList(webCtx, graph),
        slots: occupancy === undefined ? null : occupancy.slots,
        occupancy: occupancy === undefined ? null : {
          reportedAt: occupancy.reportedAt,
          stale: occupancy.bootRev !== currentRev,
          ...(occupancy.attribution === undefined ? {} : { attribution: occupancy.attribution }),
          ...(occupancy.unresolved === undefined ? {} : { unresolved: occupancy.unresolved }),
        },
        routeGuard: await probeGuard(),
        routeGuardMode: routeGuardMode(),
      };
    };

    const museTaskRoutes = createMuseTaskRoutes(webCtx, { send, readBody,getMainChat:()=>mainChat, nativeCommandCapability:(agent,options)=>companionSignals.commandEvidence(agent,options), nativeWriteCapability:(agent,options)=>companionSignals.writeEvidence(agent,options),nativeManualCopyScope:agent=>!isCompanion(agent)&&nativeWorkTurnKind(agent)==='manual',nativeOwnerWorkKind:agent=>!isCompanion(agent)?nativeWorkTurnKind(agent):'unknown',commandArtifacts:()=>commandIsolation });
    currentTasks = museTaskRoutes;
    museTaskRoutes.browser?.setPolicy?.(ownerSettings.snapshot());
    const browserViewer=()=>museTaskRoutes.browser?.viewer;
    webCtx.effect(()=>webCtx.webServer.registerUpgrade({
      path:'/dsh-go/v1/browser/live',
      handler:(req,socket,head,peer)=>{
        if(rejectionOf(webCtx,req,peer)!==undefined)return socket.destroy();
        if(!browserViewer())return socket.destroy();
        browserViewer().upgrade(req,socket,head,requestAdmission(webCtx,req,peer)?.peer);
      }
    }),'dsh-go-bridge: browser viewer');
    const workAdapter = createMuseWorkAdapter({ webCtx, museTaskRoutes });
    // Resolve the live plugin and owner switch on every read, including
    // after recall / immediately before preparation. Never accept a caller's
    // namespace, or silently read a legacy viewer after permission revocation.
    const growthMemory=(input,signal)=>{
      if(ownerSettings.blocked('memory-search'))throw Error('owner-memory-disabled');
      const svc=webCtx.get('zyCuratedMemory');
      if(typeof svc?.growth!=='function')throw Error('native-memos-not-ready');
      return svc.growth(input,signal);
    };
    const mainChat = createOwnerMainChat({home:process.env.DSH_HOME?.trim()||join(homedir(),'.dsh'),controller:()=>webCtx.get('sessionController')});
    const zyLifeRoutes = createZyLifeRoutes(webCtx, {
      validateSpaceSchedule: createSpaceScheduleValidator({webCtx,mainChat}),
      runtimeInspector:()=>inspectRuntimeCapabilities(webCtx,{routes:museTaskRoutes,mainChat,ownerPolicy:ownerSettings}),
      send,
      readBody,
      generator: createZyLifeGenerator({
        webCtx,
        officialPaths: (process.env.ZY_LIFE_OFFICIAL_PATHS??"").split(",").map(x=>x.trim()),
        growthMemory,
      }),
      ideaGenerator: createIdeaEngine({
        webCtx,
        growthMemory,
        personaGrowthEvidence:async()=>{
          if(!personaProfile?.snapshot()?.growth.enabled||ownerSettings.blocked('memory-search'))return [];
          return (await webCtx.get('zyCuratedMemory')?.list({limit:3}))?.entries??[];
        },
      }),
      personaGrowthCommit:async proposal=>{
        if(!personaProfile?.snapshot()?.growth.enabled||ownerSettings.blocked('memory-search'))return;
        await personaProfile.propose(proposal,webCtx.get('zyCuratedMemory'));
      },
      signalProbe: createIdeaSignalProbe({
        home: process.env.DSH_HOME?.trim() || undefined,
        growthMemory,
      }),
      ideaCapabilities: () => defaultIdeaCapabilities({ webCtx, workAdapter }),
      workAdapter,
      modelInspector: createHostModelInspector({ webCtx }),
      goalPlanner: createGoalPlanner({ webCtx }),
      goalVerifier: createGoalPlanner({ webCtx }),
      // The existing Ideas scheduler makes the value decision. The exact
      // owner context/source is re-read before each native prepare step.
      preparationSourceVerifier:async origin=>{
        const {verifyProactivePreparationSource}=await import('./zy-life/owner-memory.js');
        if(typeof verifyProactivePreparationSource!=='function')return {ok:false};
        return verifyProactivePreparationSource({growthMemory,origin,signal:AbortSignal.timeout(4000)});
      },
      preparationPolicy:()=>!ownerSettings.blocked('memory-search')&&!ownerSettings.blocked('standard-work'),
      isPreparationBusy:()=>{
        try {const agents=webCtx.get('agents');return typeof agents?.list!=='function'||agents.list().some(a=>a.status==='running');}
        catch{return true;}
      },
      goalPolicy: createGoalPolicyAdapter(),
      deliverableReader: createWorkspaceDeliverableReader({ webCtx }),
    });
    museTaskRoutes.feedDiscussion=zyLifeRoutes.discussion;
    museTaskRoutes.ownerGrowthFeedback=zyLifeRoutes.ownerGrowthFeedback;
    museTaskRoutes.ownerGrowthOperation=zyLifeRoutes.ownerGrowthOperation;
    museTaskRoutes.ownerSpaceServiceFor=zyLifeRoutes.ownerSpaceServiceFor;
    museTaskRoutes.ownerSpaceMainChat=mainChat;
    museTaskRoutes.setPreparationAuthority?.(zyLifeRoutes.preparationAuthority);
    // Startup recovery for review admission (same createReview rules; no new message queue).
    const reviewRetryTimer = setTimeout(() => {
      try { currentTasks?.retryReviews?.().catch(() => {}); } catch { /* ignore */ }
    }, 5_500);
    reviewRetryTimer.unref?.();
    webCtx.effect(() => () => clearTimeout(reviewRetryTimer), 'dsh-go-bridge: review startup recovery');
    const messageSearch=createOwnerMessageSearch({ctx:webCtx,mainChat,taskIndex:()=>museTaskRoutes.index});
    webCtx.effect(()=>()=>messageSearch.dispose(),'dsh-go-bridge: owner native message search');
    const nativeRoutes = createNativeRoutes(native, { beginUsage: usage.beginPlugin });
    const execHostRoutes = createExecHostRoutes(webCtx, { enabled: options.appExecHosts === true, send });
    const agentRoutes = createAgentRoutes({ send, getHub: agentHost.getHub });
    let webDisposed = false;
    let pluginConfigPromise;
    let sessionDeletionPromise;
    let speechRoutes;
    let speechRoutesPromise;
    let companionRoutes;
    let companionRoutesPromise;
    const getPluginConfig = () => pluginConfigPromise ??= import("./plugin-config.js")
      .then(({ createPluginConfig }) => {
        const service = createPluginConfig(webCtx, { readBody, send });
        if (!webDisposed) pluginConfig = service;
        return service;
      })
      .catch((error) => { pluginConfigPromise = undefined; throw error; });
    const getSessionDeletion = () => sessionDeletionPromise ??= import("./session-deletion.js")
      .then(({ createSessionDeletion }) => createSessionDeletion(webCtx, { readBody, send }))
      .catch((error) => { sessionDeletionPromise = undefined; throw error; });
    const getSpeechRoutes = () => speechRoutesPromise ??= import("./speech.js")
      .then(({ createSpeechRoutes }) => {
        const routes = createSpeechRoutes(webCtx, { send, fetch: options.speech?.fetch, apiKeyEnv: options.speech?.apiKeyEnv });
        if (webDisposed) routes.dispose();
        else speechRoutes = routes;
        return routes;
      })
      .catch((error) => { speechRoutesPromise = undefined; throw error; });
    const getCompanionRoutes = () => companionRoutesPromise ??= import("./companion/routes.js")
      .then(({ createCompanionRoutes }) => {
        const routes = createCompanionRoutes({ send, store: companionStore, recall: companionRecall, signals: companionSignals, ctx: webCtx, promptContext: companionPrompt, legacyMemory: legacyCompanionMemory });
        if (webDisposed) routes.dispose();
        else companionRoutes = routes;
        return routes;
      })
      .catch((error) => { companionRoutesPromise = undefined; throw error; });
    webCtx.effect(() => () => {
      webDisposed = true;
      pluginConfig = undefined;
      speechRoutes?.dispose();
    }, "dsh-go-bridge: speech routes");
    webCtx.effect(() => () => { companionRoutes?.dispose(); }, 'dsh-go-bridge: companion auxiliary requests');
    webCtx.effect(() => () => nativeRoutes.dispose(), "dsh-go-bridge: native routes");
    webCtx.effect(() => () => execHostRoutes.dispose(), 'dsh-go-bridge: execution host channel');
    webCtx.effect(() => () => agentRoutes.dispose(), 'dsh-go-bridge: agent routes');
    webCtx.effect(() => webCtx.webServer.registerUpgrade({
      path: AGENTS_CHANNEL_PATH,
      handler: (req, socket, head, peer) => {
        const rejection = rejectionOf(webCtx, req, peer);
        if (rejection !== undefined) {
          socket.end(`HTTP/1.1 ${rejection} ${STATUS_CODES[rejection]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          return;
        }
        agentRoutes.upgrade(req, socket, head, requestAdmission(webCtx, req, peer)?.peer);
      },
    }), 'dsh-go-bridge: agent channel upgrade');
    webCtx.effect(() => webCtx.webServer.registerUpgrade({
      path: EXEC_HOST_CHANNEL_PATH,
      handler: (req, socket, head, peer) => {
        const rejection = rejectionOf(webCtx, req, peer);
        if (rejection !== undefined) {
          socket.end(`HTTP/1.1 ${rejection} ${STATUS_CODES[rejection]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          return;
        }
        execHostRoutes.upgrade(req, socket, head, requestAdmission(webCtx, req, peer)?.peer);
      },
    }), 'dsh-go-bridge: execution host upgrade');
    webCtx.effect(() => webCtx.webServer.registerUpgrade({
      path: STREAM_PATH,
      handler: (req, socket, head, peer) => {
        const rejection = rejectionOf(webCtx, req, peer);
        if (rejection !== undefined) {
          socket.end(`HTTP/1.1 ${rejection} ${STATUS_CODES[rejection]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
          return;
        }
        nativeRoutes.upgrade(req, socket, head);
      },
    }), "dsh-go-bridge: native stream");

    const handleSessionModel = async (req, res, preset) => {
      if (req.method !== "POST") return send(res, 405, { error: { code: "method-not-allowed", message: "method not allowed" } });
      const admission = requestAdmission(webCtx, req);
      if (admission === undefined) return send(res, 503, { error: { code: "chat-model/unavailable", message: "Chat session services are unavailable" } });
      if (admission.peer?.principal?.kind !== "owner") return send(res, admission.rejection ?? 403, { error: { code: "chat-model/forbidden", message: "Chat model selection requires the host owner" } });
      if (String(req.headers["content-type"] ?? "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        req.resume();
        return send(res, 415, { error: { code: "chat-model/content-type", message: "Content-Type must be application/json" } });
      }
      let body;
      try {
        body = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8"));
      } catch (error) {
        const tooLarge = error?.status === 413;
        return send(res, tooLarge ? 413 : 400, { error: { code: tooLarge ? "chat-model/too-large" : "chat-model/invalid-request", message: tooLarge ? "Chat model request is too large" : "Chat model request is not JSON" } });
      }
      const sessionId = body?.sessionId;
      const model = body?.model;
      if (typeof sessionId !== "string" || !contextId(sessionId) ||
          !model || typeof model !== "object" ||
          typeof model.provider !== "string" || !contextId(model.provider) ||
          typeof model.model !== "string" || !contextId(model.model) ||
          (model.reasoningEffort !== undefined && (typeof model.reasoningEffort !== "string" || !contextId(model.reasoningEffort)))) {
        return send(res, 400, { error: { code: "chat-model/invalid-request", message: "A Chat session and model are required" } });
      }
      const controller = webCtx.get("sessionController");
      const presets = webCtx.get("agentPresets");
      if (typeof controller?.resolveAgent !== "function" || typeof presets?.presetForSession !== "function") {
        return send(res, 503, { error: { code: "chat-model/unavailable", message: "Chat session services are unavailable" } });
      }
      let found;
      try {
        found = await controller.resolveAgent(sessionId);
      } catch (error) {
        return send(res, error?.code === "session/not-found" ? 404 : 409, { error: { code: error?.code === "session/not-found" ? "chat-model/session-not-found" : "chat-model/session-unavailable", message: "The Chat session is unavailable" } });
      }
      if (!found?.agent) return send(res, 404, { error: { code: "chat-model/session-not-found", message: "The Chat session is unavailable" } });
      const agent = found.agent;
      if (presets.presetForSession(agent.session) !== preset) {
        if (preset === "standard") return send(res, 409, { error: { code: "work-model/wrong-session", message: "Expected a standard Work session" } });
        return send(res, 409, { error: { code: "chat-model/wrong-session", message: "Selection-only model changes are limited to the Chat preset" } });
      }
      const llm = (agent.loopCtx ?? agent.ctx)?.get("llm");
      if (typeof llm?.resolveCallConfig !== "function" || typeof agent.model?.select !== "function") {
        return send(res, 409, { error: { code: "chat-model/unavailable", message: "Chat model selection is unavailable on this session" } });
      }
      const selection = {
        provider: model.provider,
        model: model.model,
        ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
      };
      try {
        await llm.resolveCallConfig(selection);
      } catch (error) {
        return send(res, 409, { error: { code: "chat-model/model-unavailable", message: typeof error?.message === "string" ? error.message.slice(0, 400) : "The Chat model is unavailable" } });
      }
      if (webCtx.get("agents")?.get(sessionId) !== agent) {
        return send(res, 409, { error: { code: "chat-model/session-changed", message: "The Chat session changed while selecting a model" } });
      }
      // Deliberately use agent.model.select rather than session/selectModel:
      // the DSH controller also saves the next-session default, which would
      // make a Chat choice leak into Work/Host defaults.
      agent.model.select(selection);
      return send(res, 200, { v: 1, sessionId, model: agent.model.current() ?? selection });
    };

    const handler = async (req, res, peer) => {
      const rejection = rejectionOf(webCtx, req, peer);
      if (rejection !== undefined) return send(res, rejection, rejection === 503 && (sessionDeletionUnavailable(req) || pluginConfigUnavailable(req)) || STATUS_CODES[rejection]);
      const url = new URL(req.url ?? "/", "http://dsh-go.invalid");
      const path = url.pathname;
      if(path==='/dsh-go/v1/zy/owner-effect-confirm'){
        if(requestAdmission(webCtx,req,peer)?.peer?.principal?.kind!=='owner')return send(res,403,{error:'denied'});
        if(req.method!=='POST')return send(res,405,{error:'method-not-allowed'});
        res.setHeader('Cache-Control','no-store');
        let input;try{input=JSON.parse((await readBody(req,4096)).toString('utf8'));}catch{return send(res,400,{error:'invalid-request'});}
        const result=effectApproval.confirm(input);return send(res,result.status,result.body);
      }
      if(path==='/dsh-go/v1/owner-budget')return ownerBudgetRoute({webCtx,req,res,isOwner:requestAdmission(webCtx,req,peer)?.peer?.principal?.kind==='owner',send,readBody});
      if(path==='/dsh-go/v1/zy/owner-intents'){
        if(requestAdmission(webCtx,req,peer)?.peer?.principal?.kind!=='owner')return send(res,403,{error:'denied'});
        if(req.method!=='GET'&&req.method!=='HEAD')return send(res,405,{error:'method-not-allowed'});
        res.setHeader('Cache-Control','no-store');
        return send(res,200,await readOwnerIntentSnapshot({ctx:webCtx,mainChat,policy:ownerSettings,admissionProjection:museTaskRoutes.admissionProjection,signal:AbortSignal.timeout(5000)}));
      }
      if(path==='/dsh-go/v1/zy/main-chat')return ownerMainChatRoute({req,res,url,isOwner:requestAdmission(webCtx,req,peer)?.peer?.principal?.kind==='owner',service:mainChat,send,readBody});
      if(path==='/dsh-go/v1/zy/message-search')return ownerMessageSearchRoute({req,res,isOwner:requestAdmission(webCtx,req,peer)?.peer?.principal?.kind==='owner',service:messageSearch,send,readBody});
      if(path==='/dsh-go/v1/zy/approval-history')return ownerApprovalHistoryRoute({req,res,url,isOwner:requestAdmission(webCtx,req,peer)?.peer?.principal?.kind==='owner',controller:webCtx.get('sessionController'),send});
      if (path === '/dsh-go/v1/zy/persona'||path === '/dsh-go/v1/zy/memory'||path === '/dsh-go/v1/zy/memory-forget-confirm') {
        return ownerIdentityRoute({path,url,req,res,isOwner:requestAdmission(webCtx,req,peer)?.peer?.principal?.kind==='owner',profile:personaProfile,ownerPolicy:ownerSettings,getMemory:()=>webCtx.get('zyCuratedMemory'),send,readBody});
      }
      if(path==='/dsh-go/v1/zy/skill-learning'){
        if(requestAdmission(webCtx,req,peer)?.peer?.principal?.kind!=='owner')return send(res,403,{error:'denied'});
        res.setHeader('Cache-Control','no-store');
        const svc=webCtx.get('zyCuratedMemory');
        if(typeof svc?.learning!=='function')return send(res,503,{ok:false,code:'learning-unavailable'});
        try{
          let input={action:'list',offset:Number(url.searchParams.get('offset')??0)};
          if(req.method==='POST'){
            if(req.headers['content-type']?.split(';')[0]!=='application/json')return send(res,415);
            input=JSON.parse((await readBody(req,16*1024)).toString('utf8'));
            if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['action','id','expectedRevision','confirm','name','guide'].includes(k)))
              return send(res,400,{ok:false,code:'invalid-action'});
          }else if(req.method!=='GET')return send(res,405);
          const result=await svc.learning(input);
          return send(res,result.ok?200:result.code==='version-conflict'?409:result.code==='not-found'?404:400,{v:1,...result});
        }catch{return send(res,503,{v:1,ok:false,code:'learning-unavailable'});}
      }
      if (path === '/dsh-go/v1/owner-policy') {
        res.setHeader('Cache-Control','no-store');
        if (requestAdmission(webCtx,req,peer)?.peer?.principal?.kind!=='owner') return send(res,403,{error:'denied'});
        const browser=museTaskRoutes.browser;
        const view=()=>({...ownerSettings.snapshot(),browserAvailable:!!browser?.setPolicy,searchRoutes:selectedSearchRoutes(webCtx.get('zyResearchBudget'),ownerSettings)});
        if(req.method==='GET')return send(res,200,view());
        if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!=='application/json')return send(res,405);
        try{
          const input=JSON.parse((await readBody(req,49152)).toString('utf8'));
          if(Array.isArray(input.searchProviders)&&input.searchProviders.some(id=>!selectedSearchRoutes(webCtx.get('zyResearchBudget'),ownerSettings).allowedProviders.includes(id)))throw Error('search route not allowed');
          ownerSettings.update(input,browser);
          return send(res,200,view());
        }catch(error){
          return send(res,error.message==='stale'?409:400,{error:'policy_not_saved'});
        }
      }
      if (execHostRoutes.handle(req, res, path)) return;
      if ((path === AGENTS_ROOT || path.startsWith(`${AGENTS_ROOT}/`)) && await agentRoutes.handle(req, res, path, url)) return;
      if (path === `${PREFIX}/v1/usage/collect`) {
        if (req.method !== "POST") return send(res, 405);
        if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return send(res, 403);
        const body = await readBody(req, 16).catch(() => null);
        if (body?.toString() !== "on" && body?.toString() !== "off") return send(res, 400);
        return send(res, 200, usage.pull(body.toString() === "on"));
      }
      if (path === `${SESSIONS_ROOT}/deletion` || path === `${SESSIONS_ROOT}/delete`) {
        if (await (await getSessionDeletion()).handle(req, res, path)) return;
      }
      if(browserViewer()&&path==='/dsh-go/v1/browser/screen'){
        if(req.method!=='GET'||requestAdmission(webCtx,req)?.peer?.principal?.kind!=='owner')return send(res,403,{error:'denied'});
        res.setHeader('Content-Type','application/octet-stream');
        res.setHeader('X-Content-Type-Options','nosniff');
        return res.end(museTaskRoutes.browser.screen);
      }
      if(browserViewer()&&(path==='/dsh-go/v1/browser/tasks'||path.startsWith('/dsh-go/v1/browser/tasks/'))){
        res.setHeader('Cache-Control','no-store');
        if(requestAdmission(webCtx,req)?.peer?.principal?.kind!=='owner')return send(res,403,{error:'denied'});
        try{return await museTaskRoutes.browserTasks(req,res,path);}
        catch{return send(res,503,{error:'browser_tasks_unavailable'});}
      }
      if(browserViewer()&&path==='/dsh-go/v1/browser/preview'){
        res.setHeader('Cache-Control','no-store');
        if(req.method!=='GET'||requestAdmission(webCtx,req)?.peer?.principal?.kind!=='owner')return send(res,403,{error:'denied'});
        const epoch=Number(url.searchParams.get('epoch'));
        if(!url.searchParams.has('epoch')||!Number.isSafeInteger(epoch)||epoch<0)return send(res,400,{error:'invalid_epoch'});
        try{
          const shot=await browserViewer().preview({taskId:url.searchParams.get('taskId'),browserId:url.searchParams.get('browserId'),epoch});
          return shot?send(res,200,shot):send(res,204);
        }catch{return send(res,409,{error:'browser_preview_unavailable'});}
      }
      if(browserViewer()&&path==='/dsh-go/v1/browser/control'){
        res.setHeader('Cache-Control','no-store');
        if(req.method!=='POST'||requestAdmission(webCtx,req)?.peer?.principal?.kind!=='owner'||
            req.headers['content-type']?.split(';')[0]!=='application/json')return send(res,403,{error:'denied'});
        try{
          const request=JSON.parse((await readBody(req,4096)).toString('utf8'));
          return send(res,200,await browserViewer().handle(request));
        }catch{return send(res,409,{error:'browser_control_unavailable'});}
      }
      if (path === PLUGIN_CONFIG_BASE || path.startsWith(`${PLUGIN_CONFIG_BASE}/`)) {
        if (req.method === "POST" && (req.aborted || (req.destroyed && !req.complete))) return;
        if (await (await getPluginConfig()).handle(req, res, path)) return;
      }
      if (path === SPEECH_ROOT || path === `${SPEECH_ROOT}/tts` || path === `${SPEECH_ROOT}/asr`) {
        if (await (await getSpeechRoutes()).handle(req, res, path)) return;
      }
      if (path === COMPANION_ROOT || path.startsWith(`${COMPANION_ROOT}/`)) {
        if (!legacyCompanionMemory && legacyCompanionMemoryPath(path)) {
          req.resume();
          return send(res, 410, {
            error: {
              code: "companion/legacy-memory-disabled",
              message: "Legacy companion long-term memory is disabled on this host; use MemOS.",
            },
          });
        }
        if (path === COMPANION_TASKS_ROOT || path.startsWith(`${COMPANION_TASKS_ROOT}/`)) {
          await ensureCompanionTasks();
        }
        if (await (await getCompanionRoutes()).handle(req, res, path)) return;
      }
      if (path === `${PREFIX}/v1/chat/model`) return await handleSessionModel(req, res, CHAT_PRESET);
      if (path === `${PREFIX}/v1/work/model`) return await handleSessionModel(req, res, "standard");
      if ((path === MUSE_TASKS_PATH || path.startsWith(`${MUSE_TASKS_PATH}/`)) && await museTaskRoutes.handle(req, res, path, url,peer)) return;
      if ((path === ZY_LIFE_ROOT || path.startsWith(`${ZY_LIFE_ROOT}/`)) && await zyLifeRoutes.handle(req, res, path, url, peer)) return;
      if (path.startsWith(`${PREFIX}/v1/`) && await nativeRoutes.handle(req, res, path, url)) return;
      if (path === `${PREFIX}/v1/capabilities`) {
        if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: { code: "method-not-allowed", message: "method not allowed" } });
        const capabilities = [...CAPABILITIES];
        if(mainChat)capabilities.push('zy-main-chat-v1');
        if(browserViewer())capabilities.push('zy-browser-experience-v1');
        capabilities.push('zy-approval-history-v1','zy-message-search-v1');
        if (hostTerminals.available()) capabilities.push('host-terminal');
        const policy=ctx.get('zyControlPolicy');
        if (policy?.enabled) {
          void policy.warm?.();
          capabilities.push('zy-control-v1');
        }
        return send(res, 200, { v: 1, bridge: VERSION, capabilities });
      }
      if (path === `${PREFIX}/v1/inventory`) {
        if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: { code: "method-not-allowed", message: "method not allowed" } });
        return send(res, 200, await inventory());
      }
      if (path === `${PREFIX}/v1/occupancy`) {
        if (req.method !== "POST") return send(res, 405, { error: { code: "method-not-allowed", message: "method not allowed" } });
        if (String(req.headers["content-type"]).split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          req.resume();
          return send(res, 415, { error: { code: "unsupported-media-type", message: "content-type must be application/json" } });
        }
        let report;
        try {
          report = parseReport(JSON.parse((await readBody(req, MAX_BODY)).toString("utf8")));
        } catch (error) {
          return send(res, error?.status ?? 400, { error: { code: error?.status === 413 ? "too-large" : "bad-request", message: error?.status === 413 ? "body too large" : "body is not JSON" } });
        }
        if (typeof report === "number") return send(res, report, { error: { code: report === 413 ? "too-large" : "bad-request", message: STATUS_CODES[report] } });
        // A page whose bridge started late (HMR) cannot attribute older entries; it does not
        // replace a better report of the same boot graph.
        const worse = occupancy !== undefined && occupancy.bootRev === report.bootRev
          && (report.unresolved ?? 0) > (occupancy.unresolved ?? 0);
        if (!worse) {
          occupancy = report;
          save(report);
        }
        return send(res, 204);
      }
      return send(res, 404, { error: { code: "route-not-found", message: "not found" } });
    };

    webCtx.effect(() => webCtx.webServer.register({ kind: "prefix", path: PREFIX, handler }), "dsh-go-bridge: /dsh-go routes");
  });
}
