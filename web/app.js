'use strict';

const $ = id => document.getElementById(id);
const themeMedia = matchMedia('(prefers-color-scheme: dark)');
let design = null;
let plan = null;
let name = '';
let bitmapFile = null;
let tracedElement = null;
let previewTimer;
let previewVersion = 0;
let sourceVersion = 0;
let statusReady = false;
let jobsSignature = '';
let statusRequest = 0;
let jobToStart;
let loading = false;
let displayTheme = 'auto';
let palette = 'forest';

const elements = [];
const undoStack = [];
const redoStack = [];
const projectNumbers = ['area_x', 'area_y', 'copies', 'columns', 'spacing', 'weed', 'overcut'];
const projectToggles = ['inside_first', 'return_to_origin'];
let selected = null;
let sequence = 0;
let editTextTarget = null;
let placeText = false;
let view = null;
let drag = null;

const activeElement = () => elements.find(element => element.id === selected);
const roundMm = value => Math.round(value * 1000) / 1000;
const defaultTitle = 'Arbejdsflade';

function geometry(item) {
  const size = item.base.width || item.base.height;
  const scale = item.size / size;
  const angle = item.angle * Math.PI / 180;
  const sine = Math.sin(angle), cosine = Math.cos(angle);
  const a = (item.mirror ? -1 : 1) * scale;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const paths = item.base.paths.map(line => line.map(([x, y]) => {
    const px = x * a * cosine - y * scale * sine;
    const py = x * a * sine + y * scale * cosine;
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
    return [px, py];
  }));
  for (const line of paths) {
    for (const point of line) {
      point[0] = item.x + point[0] - minX;
      point[1] = item.y + point[1] - minY;
    }
  }
  return { paths, width: maxX - minX, height: maxY - minY };
}

function composition() {
  let width = 0, height = 0;
  const paths = [];
  for (const item of elements) {
    const outline = geometry(item);
    paths.push(...outline.paths);
    width = Math.max(width, item.x + outline.width);
    height = Math.max(height, item.y + outline.height);
  }
  return paths.length ? { paths, width, height } : null;
}

function projectSettings() {
  const values = document.documentElement.dataset.machine === 'laser' ? settings() : null;
  if (values) return Object.fromEntries([...projectNumbers, ...projectToggles].map(id => [id, values[id]]));
  return Object.fromEntries([
    ...projectNumbers.map(id => [id, $(id).valueAsNumber]),
    ...projectToggles.map(id => [id, $(id).checked]),
  ]);
}

function applyProjectSettings(values) {
  if (document.documentElement.dataset.machine === 'laser') return;
  for (const id of projectNumbers) $(id).value = values[id];
  for (const id of projectToggles) $(id).checked = values[id];
  matchFoil();
  storeMaterial();
}

function snapshot(includeSettings = false) {
  return {
    selected, elements: elements.map(item => ({ ...item })),
    settings: includeSettings ? projectSettings() : null,
  };
}

function historyButtons() {
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
}

function remember(includeSettings = false) {
  undoStack.push(snapshot(includeSettings));
  if (undoStack.length > 25) undoStack.shift();
  redoStack.length = 0;
  historyButtons();
}

function restore(from, to) {
  const previous = from.pop();
  if (!previous) return;
  to.push(snapshot(!!previous.settings));
  elements.splice(0, elements.length, ...previous.elements);
  selected = previous.selected;
  if (previous.settings) applyProjectSettings(previous.settings);
  inspector();
  rebuild();
}

