'use strict';

let machineMode = 'vinyl';
let laserView = null;
let laserPending = false;
let toolsView = null;
let toolsPending = false;
let cameraShowing = false;
let exportingLaser = false;
let preparingLaser = false;
let preparedLaser = null;
let preparedLaserJobs = [];
let laserJobDb;
let laserJobPending = false;
let frameStatus = { active: false, stopping: false };
let framePending = false;
let powerTestPending = false;
let monitoringLaser = false;
let followingLaserRun = false;
let autoOpenCamera = false;
let dryTest = false;
let activeWorkspaceView = 'design';
const laserPanel = $('laser-panel');
const jogButtons = Array.from(laserPanel.querySelectorAll('[data-jog]'));
const coordinates = new Intl.NumberFormat('da', { maximumFractionDigits: 3 });

function switchMachine(mode) {
  if (mode === machineMode) return;
  storeDraft();
  let incoming, incomingSettings;
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey(mode)) || 'null');
    if (saved?.settings) incomingSettings = decodeProjectSettings(saved.settings);
    if (saved?.elements?.length && incomingSettings) incoming = decodeProject({ ...saved, version: 1 });
  } catch {}
  ++sourceVersion;
  elements.splice(0, elements.length, ...(incoming?.elements || []));
  selected = incoming?.selected ?? null;
  sequence = Math.max(sequence, ...elements.map(item => item.id));
  editTextTarget = null;
  tracedElement = null;
  undoStack.length = 0;
  redoStack.length = 0;
  $('inline-text').hidden = true;
  feedback('');
  machineMode = mode;
  document.documentElement.dataset.machine = mode;
  try { localStorage.setItem('kerfbound-machine', mode); } catch {}
  editingOperation = null;
  textPlace(false);
  $('mode-vinyl').setAttribute('aria-pressed', String(mode === 'vinyl'));
  $('mode-laser').setAttribute('aria-pressed', String(mode === 'laser'));
  if (mode === 'laser') {
    refreshLaser();
    refreshFrame();
    refreshTools(false);
  } else {
    showCamera(false);
  }
  if (mode === 'vinyl' && incomingSettings) applyProjectSettings(incomingSettings);
  inspector();
  rebuild(false);
  workspaceView(activeWorkspaceView);
}

function shown(value) {
  return Number.isFinite(value) ? coordinates.format(value) : '–';
}

function renderLaser() {
  const pos = laserView?.position;
  const profile = laserView?.profile;
  const values = profile?.settings || {};
  const labels = { Idle: 'Klar', Alarm: 'Alarm', Home: 'Homing', Jog: 'Flytter', Run: 'Kører', Hold: 'Pause', Door: 'Dør' };
  const state = pos?.state;
  const busy = laserPending || framePending || frameStatus.active;
  $('laser-status').textContent = (frameStatus.stopping ? 'Stopper test' : (framePending || frameStatus.active ? (laserJobPending || frameStatus.live?.job ? 'Kører laserjob' : powerTestPending || frameStatus.live?.powered ? 'Kører effekttest' : 'Kører bevægelsestest') : laserPending)) || (!laserView ? 'Læser status' :
    laserView.connected ? (labels[state] || state || 'USB tilsluttet') : 'USB frakoblet');
  $('laser-position').textContent = pos ? 'X ' + shown(pos.machine[0]) + ' · Y ' + shown(pos.machine[1]) + ' mm' : 'X – · Y –';
  $('laser-read').disabled = !!busy;
  $('laser-setup-read').disabled = !!busy;
  $('laser-setup-controller').textContent = !laserView?.connected ? 'USB frakoblet' :
    profile ? 'USB tilsluttet · ' + shown(values[130]) + ' × ' + shown(values[131]) + ' mm' : 'USB tilsluttet · læs arbejdsområdet fra controlleren';
  $('laser-home').disabled = !!busy || !laserView?.connected || values[22] !== 1 || !['Alarm', 'Idle'].includes(state);
  $('laser-download').disabled = !profile;
  for (const button of jogButtons) button.disabled = !!busy || !laserView?.homed || state !== 'Idle';
  const rows = [
    ['Firmware', profile?.firmware || '–'],
    ['Arbejdsområde', Number.isFinite(values[130]) && Number.isFinite(values[131]) ? shown(values[130]) + ' × ' + shown(values[131]) + ' mm' : '–'],
    ['Homing', values[22] === 1 ? 'Aktiveret' : '–'],
    ['Effektskala', Number.isFinite(values[30]) ? 'S0–S' + values[30] : '–'],
  ];
  $('laser-summary').replaceChildren(...rows.flatMap(([label, value]) => {
    const term = document.createElement('dt'), data = document.createElement('dd');
    term.textContent = label;
    data.textContent = value;
    return [term, data];
  }));
  $('laser-reports-wrap').hidden = !profile;
  updateLaserExport();
  updateFrame();
  $('laser-reports').textContent = profile ? Object.entries(profile.reports).map(([command, lines]) =>
    command + '\n' + lines.join('\n')).join('\n\n') : '';
}

async function refreshLaser() {
  if (laserPending || framePending || frameStatus.active) return;
  try {
    laserView = await api('/api/laser');
    renderLaser();
  } catch (error) {
    $('laser-feedback').textContent = error.message;
  }
}

