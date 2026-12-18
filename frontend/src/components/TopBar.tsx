import React, { useRef } from 'react';
import {
  Calculator,
  Camera,
  Download,
  FilePlus,
  Flame,
  FolderOpen,
  HelpCircle,
  ImagePlus,
  Keyboard,
  Network,
  Play,
  RefreshCw,
  Save,
  Scissors,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Moon,
  Upload,
} from 'lucide-react';
import { LaserView, MachineMode, MachineProfile, NetworkInfo, SystemStatus } from '../types';

interface Props {
  mode: MachineMode;
  machines: MachineProfile[];
  activeMachineId: string;
  onSelectMachine: (machine: MachineProfile) => void;
  onModeChange: (mode: MachineMode) => void;
  projectName: string;
  onNewProject: () => void;
  onOpenProject: (file: File) => void;
  onOpenPiProjects: () => void;
  onOpenPreflight: () => void;
  onSaveProject: () => void;
  onImportSvg: (file: File) => void;
  onImportImage: (file: File) => void;
  onOpenGenerators: () => void;
  onExportSvg: () => void;
  onExportDxf: () => void;
  onExportGcode: () => void;
  onOpenPreview: () => void;
  cameraOverlay: boolean;
  onToggleCameraOverlay: () => void;
  onRefreshCameraSnapshot: () => void;
  laser: LaserView | null;
  vinyl: SystemStatus | null;
  network: NetworkInfo | null;
  onOpenNetwork: () => void;
  onOpenSettings: () => void;
  onOpenPricing: () => void;
  onOpenRemote: () => void;
  onOpenShortcuts: () => void;
  onOpenHelp: (topicId?: string) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  version: string;
}