function saveProject() {
  if (!elements.length) return;
  const measures = projectSettings();
  if (document.documentElement.dataset.machine !== 'laser' && projectNumbers.some(id => !Number.isFinite(measures[id]) || !$(id).validity.valid)) {
    feedback('Ret materialemål og skærevalg, før du gemmer projektet.', true);
    return;
  }
  const file = new Blob([JSON.stringify({ version: 1, machine: document.documentElement.dataset.machine || 'vinyl', elements, selected, settings: measures })], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = (name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').slice(0, 60) || 'Kerfbound') + '.kerfbound';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseLayer(value) {
  if (!value) return null;
  if (!['line', 'fill'].includes(value.mode) || !Number.isInteger(value.order) || value.order < 1 || value.order > 99 ||
      !Number.isInteger(value.feed) || value.feed < 1 || value.feed > 10000 ||
      !Number.isFinite(value.power) || value.power < 0 || value.power > 100 ||
      !Number.isInteger(value.passes) || value.passes < 1 || value.passes > 10 ||
      !Number.isFinite(value.interval) || value.interval < .1 || value.interval > 5) {
    throw new Error('Laserlaget har ugyldige indstillinger.');
  }
  return { mode: value.mode, order: value.order, feed: value.feed, power: value.power, passes: value.passes, interval: value.interval, output: value.output !== false };
}
function decodeProject(data) {
  const error = () => new Error('Projektfilen indeholder ugyldige data.');
  const range = (number, low, high) => Number.isFinite(number) && number >= low && number <= high;
  if (data?.version !== 1 || !Array.isArray(data.elements) || !data.elements.length || data.elements.length > 50) {
    throw new Error('Vælg en gyldig Kerfbound-projektfil.');
  }
  const used = new Set();
  let points = 0;
  const items = data.elements.map(item => {
    if (!item || !Number.isSafeInteger(item.id) || item.id < 1 || item.id > 1_000_000 ||
        used.has(item.id) || typeof item.label !== 'string' || item.label.length > 256 ||
        !range(item.size, .025, 100000) || !range(item.x, 0, 100000) ||
        !range(item.y, 0, 100000) || !range(item.angle, -360, 360) || typeof item.mirror !== 'boolean') throw error();
    const { width, height, paths } = item.base || {};
    if (!range(width, 0, 1_000_000) || !range(height, 0, 1_000_000) || !(width || height) ||
        !Array.isArray(paths) || !paths.length) throw error();
    for (const line of paths) {
      if (!Array.isArray(line) || line.length < 2) throw error();
      points += line.length;
      if (points > 40_000 || line.some(p => !Array.isArray(p) || p.length !== 2 ||
          !range(p[0], 0, width + .00001) || !range(p[1], 0, height + .00001))) throw error();
    }
    const text = item.text;
    if (text != null && (text.format !== 'text' || typeof text.text !== 'string' || text.text.length > 1600 ||
        typeof text.family !== 'string' || text.family.length > 256 || typeof text.bold !== 'boolean' ||
        typeof text.italic !== 'boolean')) throw error();
    const operations = Array.isArray(item.laser) ? item.laser : item.laser ? [item.laser] : [];
    if (operations.length > 50 || operations.some(operation => !operation)) throw error();
    used.add(item.id);
    return { id: item.id, label: item.label, size: item.size, x: item.x, y: item.y, angle: item.angle,
      mirror: item.mirror, text: text ? { format: 'text', text: text.text, family: text.family, bold: text.bold, italic: text.italic } : null,
      base: { width, height, paths }, laser: item.laser == null ? null : operations.map(parseLayer) };
  });
  const measures = decodeProjectSettings(data.settings);
  return { machine: ['vinyl', 'laser'].includes(data.machine) ? data.machine : null, elements: items, settings: measures, selected: used.has(data.selected) ? data.selected : items[0].id };
}

function decodeProjectSettings(settings) {
  const invalid = () => new Error('Projektfilen indeholder ugyldige maskinindstillinger.');
  const range = (number, low, high) => Number.isFinite(number) && number >= low && number <= high;
  const measures = {};
  for (const id of projectNumbers) {
    const field = $(id);
    const value = settings?.[id];
    if (!range(value, Number(field.min), Number(field.max)) ||
        (field.step === '1' && !Number.isInteger(value))) throw invalid();
    measures[id] = value;
  }
  for (const id of projectToggles) {
    if (typeof settings?.[id] !== 'boolean') throw invalid();
    measures[id] = settings[id];
  }
  return measures;
}

async function openProject(file) {
  if (!file) return;
  try {
    if (file.size > 4_000_000) throw new Error('Projektfilen må højst fylde 4 MB.');
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('Projektfilen kunne ikke læses.'); }
    const project = decodeProject(data);
    if (project.machine) switchMachine(project.machine);
    remember(true);
    ++sourceVersion;
    elements.splice(0, elements.length, ...project.elements);
    selected = project.selected;
    sequence = Math.max(sequence, ...elements.map(item => item.id));
    tracedElement = null;
    editTextTarget = null;
    $('inline-text').hidden = true;
    applyProjectSettings(project.settings);
    inspector();
    rebuild();
  } catch (error) { feedback(error.message, true); }
}

function loadPreferences() {
  const read = key => JSON.parse(localStorage.getItem('kerfbound-' + key) || 'null');
  try {
    const saved = read('material');
    if (saved) {
      $('machine_width').value = saved.machine;
      $('area_x').value = saved.width;
      $('area_y').value = saved.length;
    }
    const presets = read('foils') || [];
    for (const [width, length] of presets) addFoilOption(width, length);
    matchFoil();
  } catch {}
  try {
    const saved = read('draft');
    if (saved && Array.isArray(saved.elements)) {
      elements.push(...saved.elements);
      sequence = Math.max(0, ...elements.map(item => item.id));
      selected = saved.selected;
      if (saved.settings) applyProjectSettings(decodeProjectSettings(saved.settings));
    }
  } catch {}
}

function draftKey(mode = document.documentElement.dataset.machine) {
  return mode === 'laser' ? 'kerfbound-laser-draft' : 'kerfbound-draft';
}

function storeDraft() {
  try {
    const measures = projectSettings();
    const settings = document.documentElement.dataset.machine === 'laser' || projectNumbers.every(id => Number.isFinite(measures[id]) && $(id).validity.valid)
      ? measures : null;
    const value = JSON.stringify({ elements, selected, settings });
    if (value.length < 2_500_000) localStorage.setItem(draftKey(), value);
    else localStorage.removeItem(draftKey());
  } catch {}
}

function inspector() {
  const item = activeElement();
  const options = elements.map(element => new Option(element.label, String(element.id)));
  $('elements').replaceChildren(...options);
  $('elements').value = item ? String(item.id) : '';
  $('layout').disabled = !item;
  for (const id of ['duplicate', 'remove-element']) $(id).disabled = !item;
  $('edit-text').disabled = !item?.text;
  historyButtons();
  $('save-project').disabled = !elements.length;
  if (item) fillInspector(item);
  if (typeof renderLayers === 'function') renderLayers();
}
function fillInspector(item) {
  $('width').value = roundMm(item.size);
  $('x').value = roundMm(item.x);
  $('y').value = roundMm(item.y);
  $('rotation').value = roundMm(item.angle);
  $('mirror').checked = item.mirror;
  $('size-label').firstChild.nodeValue = item.base.width ? 'Bredde før rotation (mm)' : 'Højde før rotation (mm)';
}

function rebuild(save = true) {
  design = composition();
  name = elements.length === 1 ? elements[0].label : defaultTitle;
  $('file-name').textContent = elements.length === 1 ? name : elements.length + ' elementer på pladen';
  $('file-name').hidden = !elements.length;
  plan = null;
  if (save) storeDraft();
  if (design) preview();
  else {
    clearTimeout(previewTimer);
    ++previewVersion;
    setActions();
    draw();
  }
}

function addElement(base, label, input, edit) {
  const existing = elements.find(item => item.id === edit?.id);
  if (!existing && (elements.length >= 50 || elements.reduce((sum, item) =>
    sum + item.base.paths.reduce((count, path) => count + path.length, 0), 0) +
    base.paths.reduce((count, path) => count + path.length, 0) > 40000)) {
    throw new Error('Arbejdsfladen kan rumme op til 50 elementer og 40.000 punkter.');
  }
  remember();
  const text = input.format === 'text' ? input : null;
  if (existing) {
    if (text && existing.text) {
      const previousSize = existing.base.width || existing.base.height;
      existing.size = Math.max(.025, existing.size * (base.width || base.height) / previousSize);
    }
    Object.assign(existing, { base, label, text });
    selected = existing.id;
  } else {
    const current = activeElement();
    const previousOffset = current ? current.x + geometry(current).width + 4 : 0;
    const size = Math.max(.025, base.width || base.height);
    const x = previousOffset + size <= $('area_x').valueAsNumber ? previousOffset : 0;
    const y = current && x === 0 ? current.y + geometry(current).height + 4 : 0;
    const item = { id: ++sequence, base, label, size, angle: 0, mirror: false, text, x: edit?.x ?? x, y: edit?.y ?? y };
    elements.push(item);
    selected = item.id;
  }
  inspector();
  rebuild();
}

function elementAt(x, y, padding) {
  return [...elements].reverse().find(item => {
    const outline = geometry(item);
    return x >= item.x - padding && y >= item.y - padding &&
      x <= item.x + outline.width + padding && y <= item.y + outline.height + padding;
  });
}
function world(event, drawing = view) {
  const bounds = $('canvas').getBoundingClientRect();
  const sx = event.clientX - bounds.left, sy = event.clientY - bounds.top;
  return { x: (sx - drawing.left) / drawing.scale - drawing.shift,
           y: (drawing.bottom - sy) / drawing.scale - drawing.shift, sx, sy };
}
function selectElement(item) {
  selected = item?.id ?? null;
  inspector();
  draw();
}
function textPlace(enabled) {
  placeText = enabled;
  $('place-text').setAttribute('aria-pressed', String(enabled));
  $('canvas').classList.toggle('positioning', enabled);
  if (enabled) feedback('Tryk på pladen, hvor teksten skal stå.');
}
function openInline(target, sx, sy) {
  editTextTarget = target;
  const item = elements.find(model => model.id === target.id);
  $('inline-value').value = item?.text?.text || '';
  $('inline-font').value = item?.text?.family || $('font').value;
  $('inline-bold').checked = item?.text?.bold || false;
  $('inline-italic').checked = item?.text?.italic || false;
  const form = $('inline-text');
  form.hidden = false;
  form.style.left = Math.max(8, Math.min(sx, $('drawing').clientWidth - form.offsetWidth - 8)) + 'px';
  form.style.top = Math.max(8, Math.min(sy, $('drawing').clientHeight - form.offsetHeight - 8)) + 'px';
  textPlace(false);
  $('inline-value').focus();
}
function openSelectedText() {
  const item = activeElement();
  if (!item?.text || !view) return;
  const [sx, sy] = view.point(item.x + view.shift, item.y + view.shift);
  openInline({ id: item.id }, sx + 8, sy - 20);
}
function deleteSelected() {
  if (!activeElement()) return;
  remember();
  elements.splice(elements.findIndex(item => item.id === selected), 1);
  selected = elements.at(-1)?.id ?? null;
  inspector();
  rebuild();
}

function addFoilOption(width, length) {
  const value = width + '/' + length;
  if (!Array.from($('foil').options).some(option => option.value === value)) {
    $('foil').add(new Option(width + ' × ' + length + ' mm', value));
  }
}
function matchFoil() {
  const width = $('area_x').value, length = $('area_y').value;
  const custom = width + '/' + length;
  $('foil').value = Array.from($('foil').options).some(option => option.value === custom) ? custom : width;
  if (!$('foil').value) $('foil').value = '';
}
function storeMaterial() {
  try {
    localStorage.setItem('kerfbound-material', JSON.stringify({
      machine: $('machine_width').valueAsNumber, width: $('area_x').valueAsNumber, length: $('area_y').valueAsNumber,
    }));
  } catch {}
}


try {
  displayTheme = localStorage.getItem('kerfbound-theme') || 'auto';
  palette = localStorage.getItem('kerfbound-palette') || 'forest';
} catch {}
if (!['auto', 'light', 'dark'].includes(displayTheme)) displayTheme = 'auto';
$('theme').value = displayTheme;
if (!Array.from($('palette').options).some(option => option.value === palette)) palette = 'forest';
$('palette').value = palette;

function theme() {
  const resolved = displayTheme === 'auto' ? (themeMedia.matches ? 'dark' : 'light') : displayTheme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.palette = palette;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--deep').trim();
  draw();
}
$('theme').addEventListener('change', () => {
  displayTheme = $('theme').value;
  try { localStorage.setItem('kerfbound-theme', displayTheme); } catch {}
  theme();
});
$('palette').addEventListener('change', () => {
  palette = $('palette').value;
  try { localStorage.setItem('kerfbound-palette', palette); } catch {}
  theme();
});
themeMedia.addEventListener('change', theme);

async function api(url, data, binary = false) {
  const init = data === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: {
      'X-Megacut': '1',
      'Content-Type': binary ? 'application/octet-stream' : 'application/json',
    },
    body: binary ? data : JSON.stringify(data),
  };
  const response = await fetch(url, init);
  const json = response.headers.get('content-type')?.includes('application/json');
  if (!response.ok) {
    const message = json ? (await response.json()).error : '';
    throw new Error(message || 'Kerfbounds styring svarer ikke på denne handling.');
  }
  return json ? response.json() : null;
}

