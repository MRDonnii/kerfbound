# Kerfbound v2 — Udviklingsplan

Kerfbound v2 er en komplet genopbygning med moderne, intuitiv værksteds-UI til både **GRBL Laser (`810 × 460 mm`)** og **Megacut Vinylplotter (`1350 mm`)**, pakket som én slank Rust-binær med embedded React/TypeScript-frontend til Raspberry Pi 2 (`armv7l`).

## Fase 1 — Studio-skal, CAD-canvas, lag-palet & live maskinstyring (AKTIV)
- **Ny arkitektur:** Rust/Axum-backend med live WebSocket (`/ws/state`), embedded React + TypeScript + Vite-frontend (`frontend/`), 100 % kompatibel med eksisterende `MEGACUT_*`-miljøvariabler, USB-drivere, RTSP-kamera og Shelly/HA-styring.
- **LightBurn-inspireret Studio UI:** Mørkt pro-værkstedstema, topbar med 1-klik skift mellem **Laser** og **Vinyl**, live USB-forbindelsesindikatorer og projektstyring (gem/åbn `.kerfbound`, importér SVG/DXF).
- **Interaktiv 2D CAD-canvas:** Glidende zoom/pan, mm-linealer, adaptivt gitter, snap, selektions- og transform-håndtag, multi-select, tegneværktøjer (Rektangel, Ellipse, Polygon, Linje, Tekst), Node-redigering, Offset, Boolean/Weld, Align & Distribute, Spejl, Gruppér/Opløs, Undo/Redo, tastaturgenveje.
- **Farvelag-palet (`C00–C29`):** Klik for at tildele lag til valgte objekter + **Cuts / Layers**-panel (Line / Fill / Offset Fill / Image, hastighed, effekt, passes, air assist, kerf, overscan, tabs, output/show).
- **Live maskinstyring:**
  - **Laser:** Start From (Absolute Coords / User Origin / Current Position), 9-punkts Job Origin, Jog-pad, Home (`$H`), Frame, Fire (fokus-prik), Exhaust & Air Assist-styring, Start/Pause/Stop job, live GRBL-konsol og kamera-visning.
  - **Vinyl:** Foliebredde-forvalg, tilgængeligt medieareal, spejlvending (HTV), kopier/kolonner, afpilningsramme (weeding box), overskæring (overcut), små konturer først, kniv-test og jobkø.

## Fase 2 — Avanceret Laser-CAM motor (Backend + Frontend)
- Ægte **Fill** (bi-direktional scanline-hatch med vinkel, linjeafstand og overscanning) og **Offset Fill**.
- **Kerf offset** (indvendig/udvendig kompensering), **Tabs / Bridges** (manuelle og automatiske), **Lead-in / Lead-out** og **Ramp mode**.
- **Path-optimering (TSP / Inside-first / Layer-order)** for minimal tomgangskørsel.
- **Live Preview-simulator:** Interaktiv 2D-afspilning med tidsestimat, travers-linjer og scrubber-slider.

## Fase 3 — Billeder, Dithering & Image Trace
- Import af PNG/JPG/BMP/WebP med **Image**-lag-tilstand: Jarvis, Stucki, Atkinson, Floyd-Steinberg, Ordered/Halftone, Threshold og ægte Grayscale (M4 variabel S-effekt).
- **Image Trace:** Interaktiv bitmap-til-vektor sporing direkte i appen med tærskel, udglatning og forhåndsvisning.

## Fase 4 — Materialebibliotek, Material Test & Kamera-overlay
- **Materialebibliotek:** Gem, søg og anvend egne skære-/graveringsprofiler pr. materiale og tykkelse (krydsfiner, akryl, læder, skifer, m.m.).
- **Material Test Generator:** Automatisk hastighed × effekt-gitter (med aksetekster og forhåndsvisning) genereret på 1 klik.
- **Kamera-kalibrering & Overlay:** 4-punkts perspektivkalibrering så live kamera-billede lægges direkte under 2D-canvas for præcis placering på emnet.

## Fase 5 — Moderne Vinyl-studio & Avanceret CAD
- Interaktiv **Vinyl Nesting / Auto-layout**, flere farver pr. projekt (skær én foliefarve ad gangen), weeding-linjer (vandrette/lodrette hjælpesnit).
- **Array / Grid-værktøj**, **Tekst langs kurve**, **QR-kode / Stregkode-generator**, **Form-bibliotek** og **Multi-maskine-profiler**.