async function laserAction(action, data = {}) {
  if (machineMode !== 'laser' || laserPending || framePending || frameStatus.active) return;
  laserPending = { read: 'Læser controller', home: 'Kører til hjem', jog: 'Flytter hovedet' }[action];
  $('laser-feedback').textContent = '';
  $('laser-setup-feedback').hidden = true;
  renderLaser();
  try {
    laserView = await api('/api/laser/' + action, data);
    if (action === 'home') $('laser-feedback').textContent = 'Homing bekræftet. Du kan bruge pilene.';
    if (action === 'read') {
      $('laser-setup-feedback').textContent = 'Controllerens indstillinger er læst.';
      $('laser-setup-feedback').hidden = false;
      if (design) preview();
    }
  } catch (error) {
    $('laser-feedback').textContent = error.message;
    $('laser-setup-feedback').textContent = error.message;
    $('laser-setup-feedback').hidden = false;
  } finally {
    laserPending = false;
    await refreshLaser();
    renderLaser();
  }
}

async function refreshTools(read = true) {
  if (toolsPending) return;
  toolsPending = true;
  try {
    toolsView = await api('/api/laser/tools' + (read ? '/read' : ''), read ? {} : undefined);
    renderTools();
  } catch (error) { $('relay-feedback').textContent = error.message; }
  finally { toolsPending = false; }
}

function renderTools() {
  if (autoOpenCamera && toolsView) {
    autoOpenCamera = false;
    if (toolsView.camera) showCamera(true);
  }
  for (const key of ['exhaust', 'air']) {
    const relay = toolsView?.[key];
    const button = $(key + '-toggle');
    $(key + '-state').textContent = !relay?.configured ? 'Ikke tilsluttet' :
      relay.on === true ? 'Tændt' : relay.on === false ? 'Slukket' : 'Status ukendt';
    button.disabled = relay?.on == null;
    button.textContent = relay?.on ? 'Sluk' : 'Tænd';
  }
  $('camera-toggle').disabled = !toolsView?.camera;
  if (!cameraShowing) $('camera-state').textContent = toolsView?.camera ? 'Livebilledet er skjult' : 'RTSP-kamera ikke tilsluttet';
}

async function toggleRelay(key) {
  const previous = toolsView?.[key]?.on;
  if (toolsPending || previous == null) return;
  toolsPending = true;
  $(key + '-toggle').disabled = true;
  $('relay-feedback').textContent = '';
  try {
    toolsView = await api('/api/laser/tools/' + key, { on: !previous });
    renderTools();
  } catch (error) {
    $(key + '-state').textContent = 'Status ukendt';
    $('relay-feedback').textContent = error.message;
  } finally { toolsPending = false; }
}

function showCamera(show) {
  const img = $('laser-camera');
  if (show && !cameraShowing) img.src = '/api/laser/camera?view=' + Date.now();
  if (!show) img.removeAttribute('src');
  cameraShowing = show;
  img.hidden = !show;
  $('camera-state').hidden = show;
  $('camera-toggle').textContent = show ? 'Skjul livebillede' : 'Vis livebillede';
  if (!show) renderTools();
}