function feedback(message, error = false) {
  $('feedback').textContent = message;
  $('feedback').classList.toggle('error', error);
  $('feedback').hidden = !message;
}

function setActions() {
  const disabled = !plan || !statusReady || loading || document.documentElement.dataset.machine === 'laser';
  $('add-frame').disabled = disabled;
  $('add-dry').disabled = disabled;
  $('add-cut').disabled = disabled;
  $('simulate-job').disabled = !plan;
  if (typeof updateLaserExport === 'function') updateLaserExport();
  if (typeof updateFrame === 'function') updateFrame();
}

function settings() {
  const number = id => $(id).valueAsNumber;
  if (document.documentElement.dataset.machine === 'laser') {
    const dims = typeof laserView === 'object' && laserView?.profile?.settings;
    const width = dims?.[130] || 810;
    const height = dims?.[131] || 460;
    return { scale: 1, x: 0, y: 0, rotation: 0, mirror: false, copies: 1, columns: 1, spacing: 0,
      machine_width: width, area_x: width, area_y: height, weed: 0, overcut: 0,
      inside_first: true, return_to_origin: false };
  }
  return {
    scale: 1, x: 0, y: 0, rotation: 0, mirror: false,
    copies: number('copies'), columns: number('columns'), spacing: number('spacing'),
    machine_width: number('machine_width'), area_x: number('area_x'), area_y: number('area_y'),
    weed: number('weed'), overcut: number('overcut'),
    inside_first: $('inside_first').checked, return_to_origin: $('return_to_origin').checked,
  };
}

