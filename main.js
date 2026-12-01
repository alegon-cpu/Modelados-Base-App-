const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme, net, protocol } = require('electron');
const { pathToFileURL } = require('url');
// Vídeos de fondo: se sirven con «mbbg://v/<nombre>» (se quedan solo en este ordenador)
try { protocol.registerSchemesAsPrivileged([{ scheme: 'mbbg', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }]); } catch (e) {}
const path = require('path');
const fs = require('fs');
const S = require('./storage');
const FB = require('./fb'); // modo examen; también antes del modo instalador
const makeGit = require('./git'); // se carga aquí, antes del modo instalador (que desactiva leer dentro del .asar)

// Linux: el sandbox de Chromium necesita «chrome-sandbox» con permisos de root (setuid). Si no los tiene
// (lo normal al descomprimir el .tar.gz), la app no arrancaría: se abre sin ese sandbox.
if (process.platform === 'linux') {
  try { const sb = fs.statSync(path.join(path.dirname(process.execPath), 'chrome-sandbox')); if (!(sb.uid === 0 && (sb.mode & 0o4000))) app.commandLine.appendSwitch('no-sandbox'); }
  catch (e) { app.commandLine.appendSwitch('no-sandbox'); }
}
const MAC = process.platform === 'darwin';
const VERSION = app.getVersion(); // sale de package.json: solo hay que cambiarla allí
let win, cfgFile, cfg = {};
const solos = new Map(); // ventanas de un solo proyecto: webContents.id -> { w, folder }
const DATA_NAME = 'Modelados BDD';
const base = () => { if (!cfg.dataDir) throw new Error('Primero elige dónde guardar la carpeta Modelados BDD.'); return cfg.dataDir; };
function saveCfg() { try { fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2)); } catch (e) {} }
// Idioma de los diálogos (lo dice la ventana al arrancar)
let LG = 'es';
const DT = { 'Elige dónde crear la carpeta ': 'Choose where to create the folder ', 'Elige dónde mover la carpeta ': 'Choose where to move the folder ', 'Mover': 'Move', 'Cancelar': 'Cancel',
  'Mover proyectos': 'Move projects', 'Se moverá la carpeta ': 'The folder ', ' con todos tus proyectos a:': ' will be moved, with all your projects, to:', 'Importar carpeta de proyecto': 'Import project folder',
  'Exportar a ERDPlus': 'Export to ERDPlus', 'Diagrama ERDPlus': 'ERDPlus diagram', 'Guardar imagen': 'Save image' };
const T = s => LG === 'en' ? (DT[s] || s) : s;
const bg = () => nativeTheme.shouldUseDarkColors ? '#1C1D1F' : '#F3F2EF';
// Barra de título integrada: los botones de Windows se pintan con los colores del tema
const TB_H = 36;
const overlay = () => nativeTheme.shouldUseDarkColors ? { color: '#222326', symbolColor: '#E7E6E3', height: TB_H } : { color: '#FAF9F7', symbolColor: '#22211F', height: TB_H };
function paintOverlays() {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    w.setBackgroundColor(bg());
    try { w.setTitleBarOverlay(overlay()); } catch (e) {}
  }
}
// Posición y tamaño de la ventana principal, para "Como la dejé"
function boundsVisible(b) {
  const { screen } = require('electron');
  return !!b && screen.getAllDisplays().some(d => { const a = d.workArea; return b.x < a.x + a.width - 80 && b.x + b.width > a.x + 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 60; });
}