$('mode-vinyl').addEventListener('click', () => switchMachine('vinyl'));
$('mode-laser').addEventListener('click', () => switchMachine('laser'));
$('laser-read').addEventListener('click', () => laserAction('read'));
$('laser-setup-read').addEventListener('click', () => laserAction('read'));
$('laser-home').addEventListener('click', () => laserAction('home'));
for (const button of jogButtons) button.addEventListener('click', () => {
  const [x, y] = button.dataset.jog.split(',').map(Number);
  laserAction('jog', { x, y, step: Number($('laser-step').value) });
});
$('laser-download').addEventListener('click', () => {
  if (!laserView?.profile) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(laserView.profile, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'M81-controller.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('relay-read').addEventListener('click', () => refreshTools());
$('exhaust-toggle').addEventListener('click', () => toggleRelay('exhaust'));
$('air-toggle').addEventListener('click', () => toggleRelay('air'));
$('camera-toggle').addEventListener('click', () => showCamera(!cameraShowing));
$('laser-camera').addEventListener('error', () => {
  if (!cameraShowing) return;
  showCamera(false);
  $('camera-state').textContent = 'Kunne ikke åbne kameraet.';
});

function updateLaserExport() {
  const ready = machineMode === 'laser' && plan && laserView?.profile;
  $('laser-export-button').disabled = !ready || exportingLaser;
  $('laser-prepare').disabled = !ready || preparingLaser;
}
function syncLaserOperation() {
  $('laser-interval-label').hidden = $('laser-operation').value !== 'fill';
}
$('laser-operation').addEventListener('change', syncLaserOperation);
$('laser-export').addEventListener('submit', async event => {
  event.preventDefault();
  if (!plan || !laserView?.profile || exportingLaser) return;
  exportingLaser = true;
  updateLaserExport();
  try {
    const result = await laserProgram();
    downloadLaserProgram(result.gcode);
    feedback('G-kodefilen er klar med ' + result.paths + ' baner.');
  } catch (error) { feedback(error.message, true); }
  finally { exportingLaser = false; updateLaserExport(); }
});

function downloadLaserProgram(gcode) {
  const url = URL.createObjectURL(new Blob([gcode], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'Kerfbound-M81.gcode';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showHandoffFeedback(message = '') {
  const display = $('laser-handoff-feedback');
  display.textContent = message;
  display.hidden = !message;
}

function laserJobStore(write = false) {
  laserJobDb ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('kerfbound-laser-jobs', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('jobs', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Browseren kunne ikke åbne joblisten.'));
  });
  return laserJobDb.then(db => db.transaction('jobs', write ? 'readwrite' : 'readonly'));
}

async function changeLaserJobs(change) {
  const transaction = await laserJobStore(true);
  return new Promise((resolve, reject) => {
    const request = change(transaction.objectStore('jobs'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(new Error('Joblisten kunne ikke gemmes i browseren.'));
  });
}

async function loadLaserJobs() {
  try {
    const transaction = await laserJobStore();
    const jobs = await new Promise((resolve, reject) => {
      const request = transaction.objectStore('jobs').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = reject;
    });
    const recorded = new Map(jobs.map(job => [job.id, job]));
    for (const job of preparedLaserJobs) recorded.set(job.id, job);
    preparedLaserJobs = [...recorded.values()].sort((a, b) => b.id - a.id);
    preparedLaser ??= preparedLaserJobs[0] ?? null;
    renderHandoff();
    updateFrame();
  } catch {
    showHandoffFeedback('Browserens jobliste kunne ikke indlæses.');
  }
}

function renderHandoff() {
  const view = activeWorkspaceView;
  $('laser-handoff').hidden = machineMode !== 'laser' || !['machine', 'jobs'].includes(view);
  const list = $('laser-handoff-list');
  list.disabled = !preparedLaserJobs.length;
  list.replaceChildren(...(preparedLaserJobs.length ? preparedLaserJobs.map(job => {
    const time = new Intl.DateTimeFormat('da', { dateStyle: 'short', timeStyle: 'short' }).format(job.created);
    return new Option(job.name + ' · ' + time + ' · #' + job.id, String(job.id));
  }) : [new Option('Ingen klargjorte jobs', '')]));
  list.value = preparedLaser ? String(preparedLaser.id) : '';
  $('laser-handoff-start').hidden = view !== 'machine';
  $('laser-handoff-controls').hidden = view === 'machine';
  $('laser-handoff-clear').hidden = !preparedLaser;
  $('laser-handoff-note').hidden = !preparedLaser;
  $('laser-handoff-simulate').disabled = !preparedLaser;
  $('laser-handoff-download').disabled = !preparedLaser;
  $('laser-handoff-summary').textContent = preparedLaser
    ? preparedLaser.layers + (preparedLaser.layers === 1 ? ' operation · ' : ' operationer · ') +
      preparedLaser.paths + (preparedLaser.paths === 1 ? ' bane · ' : ' baner · ') +
      shown(preparedLaser.max[0] - preparedLaser.min[0]) + ' × ' + shown(preparedLaser.max[1] - preparedLaser.min[1]) + ' mm'
    : 'Klargør et job fra arbejdsfladen for at se eller hente det her.';
}

$('laser-prepare').addEventListener('click', async () => {
  if ($('laser-prepare').disabled) return;
  preparingLaser = true;
  updateLaserExport();
  try {
    const layers = laserJobLayers();
    const result = await api('/api/laser/export-layers', { layers });
    const job = {
      ...result, layers: layers.length, payload: { layers },
      name: (elements[0]?.label || 'Laserjob').slice(0, 60), created: Date.now(),
      ...laserBounds(laserMoves(result.gcode)),
    };
    job.id = await changeLaserJobs(store => store.add(job));
    preparedLaserJobs.unshift(job);
    preparedLaser = job;
    if (machineMode === 'laser') workspaceView('machine');
    showHandoffFeedback('');
  } catch (error) {
    feedback(error.message, true);
    $('feedback').scrollIntoView({ block: 'nearest' });
  } finally {
    preparingLaser = false;
    updateLaserExport();
  }
});
$('laser-handoff-download').addEventListener('click', () => {
  if (preparedLaser) downloadLaserProgram(preparedLaser.gcode);
});
$('laser-handoff-simulate').addEventListener('click', () => {
  if (!preparedLaser) return;
  try { showSimulation(laserMoves(preparedLaser.gcode)); }
  catch (error) { showHandoffFeedback(error.message); }
});

$('laser-handoff-design').addEventListener('click', () => workspaceView('design'));
$('laser-handoff-controls').addEventListener('click', () => workspaceView('machine'));
$('laser-handoff-list').addEventListener('change', event => {
  preparedLaser = preparedLaserJobs.find(job => job.id === Number(event.target.value)) ?? null;
  showHandoffFeedback('');
  renderHandoff();
  updateFrame();
});
$('laser-handoff-clear').addEventListener('click', async () => {
  if (!preparedLaser) return;
  const id = preparedLaser.id;
  try {
    await changeLaserJobs(store => store.delete(id));
    preparedLaserJobs = preparedLaserJobs.filter(job => job.id !== id);
    if (preparedLaser?.id === id) preparedLaser = preparedLaserJobs[0] ?? null;
    showHandoffFeedback('');
    renderHandoff();
    updateFrame();
  } catch (error) { showHandoffFeedback(error.message); }
});

const laserJobDialog = $('laser-job-dialog');
$('laser-handoff-start').addEventListener('click', () => {
  if (!preparedLaser) return;
  $('laser-job-ready').checked = false;
  $('laser-job-dialog-summary').textContent = preparedLaser.name + ' · ' + $('laser-handoff-summary').textContent;
  laserJobDialog.returnValue = 'cancel';
  laserJobDialog.showModal();
});
laserJobDialog.addEventListener('close', async () => {
  if (laserJobDialog.returnValue !== 'start' || $('laser-handoff-start').disabled || !preparedLaser) return;
  await runPhysicalLaserTest('/api/laser/run-job', preparedLaser.payload, 'job');
});

function laserBounds(moves) {
  const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  for (const { to } of moves) {
    for (const axis of [0, 1]) {
      min[axis] = Math.min(min[axis], to[axis]);
      max[axis] = Math.max(max[axis], to[axis]);
    }
  }
  return { min, max };
}

function testDesignFromHandoff(dry) {
  const { min, max } = preparedLaser;
  const points = dry ? laserMoves(preparedLaser.gcode).map(move => move.to) : [min, max];
  return { paths: [points.length === 1 ? [[0, 0], ...points] : points], width: max[0], height: max[1] };
}

function updateFrame() {
  const available = machineMode === 'laser' && laserView?.homed && laserView?.position?.state === 'Idle' &&
    !laserPending && !framePending && !frameStatus.active;
  $('laser-power-test').disabled = !available;
  $('laser-handoff-start').disabled = !available || !preparedLaser;
  $('laser-frame').disabled = !available || !(plan || preparedLaser);
  $('laser-dry').disabled = $('laser-frame').disabled;
  $('laser-frame-stop').hidden = !(frameStatus.active || framePending);
  $('laser-frame-stop').disabled = !frameStatus.active || frameStatus.stopping;
}

async function refreshFrame() {
  try {
    const next = await api('/api/laser/frame');
    const wasRunning = frameStatus.active;
    frameStatus.live = next.live;
    if (frameStatus.active !== next.active || frameStatus.stopping !== next.stopping) {
      frameStatus = next;
      renderLaser();
      if (wasRunning && !next.active && !framePending) await refreshLaser();
    }
  } catch {}
}

function confirmLaserTest(dry) {
  dryTest = dry;
  const dialog = $('laser-frame-dialog');
  $('laser-test-title').textContent = dry ? 'Start laserens tørtest' : 'Start laserens rammetest';
  $('laser-test-description').textContent = 'Hovedets aktuelle position bruges som testens nulpunkt. ' +
    (dry ? 'Hovedet følger banerne' : 'Hovedet følger ydermålene') +
    (preparedLaser ? ' fra det klargjorte job' : ' fra arbejdsfladen') +
    ' med laserudgangen på nul og vender tilbage til start.';
  dialog.returnValue = 'cancel';
  dialog.showModal();
}
$('laser-frame').addEventListener('click', () => confirmLaserTest(false));
$('laser-dry').addEventListener('click', () => confirmLaserTest(true));
$('laser-frame-dialog').addEventListener('close', async event => {
  if (event.currentTarget.returnValue !== 'start' || $('laser-frame').disabled) return;
  const target = preparedLaser ? testDesignFromHandoff(dryTest) : design;
  if (!target) return;
  if (dryTest && target.paths.reduce((count, path) => count + path.length, 0) > 2000) {
    $('laser-feedback').textContent = 'Tørtesten kan håndtere op til 2.000 punkter. Vælg Vis kørslen for at simulere hele jobbet.';
    return;
  }
  await runPhysicalLaserTest('/api/laser/frame', { ...target, dry: dryTest });
});

const powerTestDialog = $('laser-power-dialog');
$('laser-power-test').addEventListener('click', () => {
  $('laser-test-ready').checked = false;
  powerTestDialog.returnValue = 'cancel';
  powerTestDialog.showModal();
});
powerTestDialog.addEventListener('close', async () => {
  if (powerTestDialog.returnValue !== 'start' || $('laser-power-test').disabled) return;
  await runPhysicalLaserTest('/api/laser/power-test', { feed: $('laser-test-feed').valueAsNumber }, 'power');
});

async function runPhysicalLaserTest(url, data, kind) {
  framePending = true;
  powerTestPending = kind === 'power';
  laserJobPending = kind === 'job';
  followLaserRun();
  $('laser-feedback').textContent = '';
  renderLaser();
  try {
    const result = await api(url, data);
    laserView = result.laser;
    $('laser-feedback').textContent = result.stopped ? 'Kørslen er stoppet.' :
      kind === 'job' ? 'Jobbet er færdigt. Laserudgangen er slukket.' :
      kind === 'power' ? 'Effekttesten er færdig. Laserudgangen er slukket.' : 'Testen er færdig. Hovedet er tilbage ved start.';
  } catch (error) {
    $('laser-feedback').textContent = error.message;
  } finally {
    framePending = false;
    powerTestPending = false;
    laserJobPending = false;
    await refreshFrame();
    await refreshLaser();
    renderLaser();
  }
}
$('laser-frame-stop').addEventListener('click', async () => {
  try {
    await api('/api/laser/frame/stop', {});
    await refreshFrame();
  } catch (error) {
    $('laser-feedback').textContent = error.message;
  }
});
function followLaserRun() {
  if (machineMode !== 'laser') { followingLaserRun = false; return; }
  const state = laserView?.position?.state;
  const running = frameStatus.active || framePending || state === 'Run' ||
    (followingLaserRun && ['Hold', 'Door'].includes(state));
  if (!running || followingLaserRun) {
    followingLaserRun = running;
    return;
  }
  followingLaserRun = true;
  workspaceView('machine');
  if (toolsView?.camera) showCamera(true);
  else {
    autoOpenCamera = true;
    refreshTools(false);
  }
}

async function monitorLaser() {
  if (monitoringLaser) return;
  monitoringLaser = true;
  try {
    await refreshFrame();
    if (machineMode === 'laser' && !laserPending && !framePending && !frameStatus.active) {
      try {
        const status = await api('/api/laser/status');
        if (!laserPending && !framePending && !frameStatus.active) {
          laserView = status;
          renderLaser();
        }
      } catch {
        // Keep the last reading when a controller operation holds the USB port.
      }
    }
    followLaserRun();
    if (!laserPanel.hidden) renderLive(frameStatus.active || framePending ? frameStatus.live : null);
  } finally { monitoringLaser = false; }
}
setInterval(monitorLaser, 1000);

const presetFields = ['laser-operation', 'laser-feed', 'laser-power', 'laser-passes', 'laser-interval'];
let presets = [];
try {
  const saved = JSON.parse(localStorage.getItem('kerfbound-material-profiles') || '[]');
  if (Array.isArray(saved)) presets = saved.filter(item => typeof item?.name === 'string' && Array.isArray(item.values)).slice(0, 40);
} catch {}
function renderPresets(selected = '') {
  $('laser-preset').replaceChildren(new Option('Vælg en gemt profil', ''),
    ...presets.map(item => new Option(item.name, item.name)));
  $('laser-preset').value = selected;
  $('laser-remove-preset').disabled = !selected;
}
function persistPresets() {
  try {
    localStorage.setItem('kerfbound-material-profiles', JSON.stringify(presets));
    return true;
  } catch {
    feedback('Browseren kunne ikke gemme materialeprofilen.', true);
    return false;
  }
}
$('laser-preset').addEventListener('change', () => {
  const item = presets.find(item => item.name === $('laser-preset').value);
  $('laser-remove-preset').disabled = !item;
  if (!item) return;
  $('laser-preset-name').value = item.name;
  presetFields.forEach((id, index) => { $(id).value = item.values[index]; });
  syncLaserOperation();
  renderLayers();
});
$('laser-save-preset').addEventListener('click', () => {
  const name = $('laser-preset-name').value.trim();
  if (!name) { feedback('Giv materialeprofilen et navn.', true); return; }
  if (!presetFields.every(id => $(id).reportValidity())) return;
  const previous = presets;
  const existing = presets.findIndex(item => item.name === name);
  if (existing < 0 && presets.length >= 40) { feedback('Der kan gemmes op til 40 profiler.', true); return; }
  presets = previous.slice();
  const record = { name, values: presetFields.map(id => $(id).value) };
  if (existing >= 0) presets[existing] = record;
  else presets.push(record);
  if (!persistPresets()) { presets = previous; return; }
  renderPresets(name);
  feedback('Materialeprofilen er gemt i denne browser.');
});
$('laser-remove-preset').addEventListener('click', () => {
  const selected = $('laser-preset').value;
  if (!selected) return;
  const previous = presets;
  presets = previous.filter(item => item.name !== selected);
  if (!persistPresets()) { presets = previous; return; }
  renderPresets();
  feedback('Materialeprofilen er fjernet.');
});
renderPresets();


function currentLaserSettings() {
  return parseLayer({
    mode: $('laser-operation').value, order: $('laser-layer-order').valueAsNumber,
    feed: $('laser-feed').valueAsNumber, power: $('laser-power').valueAsNumber,
    passes: $('laser-passes').valueAsNumber, interval: $('laser-interval').valueAsNumber,
  });
}
let editingOperation = null;
const operationName = operation => operation.mode === 'fill' ? 'Fyldgravering' : 'Kontur / skæring';

function jobOperations() {
  const common = currentLaserSettings();
  const explicit = elements.some(item => Array.isArray(item.laser));
  return elements.flatMap(item => {
    const operations = item.laser?.length ? item.laser : [{ ...common, output: !explicit }];
    return operations.map((operation, index) => ({ item, operation, index: operations === item.laser ? index : null }));
  }).sort((a, b) => a.operation.order - b.operation.order);
}

function loadOperation(operation) {
  for (const [field, value] of Object.entries({
    operation: operation.mode, 'layer-order': operation.order, feed: operation.feed,
    power: operation.power, passes: operation.passes, interval: operation.interval,
  })) $('laser-' + field).value = value;
  syncLaserOperation();
}

function renderLayers() {
  if (machineMode !== 'laser') return;
  const item = activeElement();
  if (editingOperation && (editingOperation.item !== item || !item.laser?.[editingOperation.index])) editingOperation = null;
  $('laser-assign-layer').disabled = !item;
  $('laser-assign-layer').textContent = editingOperation ? 'Gem operation' : 'Tilføj operation';
  $('laser-clear-layer').hidden = !editingOperation;
  $('laser-edit-target').textContent = editingOperation ? 'Redigerer: ' + item.label :
    item ? 'Valgt objekt: ' + item.label : 'Vælg tekst eller figur på arbejdsfladen.';
  let operations;
  try { operations = jobOperations(); }
  catch { return; }
  $('laser-layer-list').replaceChildren(...operations.map(({item, operation, index}) => {
    const row = document.createElement('tr');
    const addCell = value => {
      const cell = row.insertCell();
      cell.textContent = value;
      return cell;
    };
    addCell(operation.order);
    addCell(item.label + ' · ' + operationName(operation));
    addCell(operation.feed + ' mm/min / ' + operation.power + ' %');
    addCell(operation.passes + '×');
    const output = document.createElement('input');
    output.type = 'checkbox';
    output.checked = operation.output !== false;
    output.setAttribute('aria-label', 'Med i fil: ' + item.label + ' · ' + operationName(operation));
    output.addEventListener('change', () => {
      remember();
      const next = { ...operation, output: output.checked };
      if (index === null) {
        if (!elements.some(element => Array.isArray(element.laser))) {
          for (const element of elements) element.laser = [{ ...operation }];
        }
        item.laser = [next];
      }
      else item.laser[index] = next;
      storeDraft();
      renderLayers();
    });
    row.insertCell().append(output);
    const actions = row.insertCell();
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'secondary';
    edit.textContent = 'Redigér';
    edit.addEventListener('click', () => {
      if (index === null) {
        remember();
        item.laser = [operation];
        storeDraft();
      }
      selected = item.id;
      editingOperation = { item, index: index ?? 0 };
      loadOperation(operation);
      inspector();
      draw();
    });
    actions.append(edit);
    if (index !== null) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'link-button';
      remove.textContent = 'Fjern';
      remove.addEventListener('click', () => {
        remember();
        item.laser.splice(index, 1);
        editingOperation = null;
        storeDraft();
        renderLayers();
      });
      actions.append(remove);
    }
    return row;
  }));
}

$('laser-assign-layer').addEventListener('click', () => {
  const item = activeElement();
  if (!item) return;
  try {
    const operation = currentLaserSettings();
    remember();
    item.laser ??= [];
    if (!editingOperation && elements.reduce((count, element) => count + (element.laser?.length || 0), 0) >= 50) {
      throw new Error('En jobfil kan indeholde op til 50 operationer.');
    }
    if (editingOperation?.item === item) {
      const { index } = editingOperation;
      item.laser[index] = { ...operation, output: item.laser[index].output };
      editingOperation = null;
    } else {
      item.laser.push(operation);
    }
    storeDraft();
    renderLayers();
  } catch (failure) { feedback(failure.message, true); }
});
$('laser-clear-layer').addEventListener('click', () => {
  editingOperation = null;
  renderLayers();
});
for (const field of [...presetFields, 'laser-layer-order']) $(field).addEventListener('change', renderLayers);

const menus = [...document.querySelectorAll('.menu-bar details')];
function closeMenus(except) { for (const menu of menus) if (menu !== except) menu.open = false; }
for (const menu of menus) menu.addEventListener('toggle', () => { if (menu.open) closeMenus(menu); });
document.addEventListener('click', event => { if (!event.target.closest('.menu-bar')) closeMenus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    const open = menus.find(menu => menu.open);
    closeMenus();
    open?.querySelector('summary').focus();
  }
});
const navToggle = $('nav-toggle');
function mobileNavigation(open) {
  $('app-sidebar').classList.toggle('nav-open', open);
  navToggle.setAttribute('aria-expanded', String(open));
}
navToggle.addEventListener('click', () => mobileNavigation(navToggle.getAttribute('aria-expanded') !== 'true'));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
    mobileNavigation(false);
    navToggle.focus();
  }
});
function workspaceView(view) {
  closeMenus();
  mobileNavigation(false);
  if (activeWorkspaceView !== view) window.scrollTo({ top: 0, behavior: 'instant' });
  activeWorkspaceView = view;
  $('machine-context').textContent = view === 'app' ? 'Kerfbound' : machineMode === 'laser' ? 'Laser · M81' : 'Vinyl · Megacut';
  $('workspace-title').textContent = {
    design: 'Arbejdsflade', machine: 'Maskinstyring', jobs: machineMode === 'laser' ? 'Klargjorte jobs' : 'Jobkø', setup: 'Maskinindstillinger', app: 'Programindstillinger',
  }[view];
  for (const button of document.querySelectorAll('.menu-bar [data-view]')) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('setup-panel').hidden = view !== 'setup';
  $('app-panel').hidden = view !== 'app';
  $('vinyl-machine').hidden = machineMode !== 'vinyl' || view !== 'machine';
  renderVinylSettings();
  $('workspace').hidden = view !== 'design';
  $('jobs').hidden = machineMode !== 'vinyl' || !['jobs', 'machine'].includes(view);
  laserPanel.hidden = machineMode !== 'laser' || view !== 'machine';
  renderHandoff();
  updateFrame();
  if (laserPanel.hidden) {
    autoOpenCamera = false;
    if (cameraShowing) showCamera(false);
  }
  if (view === 'design') draw();
}
function renderVinylSettings() {
  const summary = $('vinyl-machine-summary');
  summary.textContent = [
    summary.dataset.connection || 'Afventer USB-status',
    'Arbejdsbredde ' + shown($('machine_width').valueAsNumber) + ' mm',
    'Folie ' + shown($('area_x').valueAsNumber) + ' × ' + shown($('area_y').valueAsNumber) + ' mm',
  ].join(' · ');
}

$('vinyl-open-settings').addEventListener('click', () => workspaceView('setup'));
$('vinyl-edit-material').addEventListener('click', () => workspaceView('setup'));
$('vinyl-open-design').addEventListener('click', () => workspaceView('design'));

for (const button of document.querySelectorAll('[data-view]')) button.addEventListener('click', () => workspaceView(button.dataset.view));
for (const button of document.querySelectorAll('[data-tool]')) button.addEventListener('click', () => {
  $(button.dataset.tool).click();
  closeMenus();
});
document.querySelector('[data-import-menu]').addEventListener('click', () => {
  workspaceView('design');
  document.querySelector('[data-tab=file]').click();
  $('file').click();
});
$('project-file').addEventListener('change', () => workspaceView('design'));
$('save-project').addEventListener('click', () => closeMenus());


$('setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const unit = id => ({
    via: $('setup-' + id + '-via').value, url: $('setup-' + id + '-url').value.trim(),
    channel: $('setup-' + id + '-channel').valueAsNumber, entity: $('setup-' + id + '-entity').value.trim(),
  });
  const button = event.submitter;
  button.disabled = true;
  try {
    toolsView = await api('/api/laser/setup', {
      key: $('setup-key').value, token: $('setup-token').value, air: unit('air'), exhaust: unit('exhaust'),
    });
    $('setup-status').textContent = 'Relæerne er gemt.';
    $('setup-form').reset();
    renderTools();
  } catch (failure) { $('setup-status').textContent = failure.message; }
  finally { $('setup-key').value = ''; button.disabled = false; }
});