function preview(delay = 120) {
  if (!design) return;
  clearTimeout(previewTimer);
  const request = ++previewVersion;
  plan = null;
  setActions();
  const validLayout = $('settings').checkValidity();
  const validMaterial = document.documentElement.dataset.machine === 'laser' || $('vinyl-settings').checkValidity();
  if (!validLayout || !validMaterial) {
    feedback('Kontrollér tallene i jobindstillingerne.', true);
    draw();
    return;
  }
  previewTimer = setTimeout(async () => {
    try {
      const result = await api('/api/preview', { design, settings: settings() });
      if (request !== previewVersion) return;
      plan = result;
      feedback('');
    } catch (error) {
      if (request !== previewVersion) return;
      feedback(error.message, true);
    }
    setActions();
    draw();
  }, delay);
}

async function source(input, label, edit = null) {
  const request = ++sourceVersion;
  feedback('Behandler design…');
  try {
    const result = await api('/api/design', input);
    if (request !== sourceVersion) return;
    addElement(result, label, input, edit);
    return true;
  } catch (error) {
    if (request === sourceVersion) feedback(error.message, true);
    return false;
  }
}

async function importFile(file) {
  if (!file) return;
  if (file.size > 2_500_000) {
    feedback('Vælg en designfil på højst 2,5 MB.', true);
    return;
  }
  try {
    const suffix = file.name.toLowerCase().split('.').pop();
    if (!['svg', 'svgz', 'dxf', 'plt', 'hpgl', 'hpg'].includes(suffix)) {
      throw new Error('Vælg en SVG-, SVGZ-, DXF-, PLT- eller HPGL-fil.');
    }
    let content;
    if (suffix === 'svgz') {
      const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
      const decoder = new TextDecoder();
      let size = 0;
      content = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 2_500_000) {
          await reader.cancel();
          throw new Error('SVGZ fylder mere end 2,5 MB efter udpakning.');
        }
        content += decoder.decode(value, { stream: true });
      }
      content += decoder.decode();
    } else {
      content = await file.text();
    }
    const format = suffix === 'dxf' ? 'dxf' : ['svg', 'svgz'].includes(suffix) ? 'svg' : 'hpgl';
    await source({ format, source: content }, file.name);
  } catch (error) { feedback(error.message, true); }
}

async function readBitmap(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
  } finally { URL.revokeObjectURL(url); }
}

async function trace() {
  if (!bitmapFile) {
    feedback('Vælg et billede, der skal spores.', true);
    return;
  }
  try {
    const file = bitmapFile;
    const { width, height, rgba } = await readBitmap(file);
    const threshold = $('threshold').valueAsNumber;
    const inverse = $('invert').checked;
    let pixels = '';
    for (let i = 0; i < rgba.length; i += 4) {
      const brightness = rgba[i] * .2126 + rgba[i + 1] * .7152 + rgba[i + 2] * .0722;
      pixels += rgba[i + 3] >= 128 && (inverse ? brightness > threshold : brightness <= threshold) ? '1' : '0';
    }
    if (await source({ format: 'bitmap', width, height, pixels }, file.name, tracedElement ? { id: tracedElement } : null)) {
      tracedElement = selected;
    }
  } catch (error) { feedback(error.message, true); }
}

function fontOptions(fonts) {
  const selected = $('font').value;
  const preferred = ['DejaVu Sans', 'Liberation Sans', 'Noto Sans', fonts[0]];
  $('font').replaceChildren(...fonts.map(font => new Option(font, font)));
  $('font').value = fonts.includes(selected) ? selected : (preferred.find(font => fonts.includes(font)) || '');
  $('inline-font').replaceChildren(...fonts.map(font => new Option(font, font)));
  $('inline-font').value = $('font').value;
}
async function fonts() {
  try { fontOptions(await api('/api/fonts')); } catch {}
}