export const TopBar: React.FC<Props> = ({
  mode,
  machines,
  activeMachineId,
  onSelectMachine,
  onModeChange,
  projectName,
  onNewProject,
  onOpenProject,
  onOpenPiProjects,
  onOpenPreflight,
  onSaveProject,
  onImportSvg,
  onImportImage,
  onOpenGenerators,
  onExportSvg,
  onExportDxf,
  onExportGcode,
  onOpenPreview,
  cameraOverlay,
  onToggleCameraOverlay,
  onRefreshCameraSnapshot,
  laser,
  vinyl,
  network,
  onOpenNetwork,
  onOpenSettings,
  onOpenPricing,
  onOpenRemote,
  onOpenShortcuts,
  onOpenHelp,
  theme,
  onToggleTheme,
  version,
}) => {
  const projectInputRef = useRef<HTMLInputElement>(null);
  const svgInputRef = useRef<HTMLInputElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);

  const laserConnected = Boolean(laser?.connected || vinyl?.laser_connected);
  const vinylConnected = Boolean(vinyl?.connected);

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <img src="/logo.svg" alt="" width={22} height={22} />
          <span>Kerfbound</span>
          <span className="brand-badge">v{version}</span>
        </div>

        <div className="mode-switch" role="group" aria-label="Vælg maskine">
          <button
            type="button"
            className={`mode-btn ${mode === 'laser' ? 'active-laser' : ''}`}
            onClick={() => onModeChange('laser')}
            title={laserConnected ? 'Laser tilsluttet' : 'Laser offline (du kan stadig designe)'}
          >
            <Flame size={14} />
            Laser
          </button>
          <button
            type="button"
            className={`mode-btn ${mode === 'vinyl' ? 'active-vinyl' : ''}`}
            onClick={() => onModeChange('vinyl')}
            title={vinylConnected ? 'Vinylplotter tilsluttet' : 'Vinylplotter offline (du kan stadig designe)'}
          >
            <Scissors size={14} />
            Vinyl
          </button>
        </div>

        <select
          value={machines.some((x) => x.id === activeMachineId) ? activeMachineId : (machines[0]?.id ?? '')}
          aria-label="Vælg aktiv maskinprofil"
          title="Skift mellem dine gemte maskinprofiler (skifter automatisk ved ny genkendt laser)"
          onChange={(e) => {
            const m = machines.find((x) => x.id === e.target.value);
            if (m) onSelectMachine(m);
          }}
          style={{
            background: 'var(--bg-input)',
            border: '1px solid var(--border)',
            color: 'var(--text)',
            borderRadius: 6,
            padding: '5px 8px',
            fontSize: 12,
            maxWidth: 195,
          }}
        >
          {machines.map((m) => (
            <option key={m.id} value={m.id}>
              {m.kind === 'laser' ? '⚡ ' : '✂ '}{m.name}
            </option>
          ))}
        </select>

        <div className="tb-sep" />

        <button className="btn btn-ghost" onClick={onNewProject} title="Nyt projekt">
          <FilePlus size={14} /> Ny
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => projectInputRef.current?.click()}
          title="Åbn .kerfbound projekt"
        >
          <FolderOpen size={14} /> Åbn
        </button>
        <button className="btn btn-ghost" onClick={onSaveProject} title="Gem projekt">
          <Save size={14} /> Gem
        </button>
        <button className="btn btn-ghost" onClick={onOpenPiProjects} title="Åbn / Gem projekter centralt på Pi'en (PC & iPad)">
          <FolderOpen size={14} /> Pi-bib.
        </button>
        <button className="btn btn-ghost" onClick={onOpenPreflight} title="Kør Pre-flight kvalitetstjek før start">
          <ShieldCheck size={14} /> Tjek
        </button>
        <button
          className="btn"
          onClick={() => svgInputRef.current?.click()}
          title="Importér SVG, DXF, LightBurn (.lbrn2/.lbrn), HPGL/PLT (.plt/.hpgl) eller G-code (.gcode/.nc)"
        >
          <Upload size={14} /> Importér
        </button>
        <button
          className="btn"
          onClick={() => imgInputRef.current?.click()}
          title="Importér billede (PNG/JPG/WebP) til raster-gravering eller Image Trace"
        >
          <ImagePlus size={14} /> Billede
        </button>
        <button
          className="btn"
          onClick={onOpenGenerators}
          title="Materialetest, Box Maker, Array-kopiering & Hurtigformer"
        >
          <Sparkles size={14} color="var(--accent)" /> Værktøjer
        </button>

        <input
          ref={projectInputRef}
          type="file"
          accept=".kerfbound,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onOpenProject(f);
            e.target.value = '';
          }}
        />
        <input
          ref={svgInputRef}
          type="file"
          accept=".svg,.dxf,.lbrn2,.lbrn,.plt,.hpgl,.gcode,.nc,.gc,image/svg+xml"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportSvg(f);
            e.target.value = '';
          }}
        />
        <input
          ref={imgInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/bmp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportImage(f);
            e.target.value = '';
          }}
        />
      </div>

      <div className="topbar-center">
        <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>{projectName}</span>
      </div>

      <div className="topbar-right">
        <button className="btn btn-ghost" onClick={onExportSvg} title="Eksportér arbejdsflade som ren .svg">
          <Download size={13} /> SVG
        </button>
        <button className="btn btn-ghost" onClick={onExportDxf} title="Eksportér arbejdsflade som CAD .dxf">
          <Download size={13} /> DXF
        </button>
        {mode === 'laser' && (
          <>
            <button
              className={`btn ${cameraOverlay ? 'btn-active' : ''}`}
              onClick={onToggleCameraOverlay}
              title="Vis kamera-baggrund på arbejdsfladen"
            >
              <Camera size={14} /> Kamera
            </button>
            {cameraOverlay && (
              <button
                className="btn btn-icon"
                onClick={onRefreshCameraSnapshot}
                title="Opdatér baggrund (tag frisk frosset snapshot)"
              >
                <RefreshCw size={14} />
              </button>
            )}
            <button className="btn" onClick={onExportGcode} title="Download GRBL G-code">
              <Download size={14} /> G-code
            </button>
          </>
        )}

        <button
          className="btn btn-primary"
          onClick={onOpenPreview}
          title={mode === 'laser' ? 'Forhåndsvisning & laser-simulering' : 'Forhåndsvisning & vinyl-skæresimulering'}
        >
          <Play size={14} /> Forhåndsvis
        </button>

        <button
          className="btn"
          onClick={onOpenNetwork}
          title="Netværksindstillinger (Fast IP / DHCP)"
        >
          <Network size={14} />
          {network?.ip
            ? `${network.method === 'manual' ? 'Fast' : 'DHCP'} · ${network.ip}`
            : 'Netværk'}
        </button>

        <button
          className="btn btn-icon btn-ghost"
          onClick={onOpenPricing}
          title="Pris- & Tilbudsberegner"
        >
          <Calculator size={15} />
        </button>

        <button
          className="btn btn-icon btn-ghost"
          onClick={onOpenRemote}
          title="Skift til touch-optimeret Værksteds-fjernbetjening (mobil/tablet)"
        >
          <Smartphone size={15} />
        </button>

        <button
          className="btn btn-icon btn-ghost"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Skift til lyst høj-kontrast værkstedstema' : 'Skift til mørkt tema'}
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        <button
          className="btn btn-icon btn-ghost"
          onClick={onOpenSettings}
          title="Maskin- & GRBL-indstillinger"
        >
          <Settings size={15} />
        </button>

        <button
          className="btn btn-icon btn-ghost"
          onClick={onOpenShortcuts}
          title="Tastaturgenveje (?)"
        >
          <Keyboard size={15} />
        </button>

        <button
          className="btn btn-ghost"
          onClick={() => onOpenHelp()}
          title="Åbn søgbar guide & hjælp (F1)"
        >
          <HelpCircle size={15} /> Hjælp
        </button>

        <div className="status-pill" title={laser?.port || 'Laser USB'}>
          <span
            className={`status-dot ${
              laser?.connected ? (laser.homed ? 'ok' : 'warn') : 'err'
            }`}
          />
          <span>
            Laser: {laser?.connected ? laser.position?.state || 'Klar' : 'Ikke tilsluttet'}
          </span>
        </div>

        <div className="status-pill" title={vinyl?.port || 'Vinyl USB'}>
          <span className={`status-dot ${vinyl?.connected ? 'ok' : vinyl?.simulate ? 'warn' : 'err'}`} />
          <span>
            Vinyl: {vinyl?.connected ? 'Klar' : vinyl?.simulate ? 'Simulering' : 'Ikke tilsluttet'}
          </span>
        </div>
      </div>
    </header>
  );
};