$('camera-setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const camera = $('setup-camera').value.trim();
  const removeCamera = $('setup-remove-camera').checked;
  const message = $('camera-setup-status');
  if (!camera && !removeCamera) {
    message.textContent = 'Indtast kameraets RTSP/RTSPS-adresse.';
    return;
  }
  const button = event.submitter;
  button.disabled = true;
  try {
    toolsView = await api('/api/laser/setup', { camera, remove_camera: removeCamera });
    message.textContent = removeCamera ? 'Kameraet er frakoblet.' : 'Kameraet er gemt. Åbn Maskinstyring for at vise livebilledet.';
    event.target.reset();
    renderTools();
  } catch (failure) { message.textContent = failure.message; }
  finally { button.disabled = false; }
});

function syncSetupFields() {
  let usesHomeAssistant = false;
  for (const outlet of ['air', 'exhaust']) {
    const via = $('setup-' + outlet + '-via').value;
    const url = $('setup-' + outlet + '-url');
    url.closest('label').hidden = !['shelly','home_assistant'].includes(via);
    url.placeholder = via === 'shelly' ? '192.168.1.25' : 'http://homeassistant.local:8123';
    $('setup-' + outlet + '-channel').closest('label').hidden = via !== 'shelly';
    $('setup-' + outlet + '-entity').closest('label').hidden = via !== 'home_assistant';
    usesHomeAssistant ||= via === 'home_assistant';
  }
  $('setup-token').closest('label').hidden = !usesHomeAssistant;
}
for (const id of ['setup-air-via','setup-exhaust-via']) $(id).addEventListener('change', syncSetupFields);
$('setup-form').addEventListener('reset', () => queueMicrotask(syncSetupFields));
syncSetupFields();
$('setup-remove-camera').addEventListener('change', event => { $('setup-camera').disabled = event.target.checked; });
$('camera-setup-form').addEventListener('reset', () => { $('setup-camera').disabled = false; });