async function addToQueue(dry, frame = false) {
  if (!plan || loading || document.documentElement.dataset.machine === 'laser') return;
  loading = true;
  setActions();
  try {
    await api('/api/jobs', { design, settings: settings(), dry, frame, name });
    feedback(frame ? 'Rammetesten er klar i jobkøen.' : dry ? 'Tørtesten er klar i jobkøen.' : 'Skærejobbet er klar i jobkøen.');
    await refreshStatus();
    $('jobs').scrollIntoView({ block: 'nearest' });
  } catch (error) {
    feedback(error.message, true);
  } finally {
    loading = false;
    setActions();
  }
}

function button(label, type, callback) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.className = type;
  node.addEventListener('click', callback);
  return node;
}
function jobAction(job, action) {
  api('/api/jobs/' + job.id + '/' + action, {}).then(refreshStatus).catch(error => feedback(error.message, true));
}
function confirmStart(job) {
  jobToStart = job;
  const dialog = $('start-dialog');
  $('start-title').textContent = job.frame ? 'Start rammetest' : job.dry ? 'Start tørtest' : 'Start skærejob';
  $('frame-help').hidden = !job.frame;
  dialog.returnValue = 'cancel';
  dialog.showModal();
}
$('start-dialog').addEventListener('close', event => {
  if (event.currentTarget.returnValue === 'start' && jobToStart) jobAction(jobToStart, 'start');
  jobToStart = null;
});

function jobs(status) {
  const signature = JSON.stringify(status);
  if (jobsSignature === signature) return;
  jobsSignature = signature;
  const list = $('job-list');
  const ready = status.jobs.filter(job => job.stage === 'ready').length;
  const running = status.jobs.some(job => job.stage === 'sending');
  $('job-count').textContent = ready + ' klar';
  const labels = { ready: 'Klar', sending: 'Sender', sent: 'Sendt til skæreren', stopped: 'Stoppet', failed: 'Fejl' };
  const rows = new Map(Array.from(list.querySelectorAll('.job'), row => [Number(row.dataset.id), row]));
  list.querySelector('.no-jobs')?.remove();
  for (const [id, row] of rows) {
    if (!status.jobs.some(job => job.id === id)) {
      row.remove();
      rows.delete(id);
    }
  }
  for (const job of [...status.jobs].reverse()) {
    let row = rows.get(job.id);
    if (!row) {
      row = document.createElement('article');
      row.className = 'job';
      row.dataset.id = job.id;
      const info = document.createElement('div');
      const actions = document.createElement('div');
      actions.className = 'job-actions';
      info.append(document.createElement('strong'), document.createElement('small'), document.createElement('progress'));
      row.append(info, actions);
      list.prepend(row);
    }
    row.querySelector('strong').textContent = job.name;
    const progress = row.querySelector('progress');
    progress.hidden = job.stage !== 'sending';
    progress.max = job.total || 1;
    progress.value = job.progress;
    progress.setAttribute('aria-label', 'Afsendt del af jobbet');
    row.querySelector('small').textContent = [
      job.frame ? 'Rammetest' : job.dry ? 'Tørtest' : 'Skærejob',
      status.stopping && job.stage === 'sending' ? 'Stopper afsendelse' : labels[job.stage],
      job.note,
    ].filter(Boolean).join(' · ');
    const actions = row.querySelector('.job-actions');
    const state = job.stage + '/' + running + '/' + status.stopping + '/' + status.connected;
    if (actions.dataset.state === state) continue;
    actions.dataset.state = state;
    actions.replaceChildren();
    if (job.stage === 'ready') {
      const start = button('Start', 'primary', () => confirmStart(job));
      start.disabled = running || !(status.connected || status.simulated);
      actions.append(start);
    }
    if (job.stage === 'sending') {
      const stop = button('Stop afsendelse', 'danger', () => jobAction(job, 'stop'));
      stop.disabled = status.stopping;
      actions.append(stop);
    } else {
      actions.append(button('Fjern', 'secondary', () => jobAction(job, 'remove')));
    }
  }
  if (!status.jobs.length) {
    const row = document.createElement('p');
    row.className = 'no-jobs';
    row.textContent = 'Ingen job i køen.';
    list.append(row);
  }
}

function setConnection(id, machine, state) {
  const labels = { online: 'USB tilsluttet', offline: 'Frakoblet', simulated: 'Simulation', unknown: 'Status ukendt' };
  const badge = $(id);
  badge.dataset.state = state;
  badge.lastElementChild.textContent = machine + ' · ' + labels[state];
}

async function refreshStatus() {
  const request = ++statusRequest;
  try {
    const status = await api('/api/status');
    if (request !== statusRequest) return;
    if (!status) throw new Error('API mangler');
    statusReady = true;
    setConnection('connection', 'Vinyl', status.simulated ? 'simulated' : status.connected ? 'online' : 'offline');
    setConnection('laser-connection', 'Laser', status.laser_connected ? 'online' : 'offline');
    $('vinyl-machine-summary').dataset.connection = status.simulated ? 'Simulation' : status.connected ? 'USB tilsluttet' : 'USB frakoblet';
    if (typeof renderVinylSettings === 'function') renderVinylSettings();
    jobs(status);
  } catch {
    if (request !== statusRequest) return;
    statusReady = false;
    setConnection('connection', 'Vinyl', 'unknown');
    setConnection('laser-connection', 'Laser', 'unknown');
    $('vinyl-machine-summary').dataset.connection = 'USB-status ukendt';
    if (typeof renderVinylSettings === 'function') renderVinylSettings();
  }
  setActions();
}

