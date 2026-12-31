// Read-only local host resource summary. Pure Node + /proc + /sys file reads only:
// no shell execution, no environment dump, no credentials, no private network queries.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

function readTrim(path, max = 256) {
  try {
    const fd = fs.openSync(path, 'r');
    try {
      const buf = Buffer.alloc(max);
      const n = fs.readSync(fd, buf, 0, max, 0);
      return buf.toString('utf8', 0, n).trim();
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

function round1(n) { return Math.round(n * 10) / 10; }

const VENDORS = { '0x10de': 'NVIDIA', '0x1002': 'AMD', '0x8086': 'Intel' };

function graphicsDevices() {
  const out = [];
  try {
    for (const entry of fs.readdirSync('/sys/bus/pci/devices')) {
      const base = `/sys/bus/pci/devices/${entry}`;
      const cls = readTrim(`${base}/class`, 32) ?? '';
      if (!/^0x03[0-9a-f]{4}$/i.test(cls)) continue; // display controllers only
      const vendorHex = (readTrim(`${base}/vendor`, 32) ?? '').toLowerCase();
      out.push({ vendor: VENDORS[vendorHex] || `PCI vendor ${vendorHex}`, class: cls });
    }
  } catch { /* /sys unavailable */ }
  return out;
}

function memAvailableBytes() {
  const txt = readTrim('/proc/meminfo', 2048) ?? '';
  const m = /MemAvailable:\s+(\d+)\s+kB/i.exec(txt);
  return m ? Number(m[1]) * 1024 : os.freemem();
}

function distroPretty() {
  const txt = readTrim('/etc/os-release', 2048) ?? '';
  const m = /PRETTY_NAME="?([^"\n]+)"?/.exec(txt);
  return m ? m[1].slice(0, 80) : os.platform();
}

function availableCommand(name){
  for(const dir of String(process.env.PATH??'').split(path.delimiter)){
    if(!dir||!path.isAbsolute(dir))continue;
    try{const file=path.join(dir,name);fs.accessSync(file,fs.constants.X_OK);if(fs.statSync(file).isFile())return true;}catch{}
  }
  return false;
}
export function pythonEnvironment(workspace){
  const python3=availableCommand('python3'),uv=availableCommand('uv');
  let externallyManaged=false,venvModule=false,ensurepip=false,workspaceWritable=null;
  // Linux distribution's marker is intentionally detected without executing
  // a process or dumping its environment. User-specific interpreter setup
  // may differ: existence is not proof of successful package installation.
  if(process.platform==='linux')try{
    const dirs=fs.readdirSync('/usr/lib').filter(x=>/^python3\.\d+$/.test(x));
    for(const d of dirs){
      externallyManaged ||= fs.existsSync(path.join('/usr/lib',d,'EXTERNALLY-MANAGED'));
      venvModule ||= fs.existsSync(path.join('/usr/lib',d,'venv','__init__.py'));
      ensurepip ||= fs.existsSync(path.join('/usr/lib',d,'ensurepip','__init__.py'));
    }
  }catch{}
  if(typeof workspace==='string'&&path.isAbsolute(workspace))try{
    fs.accessSync(workspace,fs.constants.W_OK);workspaceWritable=fs.statSync(workspace).isDirectory();
  }catch{workspaceWritable=false;}
  return {python3,uv,systemExternallyManaged:externallyManaged,systemVenvModuleDetected:venvModule,systemEnsurepipDetected:ensurepip,workspaceFilesystemWritable:workspaceWritable,
    instruction:'系统 Python 的 PEP 668 外部管理标记不等于整个文件系统只读。可在当前已授权可写工作区使用 python3 -m venv .venv 或已安装的 uv venv .venv，调用 .venv/bin/python（Windows 对应 Scripts/python.exe）；先实际验证解释器与权限。依赖仅在主人授权范围内使用本地已有缓存或明确允许的网络；不得使用 --break-system-packages、sudo 或自动扩大权限。文件系统可写检测不代表 native 审批许可。'};
}
export function envInfo(workspace) {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const availMem = memAvailableBytes();
  let disk = null;
  try {
    const st = fs.statfsSync('/');
    const total = st.blocks * st.bsize;
    const avail = st.bavail * st.bsize;
    disk = { mount: '/', totalGB: round1(total / 1e9), availableGB: round1(avail / 1e9) };
  } catch { /* statfs unsupported */ }
  return {
    scope: 'current-backend-host',
    sampledAt: hostClock(),
    hostDescription: '知遥当前运行的后端云主机本机环境（Linux 系统，非 Windows，也不是主人手机或另一台电脑）',
    os: { system: 'Linux', distro: distroPretty(), kernel: os.release(), arch: os.arch(), platform: process.platform },
    cpu: {
      model: String(cpus[0]?.model || 'unknown').replace(/\s+/g, ' ').slice(0, 120),
      logicalCores: cpus.length,
      loadAverage1m: round1(os.loadavg()[0] || 0),
    },
    memory: {
      totalGB: round1(totalMem / 1e9),
      availableGB: round1(availMem / 1e9),
      usedPercent: Math.min(100, Math.max(0, Math.round((1 - availMem / totalMem) * 100))),
    },
    gpu: {
      pciDisplayDevices: graphicsDevices(),
      note: '仅按 PCI 显示设备类别与厂商列出，不含型号细节；未检测到 NVIDIA/AMD 时通常表示核显或无独立显卡。',
    },
    disk,
    python:pythonEnvironment(workspace),
    uptimeHours: round1(os.uptime() / 3600),
    privacyNote: '只读系统资源概况，不含账号、密钥、令牌、环境变量或文件内容。',
    boundaryNote: '以上是当前后端 Linux 主机的真实资源数据，可用于判断这台主机能否部署软件；不得把它当作主人手机或另一台未连接电脑的配置，也不要建议使用 Windows 任务管理器查看这台 Linux 主机。',
  };
}

// Compact non-sensitive string for task brief enrichment (avoid URL / secret keywords).
export function envSummary() {
  const e = envInfo();
  const gpuCount = e.gpu.pciDisplayDevices.filter(g => g.vendor !== 'Intel').length;
  return `当前后端宿主为 ${e.os.distro}（Linux，非 Windows），${e.cpu.logicalCores} 逻辑核，内存共 ${e.memory.totalGB}GB/可用约 ${e.memory.availableGB}GB，磁盘可用约 ${e.disk ? e.disk.availableGB : '未知'}GB；该环境不等同于主人手机或另一台电脑，若需求针对另一台设备须注明硬件假设。`;
}

// Explicit zone even if the desktop, service and phone use different defaults.
export function hostClock(now=new Date()) {
  const parts=Object.fromEntries(new Intl.DateTimeFormat('zh-CN',{
    timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',
    weekday:'long',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
  }).formatToParts(now).map(p=>[p.type,p.value]));
  const {year,month,day,weekday,hour,minute,second}=parts;
  return {utc:now.toISOString(),zone:'Asia/Shanghai',
    local:year+'年'+month+'月'+day+'日 '+weekday+' '+hour+':'+minute+':'+second+'（北京时间）'};
}