const laserDefaultFields = ['mode', 'feed', 'power', 'passes', 'interval'];
function readLaserDefaults() {
  const form = $('laser-default-form');
  return parseLayer(Object.fromEntries([
    ['order', 1],
    ...laserDefaultFields.map(key => {
      const field = form.querySelector('#laser-default-' + key);
      return [key, key === 'mode' ? field.value : field.valueAsNumber];
    }),
  ]));
}
$('laser-default-form').addEventListener('submit', event => {
  event.preventDefault();
  const status = $('laser-default-message');
  try {
    const defaults = readLaserDefaults();
    localStorage.setItem('kerfbound-laser-defaults', JSON.stringify(defaults));
    editingOperation = null;
    loadOperation(defaults);
    renderLayers();
    status.textContent = 'Standardindstillingerne for Laser er gemt i denne browser.';
  } catch (error) { status.textContent = error.message; }
  status.hidden = false;
});

function restoreMachinePreferences() {
  try {
    const defaults = parseLayer(JSON.parse(localStorage.getItem('kerfbound-laser-defaults') || 'null'));
    if (defaults) {
      for (const key of laserDefaultFields) $('laser-default-' + key).value = defaults[key];
      loadOperation(defaults);
    }
    if (localStorage.getItem('kerfbound-machine') === 'laser') switchMachine('laser');
  } catch {}
  renderVinylSettings();
}