function draw() {
  const canvas = $('canvas');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const dpr = Math.min(devicePixelRatio || 1, 3);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const palette = getComputedStyle(document.documentElement);
  const color = key => palette.getPropertyValue(key).trim();
  const number = new Intl.NumberFormat('da', { maximumFractionDigits: 2 });
  $('empty').hidden = !!design;
  $('dimensions').textContent = plan ? number.format(plan.width) + ' × ' + number.format(plan.height) + ' mm' : '–';
  const currentSettings = settings();
  const areaX = Math.max(1, currentSettings.area_x || 100);
  const areaY = Math.max(1, currentSettings.area_y || 100);
  const shift = Math.max(0, currentSettings.weed || 0);
  const fallback = design?.paths.map(line => line.map(([x, y]) => [x + shift, y + shift])) ?? [];
  const drawingPlan = plan || { paths: fallback, area_x: areaX, area_y: areaY };
  const maxes = drawingPlan.paths.reduce((max, line) => {
    for (const [x, y] of line) { max[0] = Math.max(max[0], x); max[1] = Math.max(max[1], y); }
    return max;
  }, [0, 0]);
  const zoom = $('zoom-job').checked;
  const margin = 31;
  const boardX = drag?.view.boardX ?? (zoom ? Math.min(drawingPlan.area_x, Math.max(design ? 10 : 80, maxes[0] * 1.2)) : drawingPlan.area_x);
  const boardY = drag?.view.boardY ?? (zoom ? Math.min(drawingPlan.area_y, Math.max(design ? 10 : 60, maxes[1] * 1.2)) : drawingPlan.area_y);
  const scale = Math.min((width - margin * 2) / boardX, (height - margin * 2) / boardY);
  if (!(scale > 0)) return;
  const left = (width - boardX * scale) / 2;
  const bottom = (height + boardY * scale) / 2;
  const point = (x, y) => [left + x * scale, bottom - y * scale];
  view = { left, bottom, scale, boardX, boardY, point, shift, handles: {} };
  const plotLine = (a, b) => { ctx.moveTo(...a); ctx.lineTo(...b); };
  ctx.fillStyle = color('--board');
  ctx.fillRect(left, bottom - boardY * scale, boardX * scale, boardY * scale);
  ctx.strokeStyle = color('--grid');
  ctx.lineWidth = 1;
  ctx.strokeRect(left, bottom - boardY * scale, boardX * scale, boardY * scale);
  const tick = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(value => value * scale >= 27) || 2000;
  ctx.beginPath();
  for (let x = tick; x < boardX; x += tick) plotLine(point(x, 0), point(x, boardY));
  for (let y = tick; y < boardY; y += tick) plotLine(point(0, y), point(boardX, y));
  ctx.stroke();
  ctx.fillStyle = color('--ruler');
  ctx.font = '10px system-ui';
  ctx.textAlign = 'center';
  for (let x = tick; x < boardX; x += tick) ctx.fillText(number.format(x), point(x, 0)[0], bottom + 12);
  ctx.textAlign = 'end';
  if (left > 21) {
    for (let y = tick; y < boardY; y += tick) ctx.fillText(number.format(y), left - 5, point(0, y)[1] + 3);
  }
  ctx.textAlign = 'start';
  ctx.fillText('0', left + 6, bottom + 12);
  ctx.fillText('X', left + boardX * scale + 7, bottom + 4);
  ctx.fillText('Y', left - 3, bottom - boardY * scale - 7);
  ctx.strokeStyle = color('--cut');
  ctx.lineWidth = 1.65;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const line of drawingPlan.paths) {
    ctx.moveTo(...point(...line[0]));
    for (let i = 1; i < line.length; i++) ctx.lineTo(...point(...line[i]));
  }
  ctx.stroke();
  ctx.fillStyle = color('--cut');
  ctx.beginPath();
  ctx.arc(left, bottom, 3.6, 0, Math.PI * 2);
  ctx.fill();
  const item = activeElement();
  if (!item) return;
  const outline = geometry(item);
  const [x0, y0] = point(item.x + shift, item.y + shift);
  const [x1, y1] = point(item.x + outline.width + shift, item.y + outline.height + shift);
  ctx.strokeStyle = color('--cut');
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.strokeRect(x0 - 4, y1 - 4, x1 - x0 + 8, y0 - y1 + 8);
  ctx.setLineDash([]);
  const centerX = (x0 + x1) / 2;
  const rotate = [centerX, Math.max(11, y1 - 21)];
  const resize = [x1 + 4, y1 - 4];
  ctx.beginPath();
  plotLine([centerX, y1 - 4], rotate);
  ctx.stroke();
  for (const [mode, handle] of Object.entries({ rotate, resize })) {
    ctx.beginPath();
    ctx.fillStyle = color('--board');
    ctx.arc(...handle, 4.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    view.handles[mode] = handle;
  }
}