// ---------- Modo instalador ----------
// Para actualizar, la app vieja abre la versión NUEVA (ya descomprimida en Temp) con --mb-install.
// Esa copia no abre ventanas: espera a que la vieja se cierre, copia sus archivos encima y vuelve a abrir el programa.
const ARG = k => { const a = process.argv.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : null; };
const INSTALLER = !!ARG('mb-install');
if (INSTALLER) {
  process.noAsar = true;
  app.disableHardwareAcceleration();
  try { app.setPath('userData', path.join(app.getPath('temp'), 'modelado-bases-instalador')); } catch (e) {}
  runInstaller().catch(() => app.exit(1));
} else if (!app.requestSingleInstanceLock()) { app.exit(0); }
async function runInstaller() {
  const dst = ARG('mb-install'), src = ARG('mb-src') || path.dirname(process.execPath);
  const pid = parseInt(ARG('mb-pid') || '0', 10), log = ARG('mb-log'), relaunch = process.argv.includes('--mb-relaunch');
  const L = m => { if (log) try { fs.appendFileSync(log, new Date().toTimeString().slice(0, 8) + ' ' + m + '\r\n'); } catch (e) {} };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const alive = p => { if (!p) return false; try { process.kill(p, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
  L('inicio (instalador ' + VERSION + '): ' + src + ' -> ' + dst);
  for (let i = 0; i < 120 && alive(pid); i++) await sleep(500);
  if (alive(pid)) { L('la app vieja no se cierra: se cierra a la fuerza'); try { process.kill(pid); } catch (e) {} await sleep(1500); }
  await sleep(800);
  const copyDir = (a, b) => {
    fs.mkdirSync(b, { recursive: true });
    for (const d of fs.readdirSync(a, { withFileTypes: true })) {
      const x = path.join(a, d.name), y = path.join(b, d.name);
      if (d.isDirectory()) copyDir(x, y); else fs.copyFileSync(x, y);
    }
  };
  let ok = false, err = '';
  for (let t = 0; t < 25 && !ok; t++) {
    try { copyDir(src, dst); ok = true; }
    catch (e) {
      err = (e.code || '') + ' ' + e.message; L('reintento ' + (t + 1) + ': ' + err);
      // Algún proceso viejo del programa (GPU, crashpad...) sigue usando los archivos: se cierra
      if (t === 4 && process.platform === 'win32') {
        try {
          require('child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            `Get-Process | Where-Object { $_.Id -ne ${process.pid} -and $_.Path -and $_.Path.StartsWith('${dst.replace(/'/g, "''")}\\', [StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force`],
            { windowsHide: true, timeout: 20000, stdio: 'ignore' });
          L('procesos viejos cerrados');
        } catch (e2) { L('no se pudieron cerrar procesos viejos: ' + e2.message); }
      }
      await sleep(1500);
    }
  }
  L(ok ? 'copiado ok' : 'no se pudo copiar: ' + err);
  if (relaunch) {
    const exe = path.join(dst, process.platform === 'win32' ? 'Modelado Bases.exe' : 'Modelado Bases');
    // En Windows la abre el Explorador: así no depende de que este instalador siga vivo
    const win32 = process.platform === 'win32';
    if (!fs.existsSync(exe)) L('no existe ' + exe);
    try {
      const c = require('child_process').spawn(win32 ? 'explorer.exe' : exe, win32 ? [exe] : [], { cwd: dst, detached: true, stdio: 'ignore' });
      c.on('error', e => L('no se pudo abrir: ' + e.message));
      c.on('spawn', () => L('abriendo la app'));
      c.unref();
    } catch (e) { L('no se pudo abrir: ' + e.message); }
    // Plan B: Electron la vuelve a abrir al salir este instalador. Si ya se abrió con el Explorador,
    // la segunda copia ve que hay una abierta y se cierra sola (solo puede haber una).
    try { app.relaunch({ execPath: exe, args: [] }); L('plan B preparado'); } catch (e) { L('plan B: ' + e.message); }
    await sleep(4000);
  }
  L('instalador terminado');
  app.exit(0);
}
// Si ya hay una copia abierta, se enseña su ventana (o se abre una si se había quedado sin ninguna)
app.on('second-instance', () => {
  if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  else if (app.isReady() && !quitting) openMain();
});

function makeWindow(opts, query) {
  const w = new BrowserWindow(Object.assign({
    width: 1440, height: 900, minWidth: 900, minHeight: 600, title: 'Modelado Bases ' + VERSION,
    icon: path.join(__dirname, 'icon.png'), backgroundColor: bg(), show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    // macOS: los tres botones de colores quedan arriba a la izquierda; en Windows y Linux se pintan a la derecha
    ...(MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: 11 } } : { titleBarStyle: 'hidden', titleBarOverlay: overlay() })
  }, opts));
  let shown = false;
  const showIt = (why) => {
    if (shown || w.isDestroyed()) return; shown = true;
    const start = cfg.winStart || 'max';
    if (start === 'remember' && !query && boundsVisible(cfg.bounds)) { w.setBounds(cfg.bounds); if (cfg.maximized) w.maximize(); }
    else if (start !== 'normal') w.maximize();
    else w.center();
    if (cfg.onTop) w.setAlwaysOnTop(true);
    w.show();
    // Ya no se pone por encima de las demás apps al abrir (antes, tras actualizar, se forzaba delante de todo)
    if (fromUpdate && w === win) updLog('ventana mostrada (' + why + ')');
  };
  w.once('ready-to-show', () => showIt('lista'));
  w.webContents.once('did-finish-load', () => showIt('cargada'));
  // En algunos Windows «lista» no llega nunca: se enseña igual enseguida (antes había que abrir la app dos veces)
  setTimeout(() => showIt('a la fuerza'), 1500);
  w.webContents.on('render-process-gone', (e, d) => updLog('la ventana se ha caído: ' + (d && d.reason)));
  w.loadFile(path.join(__dirname, 'index.html'), query ? { query } : undefined);
  w.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', e => e.preventDefault());
  w.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') w.webContents.toggleDevTools();
    if (input.type === 'keyDown' && input.key === 'F11') { e.preventDefault(); w.setFullScreen(!w.isFullScreen()); }
  });
  // Antes de cerrar, la ventana comprueba si hay cambios sin guardar
  w.on('close', e => {
    if (w === win && !w.isDestroyed()) { cfg.maximized = w.isMaximized(); if (!w.isFullScreen()) cfg.bounds = w.getNormalBounds(); saveCfg(); }
    if (w._canClose) return;
    e.preventDefault();
    w._ack = false;
    w.webContents.send('app:close-request');
    clearTimeout(w._fb);
    w._fb = setTimeout(() => { if (!w._ack && !w.isDestroyed()) { w._canClose = true; w.close(); } }, 2500);
  });
  return w;
}
function sendSolos() {
  if (win && !win.isDestroyed()) win.webContents.send('win:list', [...solos.values()].map(s => s.folder));
}

// Registro de la actualización: si la app arranca justo después de actualizarse, apunta lo que pasa
let fromUpdate = false;
function updLog(m) { if (!fromUpdate) return; try { fs.appendFileSync(path.join(app.getPath('temp'), 'modelado-bases-update', 'update.log'), new Date().toTimeString().slice(0, 8) + ' ' + m + '\r\n'); } catch (e) {} }
app.whenReady().then(() => {
  if (INSTALLER) return;
  // «mbbg://v/<vídeo>» y «mbbg://i/<imagen>»: el archivo se lee directamente (antes las imágenes iban enteras en base64 por IPC)
  try { protocol.handle('mbbg', req => { let n = '', host = ''; try { const u = new URL(req.url); host = u.hostname; n = decodeURIComponent(u.pathname.replace(/^\//, '')); } catch (e) {} let f = null; try { f = host === 'i' ? bgFile(n) : vidFile(n); } catch (e) {} if (!f || !fs.existsSync(f)) return new Response('', { status: 404 }); return net.fetch(pathToFileURL(f).toString(), { headers: req.headers }); }); } catch (e) {}
  // Si venimos de una actualización, se apunta en el registro que la app ha arrancado
  try {
    const lg = path.join(app.getPath('temp'), 'modelado-bases-update', 'update.log');
    if (Date.now() - fs.statSync(lg).mtimeMs < 5 * 60 * 1000) { fromUpdate = true; updLog('arranca la app ' + VERSION); }
  } catch (e) {}
  app.on('will-quit', () => updLog('la app se cierra'));
  cfgFile = path.join(app.getPath('userData'), 'config.json');
  try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')) || {}; } catch (e) { cfg = {}; }
  if (cfg.dataDir) { try { fs.mkdirSync(cfg.dataDir, { recursive: true }); } catch (e) {} }
  // En macOS hace falta el menú «Edición» para que funcionen Cmd+C, Cmd+V… y el de la app para Cmd+Q
  Menu.setApplicationMenu(MAC ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  openMain();
});
function openMain() {
  win = makeWindow({});
  win.on('closed', () => { win = null; for (const s of solos.values()) if (!s.w.isDestroyed()) s.w.close(); });
}
// Al cerrar la última ventana, la app se cierra del todo (y si algo la retiene, se fuerza)
let quitting = false;
function quitForSure(ms) {
  quitting = true;
  app.quit();
  setTimeout(() => app.exit(0), ms || 4000);
}
app.on('window-all-closed', () => quitForSure());
app.on('before-quit', () => { quitting = true; });

const winOf = e => BrowserWindow.fromWebContents(e.sender);
const h = (ch, fn) => ipcMain.handle(ch, async (e, ...a) => {
  try { return { ok: true, v: await fn(...a, e) }; }
  catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
});
h('app:ack', (e) => { const w = winOf(e); if (w) { w._ack = true; clearTimeout(w._fb); } });
h('app:ready', (e) => { const w = winOf(e); if (w && !w.isDestroyed()) { w._canClose = true; w.close(); } });
h('app:solo', (e) => { const s = solos.get(e.sender.id); return s ? s.folder : null; });
h('win:open', (folder, name) => {
  S.inside(base(), folder);
  for (const s of solos.values()) if (s.folder === folder && !s.w.isDestroyed()) { s.w.focus(); return true; }
  const w = makeWindow({ title: (name || folder) + ' · Modelado Bases' }, { solo: folder });
  const id = w.webContents.id;
  solos.set(id, { w, folder });
  w.on('closed', () => {
    const s = solos.get(id); solos.delete(id);
    sendSolos();
    if (s && win && !win.isDestroyed()) { win.webContents.send('win:closed', s.folder); win.focus(); }
  });
  sendSolos();
  return true;
});
h('win:list', () => [...solos.values()].map(s => s.folder));
h('win:focus', folder => { for (const s of solos.values()) if (s.folder === folder && !s.w.isDestroyed()) { s.w.focus(); return true; } return false; });
h('win:title', (t, e) => { const w = winOf(e); if (w) w.setTitle(String(t)); });
h('base:get', () => cfg.dataDir || null);
// Sincronizar con GitHub (git.js)
const GitSync = makeGit(() => base(), () => cfg, saveCfg);
h('git:info', () => GitSync.info());
// ---------- Clasificación de la clase (2.8): un repositorio de GitHub compartido; cada jugador sube solo su archivo jugadores/<id>.json ----------
const rankGit = makeGit.git;
const RANK_REPO = process.env.MB_RANK_REPO || 'https://github.com/alegon-cpu/Clasificiacion-BDD.git'; // la clasificación de la clase es fija: no se puede cambiar desde la app
const rankDir = () => path.join(app.getPath('userData'), 'clasificacion');
const rankCfg = () => cfg.rank || {};
let rankQ = Promise.resolve();
const rankRun = fn => (rankQ = rankQ.then(fn, fn));
const rankMust = async (args, dir, t) => { const r = await rankGit(args, dir, t); if (r.code !== 0) throw new Error((r.err || r.out || 'Error de Git').trim().split('\n').slice(-3).join(' ')); return r; };
const rankId = c => ['-c', 'user.name=' + (c.who || 'Modelado Bases'), '-c', 'user.email=' + (c.mail || 'modelado-bases@users.noreply.github.com')];
const rankUrl = u => { u = String(u || '').trim().replace(/\/+$/, ''); if (/^[\w.-]+\/[\w.-]+$/.test(u)) u = 'https://github.com/' + u; if (!/^https:\/\/[^\s]+$/i.test(u) && !/^(file:\/\/|\/|[A-Za-z]:\\)/.test(u)) throw new Error('Pega la dirección del repositorio, por ejemplo https://github.com/tu-usuario/clasificacion-daw'); return u.endsWith('.git') || !/^https:\/\/github\.com\//i.test(u) ? u : u + '.git'; };
h('rank:info', () => ({ url: RANK_REPO.replace(/\.git$/, ''), on: rankCfg().url === RANK_REPO && fs.existsSync(path.join(rankDir(), '.git')), err: rankCfg().err || '' }));
h('rank:setup', () => rankRun(async () => { const u = RANK_REPO, dir = rankDir();
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dir), { recursive: true });
  const r = await rankGit(['clone', '-q', u, dir], path.dirname(dir), 120000);
  if (r.code !== 0) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error(/not found|does not exist|403|denied/i.test(r.err) ? 'No puedo entrar en ese repositorio: comprueba la dirección y que tu cuenta de GitHub tenga acceso (acepta la invitación del dueño).' : (r.missing ? r.err : 'No se ha podido conectar: ' + r.err.trim().split('\n').pop())); }
  cfg.rank = { url: u }; saveCfg(); return { url: u, on: true }; }));
h('rank:off', () => { delete cfg.rank; saveCfg(); try { fs.rmSync(rankDir(), { recursive: true, force: true }); } catch (e) {} return true; });
const rankPull = async dir => { await rankMust(['fetch', '-q', 'origin'], dir, 90000); const br = (await rankGit(['rev-parse', '--abbrev-ref', 'origin/HEAD'], dir)).out.trim() || 'origin/main';
  const has = (await rankGit(['rev-parse', '--verify', '-q', br], dir)).code === 0; if (has) await rankMust(['rebase', '-q', br], dir).catch(async e => { await rankGit(['rebase', '--abort'], dir); throw e; }); return has ? br.replace(/^origin\//, '') : null; };
h('rank:publish', d => rankRun(async () => { const dir = rankDir(); if (!fs.existsSync(path.join(dir, '.git'))) return { off: true };
  if (!d || !/^[a-z0-9]{6,40}$/i.test(d.id || '')) throw new Error('Jugador no válido.');
  const f = path.join(dir, 'jugadores', d.id + '.json'); fs.mkdirSync(path.dirname(f), { recursive: true });
  const body = JSON.stringify(d, null, 1); if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== body) fs.writeFileSync(f, body);
  await rankMust(['add', '-A', 'jugadores'], dir); const st = await rankGit(['status', '--porcelain'], dir);
  if (st.out.trim()) await rankMust([...rankId(d), 'commit', '-q', '-m', 'Clasificación: ' + (d.name || d.id)], dir);
  for (let i = 0; i < 4; i++) { const br = await rankPull(dir).catch(() => null); const p = await rankGit(['push', '-q', 'origin', 'HEAD:' + (br || 'main')], dir, 90000);
    if (p.code === 0) { cfg.rank.err = ''; saveCfg(); return { ok: true }; } if (!/rejected|fetch first|non-fast-forward/i.test(p.err)) { const m = /403|denied|permission|could not read|authentication|terminal prompts/i.test(p.err) ? 'noperm' : p.err.trim().split('\n').pop(); cfg.rank.err = m; saveCfg(); throw new Error(m); } }
  throw new Error('No se ha podido subir la puntuación, inténtalo más tarde.'); }));
h('rank:list', () => rankRun(async () => { const dir = rankDir(); if (!fs.existsSync(path.join(dir, '.git'))) return { off: true, list: [] };
  let offline = false; try { await rankPull(dir); } catch (e) { offline = true; }
  const jd = path.join(dir, 'jugadores'), list = [];
  if (fs.existsSync(jd)) for (const n of fs.readdirSync(jd)) { if (!n.endsWith('.json')) continue; try { const j = JSON.parse(fs.readFileSync(path.join(jd, n), 'utf8')); if (j && j.id && j.name) list.push(j); } catch (e) {} }
  return { list, offline }; }));
h('win:close', (e) => { const w = winOf(e); if (w && !w.isDestroyed()) w.close(); });
h('git:check', () => GitSync.check());
h('git:setup', f => GitSync.setup(f || {}));
h('git:opts', o => GitSync.setOpts(o || {}));
h('git:off', () => GitSync.disconnect());
h('git:open', () => GitSync.open());
h('git:claim', () => GitSync.claim());
h('git:sync', o => GitSync.sync(o || {}));
h('git:pending', () => GitSync.pending());
// Progreso (tokens, premios, ajustes): un archivo en la carpeta que elija el usuario (por defecto, la de proyectos)
const PROG_NAME = 'progreso-modelado.json';
// Desde la 2.6 el progreso va siempre en la carpeta de proyectos, junto a tus archivos (y se sube a GitHub con ellos)
const progDir = () => base();
const progInfo = () => { let dir = null; try { dir = progDir(); } catch (e) {} return { dir, custom: false, file: dir ? path.join(dir, PROG_NAME) : null }; };
h('prog:info', () => progInfo());
const readProg = f => { try { return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch (e) { return null; } };
const writeProg = (dir, d) => { fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, PROG_NAME), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, f); };
h('prog:read', () => { const dir = progDir(); let a = readProg(path.join(dir, PROG_NAME));
  // Si antes estaba en otra carpeta, se trae a la de proyectos (si es más nuevo) y se deja de usar la otra
  if (cfg.progDir) { const old = path.resolve(cfg.progDir) !== path.resolve(dir) ? readProg(path.join(cfg.progDir, PROG_NAME)) : null;
    if (old && (!a || (+old.updated || 0) > (+a.updated || 0))) { try { writeProg(dir, old); a = old; } catch (e) {} }
    delete cfg.progDir; saveCfg(); }
  return a; });
h('prog:write', d => { writeProg(progDir(), d); return true; });
// Fondos personalizados: las imágenes van en «.fondos» dentro de la carpeta de proyectos (se suben a GitHub con todo lo demás).
// Los vídeos pesan mucho: se quedan solo en este ordenador (carpeta de la app) y no se suben.
const BG_DIR = () => path.join(base(), '.fondos'), BG_RE = /\.(png|jpe?g|webp|gif)$/i, VID_RE = /\.(mp4|webm|m4v|mov)$/i;
const VID_DIR = () => path.join(app.getPath('userData'), 'fondos-video');
const bgFile = n => { const f = path.join(BG_DIR(), path.basename(String(n || ''))); return BG_RE.test(f) ? f : null; };
const vidFile = n => { const f = path.join(VID_DIR(), path.basename(String(n || ''))); return VID_RE.test(f) ? f : null; };
const lsDir = (d, re, video) => { if (!fs.existsSync(d)) return []; return fs.readdirSync(d).filter(f => re.test(f)).map(f => { let size = 0, t = 0; try { const st = fs.statSync(path.join(d, f)); size = st.size; t = st.mtimeMs; } catch (e) {} return { name: video ? 'v:' + f : f, file: f, size, t, video: !!video }; }); };
h('bg:list', () => [...lsDir(BG_DIR(), BG_RE), ...lsDir(VID_DIR(), VID_RE, true)].sort((a, b) => a.t - b.t));
h('bg:add', async e => {
  const we = ['C:\\Program Files (x86)\\Steam\\steamapps\\workshop\\content\\431960', 'C:\\Program Files\\Steam\\steamapps\\workshop\\content\\431960'].find(d => { try { return fs.existsSync(d); } catch (x) { return false; } });
  const r = await dialog.showOpenDialog(winOf(e) || win, { title: T('Elige una imagen o un vídeo de fondo'), ...(we ? { defaultPath: we } : {}), filters: [{ name: T('Imágenes y vídeos'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'webm', 'm4v', 'mov'] }, { name: T('Imágenes'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }, { name: T('Vídeos'), extensions: ['mp4', 'webm', 'm4v', 'mov'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return null; const src = r.filePaths[0], video = VID_RE.test(src);
  if (!video && !BG_RE.test(src)) throw new Error(T('Ese archivo no es una imagen ni un vídeo (PNG, JPG, WEBP, GIF, MP4 o WEBM).'));
  const size = fs.statSync(src).size;
  if (!video && size > 15 * 1024 * 1024) throw new Error(T('La imagen es demasiado grande: como mucho 15 MB.'));
  if (video && size > 1024 * 1024 * 1024) throw new Error(T('El vídeo es demasiado grande: como mucho 1 GB.'));
  const d = video ? VID_DIR() : BG_DIR(); fs.mkdirSync(d, { recursive: true });
  // en Wallpaper Engine todos se llaman igual: se usa el nombre de la carpeta del fondo
  let nm = path.basename(src); if (video && /431960/.test(src)) { try { const pj = JSON.parse(fs.readFileSync(path.join(path.dirname(src), 'project.json'), 'utf8')); if (pj && pj.title) nm = pj.title + path.extname(src); } catch (x) {} }
  const clean = nm.replace(/[\\/:*?"<>|#%]/g, '_'); let k = clean, i = 2; while (fs.existsSync(path.join(d, k))) k = clean.replace(/(\.\w+)$/, `-${i++}$1`);
  await fs.promises.copyFile(src, path.join(d, k)); return { name: (video ? 'v:' : '') + k, video }; });
h('bg:read', n => { n = String(n || ''); if (n.startsWith('v:')) { const f = vidFile(n.slice(2)); return f && fs.existsSync(f) ? 'mbbg://v/' + encodeURIComponent(path.basename(f)) : null; }
  const f = bgFile(n); if (!f || !fs.existsSync(f)) return null; let t = 0; try { t = Math.round(fs.statSync(f).mtimeMs); } catch (e) {} return 'mbbg://i/' + encodeURIComponent(path.basename(f)) + '?t=' + t; });
h('bg:del', n => { n = String(n || ''); const f = n.startsWith('v:') ? vidFile(n.slice(2)) : bgFile(n); if (f && fs.existsSync(f)) fs.unlinkSync(f); return true; });
// Modo examen (Firebase): las sesiones se quedan aquí, la ventana solo pide peticiones
h('fb:who', () => FB.who());
h('fb:login', (email, pass) => FB.login(email, pass));
h('fb:logout', () => FB.logout());
h('fb:req', (role, method, p, body) => FB.req(role, method, p, body));
h('prog:reveal', () => { const i = progInfo(); if (i.file && fs.existsSync(i.file)) shell.showItemInFolder(i.file); else if (i.dir) shell.openPath(i.dir); });
h('base:reveal', () => shell.openPath(base()));
function dataDirIn(parent) { return path.basename(parent) === DATA_NAME ? parent : path.join(parent, DATA_NAME); }
function moveDir(from, to) {
  try { fs.renameSync(from, to); }
  catch (e) { fs.cpSync(from, to, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
}
// Trae proyectos de una carpeta antigua a la nueva (sin pisar nada)
function bringProjects(fromDir, toDir) {
  let n = 0;
  if (!fs.existsSync(fromDir) || path.resolve(fromDir) === path.resolve(toDir)) return 0;
  for (const d of fs.readdirSync(fromDir, { withFileTypes: true })) {
    const src = path.join(fromDir, d.name);
    if (!d.isDirectory() || d.name.startsWith('.')) continue; // proyectos y carpetas de proyectos
    let name = d.name, i = 2;
    while (fs.existsSync(path.join(toDir, name))) name = `${d.name} (${i++})`;
    moveDir(src, path.join(toDir, name)); n++;
  }
  return n;
}
h('base:setup', async useDefault => {
  let parent = app.getPath('documents');
  if (!useDefault) {
    const r = await dialog.showOpenDialog(win, { title: T('Elige dónde crear la carpeta ') + DATA_NAME, defaultPath: parent, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    parent = r.filePaths[0];
  }
  const dir = dataDirIn(parent);
  fs.mkdirSync(dir, { recursive: true });
  let migrated = 0;
  const docs = app.getPath('documents');
  for (const old of [cfg.baseDir, path.join(docs, 'Modelado Bases'), path.join(docs, 'Estudio E-R')].filter(Boolean)) {
    try { migrated += bringProjects(old, dir); } catch (e) {}
  }
  cfg.dataDir = dir; delete cfg.baseDir; saveCfg();
  return { dir, migrated };
});
h('base:choose', async () => {
  const cur = base();
  if (solos.size) throw new Error('Cierra antes las ventanas de proyecto que tienes abiertas.');
  const r = await dialog.showOpenDialog(win, { title: T('Elige dónde mover la carpeta ') + DATA_NAME, defaultPath: path.dirname(cur), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = dataDirIn(r.filePaths[0]);
  if (path.resolve(dir) === path.resolve(cur)) return null;
  if (path.resolve(dir).startsWith(path.resolve(cur) + path.sep)) throw new Error('No puedes mover la carpeta dentro de sí misma.');
  const ok = await dialog.showMessageBox(win, { type: 'question', buttons: [T('Mover'), T('Cancelar')], defaultId: 0, cancelId: 1, title: T('Mover proyectos'),
    message: T('Se moverá la carpeta ') + DATA_NAME + T(' con todos tus proyectos a:'), detail: dir });
  if (ok.response !== 0) return null;
  if (!fs.existsSync(dir)) moveDir(cur, dir);
  else {
    bringProjects(cur, dir);
    // el progreso y la conexión con GitHub van con los proyectos
    for (const n of [PROG_NAME, '.git', '.gitignore']) { const src = path.join(cur, n), dst = path.join(dir, n);
      if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
      try { fs.renameSync(src, dst); } catch (e) { try { fs.cpSync(src, dst, { recursive: true }); fs.rmSync(src, { recursive: true, force: true }); } catch (e2) {} } }
    try { fs.rmdirSync(cur); } catch (e) {}
  }
  cfg.dataDir = dir; saveCfg();
  return dir;
});
h('proj:list', () => S.listAsync(base()));
h('proj:load', folder => S.loadAsync(base(), folder));
h('proj:create', (name, parent) => S.create(base(), name, parent || ''));
h('grp:list', () => S.groups(base()));
h('grp:create', (parent, name) => S.mkGroup(base(), parent || '', name));
h('grp:rename', (g, name) => S.renameGroup(base(), g, name));
h('grp:delete', g => shell.trashItem(S.inside(base(), g)));
h('proj:move', (folder, to) => S.move(base(), folder, to || ''));
h('proj:save', (p, svgs) => S.save(base(), p, svgs));
h('proj:rename', (folder, name, e) => {
  const nf = S.rename(base(), folder, name);
  const s = solos.get(e.sender.id);
  if (s) { s.folder = nf; s.w.setTitle(name + ' · Modelado Bases'); sendSolos(); }
  return nf;
});
h('proj:delete', folder => shell.trashItem(S.inside(base(), folder)));
h('proj:dup', folder => S.duplicate(base(), folder));
h('ver:add', folder => S.addVersion(base(), folder));
h('ver:set', (folder, i) => S.setVersion(base(), folder, i));
h('ver:send', (folder, k, i, data) => S.sendToVersion(base(), folder, k, i, data));
h('ver:drop', async (folder, i) => {
  const r = S.dropVersion(base(), folder, i);
  try { await shell.trashItem(r.tmp); } catch (e) { fs.rmSync(r.tmp, { recursive: true, force: true }); }
  return r.p;
});
h('proj:reveal', folder => shell.openPath(S.inside(base(), folder)));
h('proj:importDir', async (e) => {
  const r = await dialog.showOpenDialog(winOf(e) || win, { title: T('Importar carpeta de proyecto'), properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return [];
  if (path.resolve(path.dirname(r.filePaths[0])) === path.resolve(base())) throw new Error('Ese proyecto ya está en tu carpeta de proyectos.');
  return S.importDir(base(), r.filePaths[0]);
});
// Exportar el E-R a un archivo que se abre en ERDPlus (erdplus.com)
h('file:erdplus', async (folder, name, text, e) => {
  let def = app.getPath('documents');
  try { def = S.inside(base(), folder); } catch (err) {}
  const r = await dialog.showSaveDialog(winOf(e) || win, { title: T('Exportar a ERDPlus'), defaultPath: path.join(def, S.safeName(name) + '.erdplus'),
    filters: [{ name: T('Diagrama ERDPlus'), extensions: ['erdplus'] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, String(text), 'utf8');
  return remember(r.filePath);
});
// «Exportar ejercicio»: la imagen PNG y, si hay SQL, el script aparte en «<nombre> - SQL.txt» (con saltos de línea de Windows para el Bloc de notas)
h('proj:saveCapture', (folder, name, b64, sql) => {
  const dir = path.join(S.inside(base(), folder), 'Captura');
  fs.mkdirSync(dir, { recursive: true });
  let f = null;
  if (b64) { f = path.join(dir, S.safeName(name) + '.png'); fs.writeFileSync(f, Buffer.from(String(b64), 'base64')); remember(f); }
  if (sql && String(sql).trim()) { const t = path.join(dir, S.safeName(name) + ' - SQL.txt'); fs.writeFileSync(t, '\uFEFF' + String(sql).replace(/\r?\n/g, '\r\n') + '\r\n', 'utf8'); remember(t); if (!f) f = t; }
  return f;
});
// Guardar un texto (exportar .sql para Workbench / phpMyAdmin)
h('file:saveText', async (o, e) => {
  o = o || {};
  let def = app.getPath('documents');
  try { if (o.folder) def = S.inside(base(), o.folder); } catch (err) {}
  const r = await dialog.showSaveDialog(winOf(e) || win, { title: String(o.title || ''), defaultPath: path.join(def, S.safeName(String(o.name || 'script')) + (o.ext || '.sql')),
    filters: Array.isArray(o.filters) ? o.filters : [] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, String(o.text || ''), 'utf8');
  return remember(r.filePath);
});
h('win:reload', e => { e.sender.reload(); });
h('app:lang', l => { LG = l === 'en' ? 'en' : 'es'; });
h('sqljs:wasm', () => fs.readFileSync(path.join(__dirname, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')));
// Solo se enseñan archivos de la carpeta de proyectos o que la app acaba de guardar (no cualquier ruta)
const savedFiles = new Set();
const remember = f => { if (f) savedFiles.add(path.resolve(f)); return f; };
h('file:show', f => { const p = path.resolve(String(f || '')); let ok = savedFiles.has(p); if (!ok) { try { ok = p.startsWith(path.resolve(base()) + path.sep); } catch (e) {} } if (!ok) throw new Error('Ese archivo no es de la app.'); shell.showItemInFolder(p); });
// ---------- Avisos de versión nueva (Releases de GitHub) ----------
const REPO = 'alegon-cpu/Modelados-Base-App-';
const vnum = s => String(s || '').trim().replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
const isNewer = (a, b) => { const x = vnum(a), y = vnum(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const DL_PREFIX = `https://github.com/${REPO}/releases/download/`;
// ¿Se puede instalar sola? Solo en Windows, con la app empaquetada y su carpeta con permiso de escritura
function installDir() { return path.dirname(process.execPath); }
// ¿Se está abriendo desde dentro del .zip / .rar? (Windows y WinRAR lo sacan a una carpeta temporal)
function fromArchive() {
  if (process.platform !== 'win32' || !app.isPackaged) return false;
  const exe = process.execPath.toLowerCase(), tmp = path.resolve(app.getPath('temp')).toLowerCase() + path.sep;
  return exe.startsWith(tmp) || /[\\/](rar\$ex|temp\d*_|7z[a-z0-9]*)[^\\/]*[\\/]/i.test(process.execPath);
}
h('app:fromArchive', () => fromArchive());
function canSelfUpdate() {
  if (process.platform !== 'win32' || !app.isPackaged || fromArchive()) return false;
  const t = path.join(installDir(), '.mb-write-test');
  try { fs.writeFileSync(t, 'ok'); fs.unlinkSync(t); return true; } catch (e) { return false; }
}
// Plan B si la API de GitHub no responde (en redes compartidas, como la del instituto, se agota su límite
// de 60 consultas por hora): la página web de «última versión» redirige a /releases/tag/vX.Y.Z,
// y los nombres de los archivos se saben a partir de la versión.
async function latestViaWeb() {
  // (en Electron, response.url llega vacío tras la redirección: se lee la versión del propio HTML de la página)
  const r = await net.fetch(`https://github.com/${REPO}/releases/latest`, { headers: { 'User-Agent': 'Modelado-Bases' } });
  const html = r.ok ? await r.text() : '';
  const m = /\/releases\/tag\/(v?\d+\.\d+\.\d+)/.exec((r.url || '') + ' ' + html);
  if (!m) throw new Error('GitHub respondió ' + r.status);
  const tag = m[1], v = tag.replace(/^v/, ''), base = `${DL_PREFIX}${tag}/`;
  const names = [`Modelado-Bases-${v}-Windows.zip`, `Modelado-Bases-${v}-Linux.tar.gz`]; // (Mac no: solo en algunas versiones)
  const assets = [];
  for (const n of names) assets.push({ name: n, browser_download_url: base + n, size: 0 }, { name: n + '.sha256', browser_download_url: base + n + '.sha256', size: 0 });
  return { tag_name: tag, name: 'Modelado Bases ' + v.replace(/\.0$/, ''), body: '', assets };
}
h('update:check', async () => {
  let j = null;
  try {
    const r = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': 'Modelado-Bases', Accept: 'application/vnd.github+json' } });
    if (r.status === 404) return { current: app.getVersion(), tag: null, newer: false };
    if (r.ok) j = await r.json();
  } catch (e) {}
  if (!j) j = await latestViaWeb();
  const want = process.platform === 'win32' ? /windows.*\.zip$/i : MAC ? /mac.*\.zip$/i : /linux.*\.tar\.gz$/i;
  const asset = (j.assets || []).find(a => want.test(a.name)) || null;
  // Desde la 3.4 cada Release lleva «<zip>.sha256»: se comprueba el zip antes de instalarlo
  shaUrl = null;
  if (asset) { const s = (j.assets || []).find(a => a.name === asset.name + '.sha256'); shaUrl = s ? s.browser_download_url : null; }
  return { current: app.getVersion(), tag: j.tag_name, name: j.name || j.tag_name, body: String(j.body || '').slice(0, 5000),
    // en Mac solo hay paquete en algunas versiones: sin él, no se avisa
    newer: isNewer(j.tag_name, app.getVersion()) && (!MAC || !!asset), canInstall: !!asset && canSelfUpdate(),
    asset: asset && { name: asset.name, url: asset.browser_download_url, size: asset.size } };
});
async function downloadTo(url, f, sender) {
  url = String(url || '');
  if (!url.startsWith(DL_PREFIX)) throw new Error('Enlace de descarga no válido.');
  const r = await net.fetch(url, { headers: { 'User-Agent': 'Modelado-Bases' } });
  if (!r.ok || !r.body) throw new Error('No se pudo descargar (' + r.status + ').');
  const total = parseInt(r.headers.get('content-length') || '0', 10) || 0;
  const tmp = f + '.part', out = fs.createWriteStream(tmp);
  let got = 0, last = 0;
  try {
    const rd = r.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise(res => out.once('drain', res));
      const now = Date.now();
      if (now - last > 150 && !sender.isDestroyed()) { last = now; sender.send('update:progress', { got, total }); }
    }
    await new Promise((res, rej) => out.end(err => err ? rej(err) : res()));
  } catch (err) { out.destroy(); try { fs.unlinkSync(tmp); } catch (x) {} throw err; }
  if (total && got !== total) { try { fs.unlinkSync(tmp); } catch (x) {} throw new Error('La descarga se cortó. Inténtalo otra vez.'); }
  fs.renameSync(tmp, f);
  if (!sender.isDestroyed()) sender.send('update:progress', { got, total: got });
  return f;
}
h('update:download', async (url, e) => {
  const name = path.basename(decodeURIComponent(String(url || '').split('?')[0])).replace(/[\\/:*?"<>|]/g, '_');
  const dir = app.getPath('downloads');
  let f = path.join(dir, name), i = 2;
  while (fs.existsSync(f)) f = path.join(dir, name.replace(/(\.zip)?$/i, ` (${i++})$1`));
  return remember(await downloadTo(url, f, e.sender));
});
// Busca la carpeta que contiene "Modelado Bases.exe" dentro de lo descomprimido
function findAppDir(dir, depth = 0) {
  if (fs.existsSync(path.join(dir, 'Modelado Bases.exe')) && !fs.existsSync(path.join(dir, 'resources', 'app.asar'))) return null;
  if (fs.existsSync(path.join(dir, 'Modelado Bases.exe')) && fs.existsSync(path.join(dir, 'resources'))) return dir;
  if (depth >= 3) return null;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) if (d.isDirectory()) { const r = findAppDir(path.join(dir, d.name), depth + 1); if (r) return r; }
  return null;
}
// Descarga y descomprime la versión nueva en una carpeta temporal (no toca el programa todavía)
let prepared = null, prepPromise = null;
// Electron trata los .asar como carpetas: para tocar la versión descargada hay que desactivarlo un momento
function noAsar(fn) { const prev = process.noAsar; process.noAsar = true; try { return fn(); } finally { process.noAsar = prev; } }
// Lee el «.sha256» publicado junto al zip (si la Release lo tiene) y lo compara con lo descargado
async function shaOf(url) {
  url = String(url || ''); if (!url.startsWith(DL_PREFIX)) return null;
  const r = await net.fetch(url, { headers: { 'User-Agent': 'Modelado-Bases' } }); if (!r.ok) return null;
  const m = /\b[a-f0-9]{64}\b/i.exec(await r.text()); return m ? m[0].toLowerCase() : null;
}
function fileSha(f) { return new Promise((res, rej) => { const h = require('crypto').createHash('sha256'); fs.createReadStream(f).on('error', rej).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))); }); }
let shaUrl = null;
async function prepareUpdate(url, sender) {
  if (!canSelfUpdate()) throw new Error('Esta copia no se puede actualizar sola.');
  if (prepared && prepared.url === url && noAsar(() => fs.existsSync(prepared.src))) return prepared;
  const work = path.join(app.getPath('temp'), 'modelado-bases-update');
  noAsar(() => fs.rmSync(work, { recursive: true, force: true }));
  fs.mkdirSync(work, { recursive: true });
  const zip = path.join(work, 'update.zip');
  await downloadTo(url, zip, sender);
  if (shaUrl) {
    const want = await shaOf(shaUrl), got = await fileSha(zip);
    if (want && want !== got) { try { fs.unlinkSync(zip); } catch (e) {} throw new Error('La descarga no coincide con la publicada (SHA-256). No se instala: inténtalo otra vez.'); }
  }
  if (!sender.isDestroyed()) sender.send('update:progress', { phase: 'extract' });
  const AdmZip = require('adm-zip');
  const src = noAsar(() => { new AdmZip(zip).extractAllTo(path.join(work, 'x'), true); return findAppDir(path.join(work, 'x')); });
  if (!src) throw new Error('El zip descargado no contiene el programa.');
  prepared = { url, work, zip, src };
  return prepared;
}
// Abre la versión nueva en modo instalador: espera a que esta se cierre, copia sus archivos y (si se pide) vuelve a abrir el programa
function launchInstaller(p, relaunch) {
  const dst = installDir(), log = path.join(p.work, 'update.log');
  const exe = path.join(p.src, 'Modelado Bases.exe');
  try { fs.appendFileSync(log, new Date().toTimeString().slice(0, 8) + ' la app ' + VERSION + ' abre el instalador\r\n'); } catch (e) {}
  const args = ['--mb-install=' + dst, '--mb-pid=' + process.pid, '--mb-log=' + log].concat(relaunch ? ['--mb-relaunch'] : []);
  const { spawn } = require('child_process');
  return new Promise((res, rej) => {
    const c = spawn(exe, args, { cwd: p.src, detached: true, stdio: 'ignore' });
    c.once('error', err => rej(new Error('No se pudo iniciar el instalador (' + err.message + ').')));
    c.once('spawn', () => { c.unref(); res(); });
  });
}
// En segundo plano: se deja preparada y se instala sola al cerrar la app
h('update:prepare', async (url, e) => {
  if (!prepPromise) prepPromise = prepareUpdate(url, e.sender).catch(err => { prepPromise = null; throw err; });
  await prepPromise;
  return true;
});
// "Reiniciar y actualizar": se instala ya y se vuelve a abrir
let installing = false;
h('update:install', async (url, e) => {
  const p = await (prepPromise || prepareUpdate(url, e.sender));
  await launchInstaller(p, true);
  installing = true;
  // Ya se ha guardado todo antes de llamar aquí: se cierran las ventanas sin volver a preguntar
  setTimeout(() => {
    for (const w of BrowserWindow.getAllWindows()) { w._canClose = true; if (!w.isDestroyed()) w.destroy(); }
    quitForSure(3000);
  }, 300);
  return true;
});
app.on('will-quit', () => {
  if (installing || !prepared || !noAsar(() => fs.existsSync(prepared.src))) return;
  installing = true;
  launchInstaller(prepared, false).catch(() => {});
});
h('update:page', () => shell.openExternal(`https://github.com/${REPO}/releases/latest`));
h('theme:set', mode => {
  nativeTheme.themeSource = ['light', 'dark'].includes(mode) ? mode : 'system';
  paintOverlays();
});
nativeTheme.on('updated', paintOverlays);
// Ajustes de ventana
h('win:pref', p => {
  p = p || {};
  if (['max', 'remember', 'normal'].includes(p.start)) cfg.winStart = p.start;
  cfg.onTop = !!p.onTop; saveCfg();
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setAlwaysOnTop(cfg.onTop);
});
h('win:zoom', (f, e) => { f = Math.min(1.75, Math.max(0.75, +f || 1)); e.sender.setZoomFactor(f); });
h('win:fullscreen', e => { const w = winOf(e); if (w) w.setFullScreen(!w.isFullScreen()); });
// Abrir un archivo de texto (importar ERDPlus o SQL)
h('file:openText', async (o, e) => {
  o = o || {};
  const r = await dialog.showOpenDialog(winOf(e) || win, { title: String(o.title || 'Abrir'), properties: ['openFile'], filters: Array.isArray(o.filters) ? o.filters : [] });
  if (r.canceled || !r.filePaths[0]) return null;
  const f = r.filePaths[0];
  if (fs.statSync(f).size > 30 * 1024 * 1024) throw new Error('El archivo es demasiado grande (más de 30 MB).');
  // Modelo de MySQL Workbench: es un zip con el modelo en document.mwb.xml
  if (/\.mwb$/i.test(f)) {
    const AdmZip = require('adm-zip');
    let xml = null;
    try { const z = new AdmZip(f), en = z.getEntry('document.mwb.xml'); if (en) xml = z.readAsText(en, 'utf8'); } catch (err) {}
    if (!xml) throw new Error('No he podido leer el modelo de Workbench (¿el .mwb está dañado?).');
    return { name: path.basename(f), kind: 'mwb', text: xml };
  }
  if (fs.statSync(f).size > 10 * 1024 * 1024) throw new Error('El archivo es demasiado grande (más de 10 MB).');
  return { name: path.basename(f), kind: 'text', text: fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '') };
});