function laserJobLayers() {
  if (!elements.some(item => Array.isArray(item.laser))) {
    return [{ ...currentLaserSettings(), design }];
  }
  const layers = jobOperations().filter(({operation}) => operation.output !== false).map(({item, operation}) => {
    const outlines = geometry(item);
    return {
      ...operation,
      design: { paths: outlines.paths, width: item.x + outlines.width, height: item.y + outlines.height },
    };
  });
  if (!layers.length) throw new Error('Vælg mindst én operation under Med i fil.');
  return layers;
}

function laserProgram() {
  return api('/api/laser/export-layers', { layers: laserJobLayers() });
}

function drawingContext(canvas, bounds) {
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = box.width * dpr;
  canvas.height = box.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const scale = Math.min((box.width - 26) / Math.max(1, bounds[0]), (box.height - 26) / Math.max(1, bounds[1]));
  const x = (box.width - bounds[0] * scale) / 2;
  const y = (box.height + bounds[1] * scale) / 2;
  const theme = getComputedStyle(document.documentElement);
  const color = key => theme.getPropertyValue(key).trim();
  ctx.fillStyle = color('--board');
  ctx.fillRect(x, y - bounds[1] * scale, bounds[0] * scale, bounds[1] * scale);
  ctx.strokeStyle = color('--grid');
  ctx.strokeRect(x, y - bounds[1] * scale, bounds[0] * scale, bounds[1] * scale);
  return { ctx, project: p => [x + p[0] * scale, y - p[1] * scale], color };
}