for (const tab of document.querySelectorAll('[data-tab]')) {
  tab.addEventListener('click', () => {
    for (const candidate of document.querySelectorAll('[data-tab]')) {
      const active = candidate === tab;
      candidate.classList.toggle('active', active);
      candidate.setAttribute('aria-expanded', String(active));
      $('tab-' + candidate.dataset.tab).hidden = !active;
    }
  });
}
$('square').addEventListener('click', () => source({ format: 'square' }, 'Testfirkant · 20 mm'));
$('make-text').addEventListener('click', () => {
  const text = $('text').value;
  if (!text.trim()) { feedback('Skriv en tekst først.', true); return; }
  source({ format: 'text', text, family: $('font').value, bold: $('bold').checked, italic: $('italic').checked }, text.split('\n')[0].slice(0, 70));
});
$('font-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('Vælg en skrifttypefil på højst 5 MB.');
    fontOptions(await api('/api/fonts', file, true));
    feedback('Skrifttypen kan nu vælges på listen.');
  } catch (error) { feedback(error.message, true); }
  event.target.value = '';
});
$('file').addEventListener('change', event => { importFile(event.target.files[0]); event.target.value = ''; });
$('bitmap').addEventListener('change', event => {
  if (event.target.files[0]) {
    bitmapFile = event.target.files[0];
    tracedElement = null;
  }
  event.target.value = '';
  if (bitmapFile) trace();
});
$('trace').addEventListener('click', trace);
$('threshold').addEventListener('input', () => { $('threshold-value').textContent = $('threshold').value; });
$('threshold').addEventListener('change', () => { if (bitmapFile) trace(); });
$('invert').addEventListener('change', () => { if (bitmapFile) trace(); });
$('drop').addEventListener('dragover', event => {
  event.preventDefault();
  $('drop').classList.add('drag');
});
$('drop').addEventListener('dragleave', () => $('drop').classList.remove('drag'));
$('drop').addEventListener('drop', event => {
  event.preventDefault();
  $('drop').classList.remove('drag');
  importFile(event.dataTransfer.files[0]);
});

$('settings').addEventListener('submit', event => event.preventDefault());
$('zoom-job').addEventListener('change', draw);
$('save-project').addEventListener('click', saveProject);
$('project-file').addEventListener('change', event => {
  openProject(event.target.files[0]);
  event.target.value = '';
});
$('add-frame').addEventListener('click', () => addToQueue(true, true));
$('add-dry').addEventListener('click', () => addToQueue(true));
$('add-cut').addEventListener('click', () => addToQueue(false));
$('elements').addEventListener('change', () => selectElement(elements.find(item => item.id === Number($('elements').value))));
$('place-text').addEventListener('click', () => textPlace(!placeText));
$('edit-text').addEventListener('click', openSelectedText);
$('inline-cancel').addEventListener('click', () => {
  $('inline-text').hidden = true;
  feedback('');
});
$('inline-text').addEventListener('submit', async event => {
  event.preventDefault();
  const input = {
    format: 'text', text: $('inline-value').value, family: $('inline-font').value,
    bold: $('inline-bold').checked, italic: $('inline-italic').checked,
  };
  if (!input.text.trim()) { feedback('Skriv en tekst først.', true); return; }
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    if (await source(input, input.text.split('\n')[0].slice(0, 70), editTextTarget)) {
      $('inline-text').hidden = true;
      $('canvas').focus();
    }
  } finally { if (submit) submit.disabled = false; }
});
$('duplicate').addEventListener('click', () => {
  const item = activeElement();
  if (!item) return;
  const sourceFormat = item.text || { format: 'copy' };
  try {
    const outline = geometry(item);
    const x = item.x + outline.width + 4;
    addElement(item.base, item.label, sourceFormat,
      x + outline.width <= $('area_x').valueAsNumber ? { x, y: item.y } : { x: item.x, y: item.y + outline.height + 4 });
    Object.assign(activeElement(), { size: item.size, angle: item.angle, mirror: item.mirror, laser: item.laser?.map(operation => ({ ...operation })) });
    inspector();
    rebuild();
  } catch (error) { feedback(error.message, true); }
});
$('remove-element').addEventListener('click', deleteSelected);
$('undo').addEventListener('click', () => restore(undoStack, redoStack));
$('redo').addEventListener('click', () => restore(redoStack, undoStack));
document.addEventListener('keydown', event => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.target.closest('input, textarea, select, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  const redo = key === 'y' || event.shiftKey;
  const from = redo ? redoStack : undoStack;
  if (!from.length) return;
  event.preventDefault();
  restore(from, redo ? undoStack : redoStack);
});
$('shape-type').addEventListener('change', () => {
  const rounded = $('shape-type').value === 'round';
  $('shape-corner').hidden = !rounded;
  $('shape-radius').disabled = !rounded;
});
$('tab-shape').addEventListener('submit', event => {
  event.preventDefault();
  const width = $('shape-width').valueAsNumber;
  const height = $('shape-height').valueAsNumber;
  const type = $('shape-type').value;
  const radius = type === 'round' ? Math.min($('shape-radius').valueAsNumber, width / 2, height / 2) : 0;
  const markup = type === 'ellipse'
    ? `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}"/>`
    : `<rect width="${width}" height="${height}" rx="${radius}"/>`;
  const label = $('shape-type').selectedOptions[0].textContent;
  source({
    format: 'svg',
    source: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">${markup}</svg>`,
  }, label);
});

const geometryInputs = new Set(['width', 'x', 'y', 'rotation', 'mirror']);
function updateDesignSettings(event) {
  const field = event.target;
  const item = activeElement();
  if (field.id === 'elements') return;
  if (field.id === 'foil') {
    const [width, length] = field.value.split('/');
    if (width) $('area_x').value = width;
    if (length) $('area_y').value = length;
  }
  if (['area_x', 'area_y', 'machine_width', 'foil'].includes(field.id)) {
    if (['area_x', 'area_y', 'machine_width'].every(id => $(id).validity.valid)) {
      matchFoil();
      storeMaterial();
    }
  }
  if (item && geometryInputs.has(field.id) && field.validity.valid) {
    const property = ({ width: 'size', rotation: 'angle' })[field.id] || field.id;
    remember();
    item[property] = field.id === 'mirror' ? field.checked : field.valueAsNumber;
  }
  rebuild();
  if (typeof renderVinylSettings === 'function') renderVinylSettings();
}
$('settings').addEventListener('change', updateDesignSettings);
$('vinyl-settings').addEventListener('change', updateDesignSettings);
$('vinyl-settings').addEventListener('submit', event => event.preventDefault());
$('save-foil').addEventListener('click', () => {
  const fields = ['area_x', 'area_y', 'machine_width'];
  if (!fields.every(id => $(id).reportValidity())) return;
  const width = $('area_x').valueAsNumber, length = $('area_y').valueAsNumber;
  if (width > $('machine_width').valueAsNumber) {
    $('vinyl-settings-message').hidden = false;
    $('vinyl-settings-message').textContent = 'Folien er bredere end maskinens angivne arbejdsbredde.';
    return;
  }
  addFoilOption(width, length);
  matchFoil();
  storeMaterial();
  try {
    const saved = Array.from($('foil').options).filter(option => option.value.includes('/'))
      .map(option => option.value.split('/').map(Number));
    localStorage.setItem('kerfbound-foils', JSON.stringify(saved));
  } catch {}
  $('vinyl-settings-message').hidden = false;
  $('vinyl-settings-message').textContent = 'Foliemålet er gemt i denne browser.';
});

