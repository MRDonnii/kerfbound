import React, { useEffect, useRef, useState } from 'react';
import {
  Calculator,
  Camera,
  ChevronDown,
  Download,
  FilePlus,
  Flame,
  FolderOpen,
  HelpCircle,
  ImagePlus,
  Keyboard,
  Moon,
  MoreHorizontal,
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
  const menuHostRef = useRef<HTMLElement>(null);
  const [openMenu, setOpenMenu] = useState<'file' | 'more' | null>(null);

  const laserConnected = Boolean(laser?.connected || vinyl?.laser_connected);
  const vinylConnected = Boolean(vinyl?.connected);

  useEffect(() => {
    if (!openMenu) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuHostRef.current && !menuHostRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const runMenuAction = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  return (
    <header className="topbar" ref={menuHostRef}>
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
          title="Skift mellem dine gemte maskinprofiler"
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
            maxWidth: 165,
            minWidth: 100,
          }}
        >
          {machines.map((m) => (
            <option key={m.id} value={m.id}>
              {m.kind === 'laser' ? '⚡ ' : '✂ '}{m.name}
            </option>
          ))}
        </select>

        <div className="tb-sep" />

        <div className="tb-menu">
          <button
            type="button"
            className={`btn ${openMenu === 'file' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setOpenMenu((m) => (m === 'file' ? null : 'file'))}
            aria-expanded={openMenu === 'file'}
          >
            Fil <ChevronDown size={13} />
          </button>
          {openMenu === 'file' && (
            <div className="tb-menu-pop" role="menu">
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onNewProject)}>
                <FilePlus size={14} /> Ny / Skabeloner
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(() => projectInputRef.current?.click())}>
                <FolderOpen size={14} /> Åbn projekt (.kerfbound)
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onSaveProject)}>
                <Save size={14} /> Gem projekt (.kerfbound)
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onOpenPiProjects)}>
                <FolderOpen size={14} /> Pi-bibliotek (PC &amp; iPad)
              </button>
              <div className="tb-menu-sep" />
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(() => svgInputRef.current?.click())}>
                <Upload size={14} /> Importér SVG / DXF / LightBurn / PLT
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(() => imgInputRef.current?.click())}>
                <ImagePlus size={14} /> Importér billede (PNG/JPG/WebP)
              </button>
              <div className="tb-menu-sep" />
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onExportSvg)}>
                <Download size={14} /> Eksportér SVG
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onExportDxf)}>
                <Download size={14} /> Eksportér DXF
              </button>
              {mode === 'laser' && (
                <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onExportGcode)}>
                  <Download size={14} /> Eksportér G-code
                </button>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn-ghost"
          onClick={onOpenGenerators}
          title="Materialetest, Box Maker, Array-kopiering & Hurtigformer"
        >
          <Sparkles size={14} color="var(--accent)" /> Værktøjer
        </button>

        <button
          type="button"
          className="btn btn-ghost"
          onClick={onOpenPreflight}
          title="Kør Pre-flight kvalitetstjek før start"
        >
          <ShieldCheck size={14} /> Tjek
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
        <span
          style={{
            color: 'var(--text-muted)',
            fontSize: 12,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            maxWidth: 200,
          }}
        >
          {projectName}
        </span>
      </div>

      <div className="topbar-right">
        <button
          type="button"
          className="btn btn-primary"
          onClick={onOpenPreview}
          title={mode === 'laser' ? 'Forhåndsvisning & laser-simulering' : 'Forhåndsvisning & vinyl-skæresimulering'}
        >
          <Play size={14} /> Forhåndsvis
        </button>

        <div className="tb-menu">
          <button
            type="button"
            className={`btn ${openMenu === 'more' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => setOpenMenu((m) => (m === 'more' ? null : 'more'))}
            aria-expanded={openMenu === 'more'}
            title="Kamera, prisberegner, mobil, netværk & hjælp"
          >
            <MoreHorizontal size={15} /> Mere <ChevronDown size={13} />
          </button>
          {openMenu === 'more' && (
            <div className="tb-menu-pop tb-menu-pop-right" role="menu">
              {mode === 'laser' && (
                <>
                  <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onToggleCameraOverlay)}>
                    <Camera size={14} /> {cameraOverlay ? 'Skjul kamera-baggrund' : 'Vis kamera-baggrund'}
                  </button>
                  {cameraOverlay && (
                    <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onRefreshCameraSnapshot)}>
                      <RefreshCw size={14} /> Opdatér kamera-snapshot
                    </button>
                  )}
                  <div className="tb-menu-sep" />
                </>
              )}
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onOpenPricing)}>
                <Calculator size={14} /> Pris- &amp; Tilbudsberegner
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onOpenRemote)}>
                <Smartphone size={14} /> Mobil- / iPad-fjernbetjening
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onOpenNetwork)}>
                <Network size={14} />
                Netværk {network?.ip ? `(${network.method === 'manual' ? 'Fast' : 'DHCP'} · ${network.ip})` : '(Fast IP / DHCP)'}
              </button>
              <div className="tb-menu-sep" />
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(onOpenShortcuts)}>
                <Keyboard size={14} /> Tastaturgenveje (?)
              </button>
              <button type="button" className="tb-menu-item" onClick={() => runMenuAction(() => onOpenHelp())}>
                <HelpCircle size={14} /> Hjælp &amp; guide (F1)
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Skift til lyst høj-kontrast værkstedstema' : 'Skift til mørkt tema'}
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          onClick={onOpenSettings}
          title="Maskin-, AI- & GRBL-indstillinger"
        >
          <Settings size={15} />
        </button>
      </div>
    </header>
  );
};