function strokeSegment(ctx, project, from, to) {
  ctx.moveTo(...project(from));
  ctx.lineTo(...project(to));
}

function renderLive(live) {
  const pos = live?.position || laserView?.position?.machine;
  const label = $('live-progress');
  label.textContent = pos ? 'X ' + shown(pos[0]) + ' · Y ' + shown(pos[1]) + ' mm' : 'Afventer controllerposition';
  if (live?.total) label.textContent += ' · ' + live.completed + ' / ' + live.total + (live.job ? ' bevægelser sendt' : ' punkter');
  const limits = laserView?.profile?.settings;
  const surface = drawingContext($('live-canvas'), [limits?.[130] || 810, limits?.[131] || 460]);
  if (!surface || !pos) return;
  const { ctx, project, color } = surface;
  ctx.strokeStyle = color('--cut');
  ctx.beginPath();
  const trail = live?.trail || [];
  for (let i = 1; i < trail.length; i++) strokeSegment(ctx, project, trail[i - 1], trail[i]);
  ctx.stroke();
  ctx.fillStyle = color('--highlight');
  ctx.beginPath();
  ctx.arc(...project(pos), 5, 0, Math.PI * 2);
  ctx.fill();
}

function vinylMoves(current) {
  const moves = [];
  let from = [0, 0];
  const move = (to, engaged) => {
    moves.push({ from, to, engaged, speed: 30 });
    from = to;
  };
  for (const line of current.paths) {
    for (const [index, raw] of line.entries()) move(raw.map(value => Math.round(value * 40) / 40), index > 0);
  }
  if (current.return_to_origin) move([0, 0], false);
  return moves;
}