const canvas = $('canvas');
canvas.addEventListener('pointerdown', event => {
  if (!view || event.button !== 0 || !event.isPrimary) return;
  const { x, y, sx, sy } = world(event);
  if (placeText) {
    openInline({ x: Math.max(0, x), y: Math.max(0, y) }, sx, sy);
    return;
  }
  let item = activeElement();
  const padding = event.pointerType === 'touch' ? 13 : 9;
  const handle = item && Object.entries(view.handles)
    .find(([, [hx, hy]]) => Math.hypot(sx - hx, sy - hy) < padding);
  if (!handle) item = elementAt(x, y, padding / view.scale);
  if (!item) { selectElement(null); return; }
  canvas.focus({ preventScroll: true });
  const drawing = view;
  selectElement(item);
  const outline = geometry(item);
  drag = {
    pointer: event.pointerId, mode: handle?.[0] || 'move', initial: { ...item },
    started: false, view: drawing, x, y, sx, sy,
    center: [item.x + outline.width / 2, item.y + outline.height / 2],
  };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (!drag || drag.pointer !== event.pointerId) return;
  const next = world(event, drag.view);
  if (!drag.started) {
    if (Math.hypot(next.sx - drag.sx, next.sy - drag.sy) < 3) return;
    remember();
    drag.started = true;
    clearTimeout(previewTimer);
    ++previewVersion;
    canvas.classList.add('dragging');
  }
  const item = activeElement();
  if (!item) return;
  if (drag.mode === 'rotate') {
    const [cx, cy] = drag.center;
    const degrees = (Math.atan2(next.y - cy, next.x - cx) - Math.atan2(drag.y - cy, drag.x - cx)) * 180 / Math.PI;
    item.angle = (drag.initial.angle + degrees) % 360;
    const outline = geometry(item);
    item.x = Math.max(0, cx - outline.width / 2);
    item.y = Math.max(0, cy - outline.height / 2);
  } else if (drag.mode === 'resize') {
    const before = Math.hypot(drag.x - item.x, drag.y - item.y);
    const after = Math.hypot(next.x - item.x, next.y - item.y);
    item.size = Math.max(.025, drag.initial.size * after / Math.max(before, .01));
  } else {
    item.x = Math.max(0, drag.initial.x + next.x - drag.x);
    item.y = Math.max(0, drag.initial.y + next.y - drag.y);
  }
  design = composition();
  plan = null;
  fillInspector(item);
  setActions();
  draw();
});
function endDrag(event) {
  if (drag?.pointer !== event.pointerId) return;
  const changed = drag.started;
  drag = null;
  canvas.classList.remove('dragging');
  if (changed) rebuild();
}
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('lostpointercapture', endDrag);
canvas.addEventListener('dblclick', openSelectedText);
canvas.addEventListener('keydown', event => {
  const item = activeElement();
  const delta = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] })[event.key];
  if (!item) return;
  if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    deleteSelected();
  } else if (delta) {
    event.preventDefault();
    if (!event.repeat) remember();
    const step = event.shiftKey ? 5 : 1;
    item.x = Math.max(0, item.x + delta[0] * step);
    item.y = Math.max(0, item.y + delta[1] * step);
    fillInspector(item);
    rebuild();
  }
});

new ResizeObserver(draw).observe($('drawing'));
loadPreferences();
inspector();
if (elements.length) rebuild(false);
theme();
fonts();
refreshStatus();
setInterval(refreshStatus, 1250);

let installedVersion;
let availableUpdate;
api('/api/version').then(({ version }) => {
  installedVersion = version;
  $('update-version').textContent = 'Version ' + version;
}).catch(() => {});
$('update-check').addEventListener('click', async () => {
  $('update-check').disabled = true;
  $('update-install').hidden = true;
  try {
    availableUpdate = (await api('/api/update')).available;
    $('update-message').textContent = availableUpdate ? 'Ny version ' + availableUpdate : 'Du har den seneste version.';
    $('update-install').hidden = !availableUpdate;
  } catch (failure) { $('update-message').textContent = failure.message; }
  finally { $('update-check').disabled = false; }
});
$('update-install').addEventListener('click', async () => {
  $('update-install').disabled = true;
  try {
    await api('/api/update', {});
    $('update-message').textContent = 'Opdaterer. Kerfbound genstarter om lidt.';
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      try {
        const { version } = await api('/api/version');
        if (version !== installedVersion) { location.reload(); return; }
      } catch {}
    }
    $('update-message').textContent = 'Ingen ny version blev bekræftet. Du kan tjekke igen.';
  } catch (failure) { $('update-message').textContent = failure.message; }
  finally { $('update-install').disabled = false; }
});