function laserMoves(gcode) {
  let from = [0, 0], power = 0, feed = 600;
  const moves = [];
  for (const line of gcode.split('\n')) {
    if (line === 'M5' || line === 'M4 S0') power = 0;
    const match = /^G([01]) X(-?[0-9.]+) Y(-?[0-9.]+)(?: F([0-9.]+) S([0-9.]+))?$/.exec(line);
    if (!match) continue;
    const [, mode, x, y, nextFeed, nextPower] = match;
    if (nextFeed) { feed = Number(nextFeed); power = Number(nextPower); }
    const to = [Number(x), Number(y)];
    moves.push({ from, to, engaged: mode === '1' && power > 0, speed: mode === '1' ? feed / 60 : 30 });
    from = to;
  }
  return moves;
}

let simulation;
let animationId;
function paintSimulation() {
  if (!simulation) return;
  const state = simulation;
  const surface = drawingContext($('simulation-canvas'), state.bounds);
  if (!surface) return;
  const { ctx, project, color } = surface;
  for (const engaged of [false, true]) {
    ctx.strokeStyle = color(engaged ? '--ruler' : '--grid');
    ctx.globalAlpha = engaged ? .48 : .65;
    ctx.beginPath();
    for (const move of state.moves) if (move.engaged === engaged) strokeSegment(ctx, project, move.from, move.to);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  let head = [0, 0];
  const time = state.cursor * state.length;
  ctx.strokeStyle = color('--cut');
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const move of state.moves) {
    if (time < move.start) break;
    const fraction = Math.min(1, (time - move.start) / Math.max(.001, move.end - move.start));
    head = move.from.map((value, axis) => value + (move.to[axis] - value) * fraction);
    strokeSegment(ctx, project, move.from, head);
  }
  ctx.stroke();
  ctx.fillStyle = color('--highlight');
  ctx.beginPath();
  ctx.arc(...project(head), 4, 0, Math.PI * 2);
  ctx.fill();
  $('simulation-seek').value = Math.round(state.cursor * 1000);
  $('simulation-readout').textContent = Math.round(state.cursor * 100) + ' % · X ' + shown(head[0]) + ' · Y ' + shown(head[1]) + ' mm';
}

function simulateTick(now) {
  if (!simulation?.playing) return;
  const state = simulation;
  if (!state.previous) state.previous = now;
  state.cursor = Math.min(1, state.cursor + (now - state.previous) / (1000 * state.playTime));
  state.previous = now;
  paintSimulation();
  if (state.cursor === 1) {
    state.playing = false;
    $('simulation-play').textContent = 'Afspil igen';
  } else animationId = requestAnimationFrame(simulateTick);
}

function showSimulation(moves) {
  if (!moves.length) throw new Error('Jobbet har ingen bane at vise.');
  let length = 0;
  let bounds = [1, 1];
  for (const move of moves) {
    move.start = length;
    length += Math.hypot(move.to[0] - move.from[0], move.to[1] - move.from[1]) / move.speed;
    move.end = length;
    bounds = bounds.map((value, axis) => Math.max(value, move.to[axis] * 1.05));
  }
  simulation = { moves, length, bounds, cursor: 0, playing: false, playTime: Math.min(22, Math.max(4, length)) };
  $('simulation-play').textContent = 'Afspil';
  $('simulation-dialog').showModal();
  paintSimulation();
}
$('simulate-job').addEventListener('click', async () => {
  if (!plan) return;
  const button = $('simulate-job');
  button.disabled = true;
  try {
    const current = plan;
    const moves = machineMode === 'laser' ? laserMoves((await laserProgram()).gcode) : vinylMoves(current);
    showSimulation(moves);
  } catch (error) { feedback(error.message, true); }
  finally { button.disabled = !plan; }
});
$('simulation-play').addEventListener('click', () => {
  if (!simulation) return;
  if (simulation.cursor >= 1) simulation.cursor = 0;
  simulation.playing = !simulation.playing;
  simulation.previous = null;
  $('simulation-play').textContent = simulation.playing ? 'Pause' : 'Afspil';
  if (simulation.playing) animationId = requestAnimationFrame(simulateTick);
  else cancelAnimationFrame(animationId);
});
$('simulation-seek').addEventListener('input', event => {
  if (!simulation) return;
  simulation.cursor = event.target.valueAsNumber / 1000;
  paintSimulation();
});
$('simulation-close').addEventListener('click', () => $('simulation-dialog').close());
$('simulation-dialog').addEventListener('close', () => { cancelAnimationFrame(animationId); simulation = null; });
new ResizeObserver(paintSimulation).observe($('simulation-canvas'));

restoreMachinePreferences();
loadLaserJobs();
