export type HelpCategory =
  | 'start'
  | 'laser'
  | 'image'
  | 'cad'
  | 'vinyl'
  | 'system'
  | 'shortcuts';

export interface HelpTopic {
  id: string;
  title: string;
  category: HelpCategory;
  summary: string;
  keywords: string[];
  whatItDoes: string;
  steps: string[];
  tips?: string[];
}

export const HELP_CATEGORIES: { id: HelpCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'Alle emner' },
  { id: 'start', label: 'Kom godt i gang' },
  { id: 'laser', label: 'Laser & CAM' },
  { id: 'image', label: 'Billeder & Sporing' },
  { id: 'cad', label: 'CAD & Generatorer' },
  { id: 'vinyl', label: 'Vinyl (Megacut)' },
  { id: 'system', label: 'Maskine, Kamera & Netværk' },
  { id: 'shortcuts', label: 'Genveje & Fejlfinding' },
];

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: 'getting-started',
    title: 'Kom godt i gang med Kerfbound Studio',
    category: 'start',
    summary: 'Hurtigt overblik over arbejdsfladen, de to maskiner og arbejdsgangen fra design til færdigt emne.',
    keywords: ['start', 'intro', 'overblik', 'arbejdsflade', 'maskine', 'laser', 'vinyl'],
    whatItDoes:
      'Kerfbound styrer både din GRBL-laser (810 × 460 mm) og din Megacut vinylplotter (1350 mm) fra samme værkstedsflade.',
    steps: [
      'Vælg maskine øverst i topbaren: Laser eller Vinyl. Arbejdsfladen og panelerne til højre skifter automatisk.',
      'Tegn direkte med værktøjsbjælken til venstre, eller klik SVG / Billede / Værktøjer i topbaren.',
      'Tildel farvelag (C00–C29) i bundpaletten for at styre skæring, gravering eller foliefarve.',
      'Forhåndsvis dit job (Forhåndsvis) for at tjekke køretid og skærestier, og start maskinen fra højre panel.',
    ],
    tips: [
      'Brug scrollhjulet til at zoome mod musemarkøren, og hold Space (eller mellemste museknap) nede for at flytte arbejdsfladen.',
      'Tryk på F1 når som helst for at åbne denne guide.',
    ],
  },
  {
    id: 'layers-cuts',
    title: 'Lag & Skæreindstillinger (C00–C29)',
    category: 'laser',
    summary: 'Sådan fungerer farvelagene i bunden, Line vs. Fill, hastighed, effekt og passes.',
    keywords: ['lag', 'layers', 'cuts', 'c00', 'line', 'fill', 'hastighed', 'speed', 'effekt', 'power', 'passes', 'air assist'],
    whatItDoes:
      'Hvert farvelag (C00–C29) har sine egne laserindstillinger, præcis som i LightBurn. Alle objekter i samme farve køres med samme hastighed, effekt og tilstand.',
    steps: [
      'Markér ét eller flere objekter på arbejdsfladen, og klik på en farve i bundpaletten (C00–C29) for at flytte dem til laget.',
      'Åbn fanen Lag til højre: klik på et lag for at ændre Tilstand (Line = skær/kontur, Fill = gravering, Image = foto).',
      'Indstil Hastighed (mm/min), Max effekt (%) og Gennemløb (Passes).',
      'Brug Power-ikonet til at slå et lag fra uden at slette det, og Øje-ikonet til at skjule laget visuelt.',
    ],
    tips: [
      'Brug fx C00 til gennemskæring (lav hastighed, høj effekt, Air Assist til) og C01 til gravering (høj hastighed, lavere effekt).',
      'Du kan vælge et færdigt materiale direkte i dropdown-menuen "Anvend materiale…".',
    ],
  },
  {
    id: 'kerf-overscan-tabs',
    title: 'Kerf, Overscanning & Tabs (Broer)',
    category: 'laser',
    summary: 'Præcisionsindstillinger til tætsiddende samlinger, skarpe graveringskanter og emner der bliver liggende.',
    keywords: ['kerf', 'overscan', 'overscanning', 'tabs', 'broer', 'bridges', 'samlinger', 'brændte kanter'],
    whatItDoes:
      'Kerf kompenserer for laserstrålens bredde; Overscanning fjerner mørke kanter ved gravering; Tabs efterlader små holdepunkter ved udskæring.',
    steps: [
      'Kerf (mm): Indtast typisk +0.07 til +0.15 mm når fingersamlinger eller tapper skal sidde stramt.',
      'Overscan (%): Sæt fx 3–5 % på Fill-lag. Laseren kører lidt forbi kanten med slukket stråle, så opbremsning sker uden for motivet.',
      'Tabs / Broer: Slå til på udskæringslag, så laseren slukker kortvarigt langs konturen og holder emnet fast i pladen.',
    ],
    tips: [
      'Overscanning er ekstra vigtigt ved høj graveringshastighed (> 2500 mm/min) i træ og akryl.',
    ],
  },
  {
    id: 'laser-control-origin',
    title: 'Laserstyring, Start From & 9-punkts Origin',
    category: 'laser',
    summary: 'Homing, jog, fokus-prik, rammetest (Frame) samt forskellen på Absolute Coords, User Origin og Current Position.',
    keywords: ['laser', 'home', 'homing', 'jog', 'frame', 'ramme', 'fire', 'fokus', 'start from', 'origin', 'absolute', 'current'],
    whatItDoes:
      'Styrer laserhovedet direkte over USB (GRBL) og bestemmer hvor på bordet dit design skæres.',
    steps: [
      'Start altid med at trykke på Hus-ikonet (Home / $H), så maskinen kender sit nulpunkt (0,0).',
      'Vælg Start From: "Absolute Coords" skærer præcis hvor designet ligger på 810×460 mm bordet. "Current Position" skærer ud fra hvor hovedet står lige nu.',
      'Brug 9-punkts gitteret (Job Origin) til at vælge hvilket hjørne eller midtpunkt på designet der skal flugte med nulpunktet.',
      'Brug "Ramme (tør)" eller "Ramme (1%)" for at se præcis hvor jobbet rammer dit emne, før du trykker Start job.',
    ],
    tips: [
      'Fokus-prik (Fire) er sikkerhedsbegrænset til maks. 10 % effekt — 1–2 % er rigeligt til at se strålen med beskyttelsesbriller.',
      'Ved nødsituation: klik Stop (rød) eller Nulstil GRBL for øjeblikkelig afbrydelse.',
    ],
  },
  {
    id: 'material-test',
    title: 'Materialetest-generator (Hastighed × Effekt)',
    category: 'laser',
    summary: 'Find de perfekte laserindstillinger til et nyt materiale på 2 minutter.',
    keywords: ['materialetest', 'effekttest', 'testkort', 'hastighed', 'effekt', 'gitter', 'nyt materiale'],
    whatItDoes:
      'Genererer automatisk et gitter af felter med stigende effekt hen over kolonnerne og stigende hastighed ned over rækkerne.',
    steps: [
      'Klik på Værktøjer i topbaren (eller Materialetest i Laser-fanen).',
      'Indstil antal rækker (hastighedstrin) og kolonner (effekttrin), fx 5 × 5.',
      'Vælg min/max hastighed (fx 500–4000 mm/min) og min/max effekt (fx 15–95 %), samt Line eller Fill.',
      'Klik "Kør testkort på laser" for at køre direkte, eller "Indsæt på arbejdsflade" hvis du vil placere det et bestemt sted først.',
    ],
    tips: [
      'Gem bagefter den bedste kombination som en fast profil i Materialebiblioteket (Bib.-fanen).',
    ],
  },
  {
    id: 'material-library',
    title: 'Materialebibliotek & LightBurn .clb Import/Eksport',
    category: 'laser',
    summary: 'Gem dine egne profiler på Pi’en eller importér færdige LightBurn .clb-materialebiblioteker.',
    keywords: ['bibliotek', 'materialer', 'presets', 'profiler', 'clb', 'lightburn', 'krydsfiner', 'akryl', 'skifer', 'læder'],
    whatItDoes:
      'Opbevarer alle dine materialeprofiler i materials.json på Pi’en og understøtter både import og eksport af ægte LightBurn .clb-filer.',
    steps: [
      'Åbn fanen Bib. i højre panel.',
      'Klik på Upload-ikonet for at importere en LightBurn .clb-fil (hastigheder konverteres automatisk fra mm/s til mm/min).',
      'Klik på lag-knappen (fx C00) ved en profil for at overføre alle indstillinger til det aktive lag.',
      'Klik "+ Ny" for at oprette dine egne materialer, eller Download-ikonet for at eksportere som .clb.',
    ],
  },
  {
    id: 'image-dithering',
    title: 'Billeder & Raster-gravering (Dithering)',
    category: 'image',
    summary: 'Graver fotos og grafik i træ, skifer, læder og akryl med Jarvis, Stucki, Atkinson eller Grayscale.',
    keywords: ['billede', 'foto', 'raster', 'dither', 'jarvis', 'stucki', 'atkinson', 'floyd', 'grayscale', 'negativ', 'skifer', 'dpi'],
    whatItDoes:
      'Omsætter PNG/JPG/WebP-billeder til laser-punkter med live forhåndsvisning på arbejdsfladen og hurtig bi-direktional G-code.',
    steps: [
      'Klik på "Billede" i topbaren og vælg din billedfil.',
      'Markér billedet på arbejdsfladen — kortet "Billede · Raster & Dithering" vises automatisk i højre panel.',
      'Vælg Dither-tilstand: Jarvis eller Stucki til fotos, Atkinson til høj kontrast, Threshold til sort/hvid logoer, Grayscale til 3D/dybdegravering.',
      'Justér Kontrast, Lysstyrke, Gamma og DPI (typisk 180–254 DPI til træ). Slå "Negativ" til ved gravering i sort skifer eller glas.',
    ],
    tips: [
      'Hvide marginer springes automatisk over i G-code for op til 3× hurtigere gravering.',
    ],
  },
  {
    id: 'image-trace',
    title: 'Image Trace (Spor billede til vektor)',
    category: 'image',
    summary: 'Lav et almindeligt billede eller logo om til knivskarpe skærestier til både Laser og Vinyl.',
    keywords: ['trace', 'spor', 'vektor', 'bitmap', 'logo', 'kontur', 'png til svg'],
    whatItDoes:
      'Finder konturerne i et bitmap-billede og konverterer dem til redigerbare vektor-stier, som kan skæres ud på både laseren og Megacut vinylplotteren.',
    steps: [
      'Importér et billede (klik Billede i topbaren) og markér det.',
      'Klik på "Spor → Vektor" i højre panel.',
      'Justér Tærskel (Threshold) indtil de blå konturlinjer følger motivet skarpt, og brug Udglatning for at fjerne støj.',
      'Klik "Indsæt vektorer" — nu kan du redigere, skalere eller skære konturerne som almindelige vektorer.',
    ],
    tips: [
      'Sæt flueben i "Slet originalt billede bagefter" hvis du kun skal skære på vinylplotteren.',
    ],
  },
  {
    id: 'cad-tools',
    title: 'CAD-tegneværktøjer, Node-redigering, Offset & Svejs',
    category: 'cad',
    summary: 'Tegn former, redigér punkter, lav offset-konturer og kombinér objekter direkte på canvas.',
    keywords: ['cad', 'tegn', 'rektangel', 'ellipse', 'polygon', 'tekst', 'node', 'sti', 'offset', 'svejs', 'weld', 'align', 'spejl', 'mål'],
    whatItDoes:
      'Giver dig et hurtigt indbygget 2D-tegneprogram med mm-præcision uden at skulle skifte til ekstern software.',
    steps: [
      'Vælg værktøj i venstre bjælke (Rektangel R, Ellipse E, Polygon P, Linje L, Tekst T, Måleværktøj M). Hold Shift nede for perfekt kvadrat/cirkel.',
      'Brug øverste transform-bjælke til præcise mm-mål (X, Y, B, H), rotation, spejling og 6-vejs justering (Align).',
      'Offset: Markér en form og klik "Offset" i transform-bjælken for at lave en udvendig/indvendig kontur (fx nøglering-kant eller klistermærke-ramme).',
      'Node-redigering: Klik "Til sti" på en form og vælg Node-værktøjet (N) for at trække individuelle punkter.',
    ],
  },
  {
    id: 'box-maker-array',
    title: 'Box Maker, Array, Buetekst, Stregkode & DXF',
    category: 'cad',
    summary: 'Generér fingersamlede laserkasser, gitter-kopier, tekst langs bue, Code 39 stregkoder og importér DXF fra CAD.',
    keywords: ['box maker', 'kasse', 'fingersamling', 'array', 'gitter', 'kopier', 'hurtigformer', 'nøglering', 'stjerne', 'hjerte', 'buetekst', 'curved', 'stregkode', 'barcode', 'dxf', 'gruppér'],
    whatItDoes:
      'Indbyggede generatorer og CAD-import der sparer dig for manuel konstruktion af kasser, runde logoer, serie-oplæg og tekniske DXF-tegninger.',
    steps: [
      'Klik på "Værktøjer" i topbaren for Box Maker, Array, Buetekst (tekst langs cirkel), Code 39 Stregkode, QR-kode, Slids-justering, Navne-batch og Hurtigformer.',
      'Importér direkte fra andre programmer (klik Importér eller træk-og-slip): SVG, DXF (Fusion 360/FreeCAD/AutoCAD), LightBurn projekter (.lbrn2 / .lbrn inkl. lagindstillinger!), HPGL/PLT (SignMaster/VinylMaster/CorelDraw) samt G-code (.gcode/.nc/.gc fra LaserGRBL).',
      'Eksportér til SVG, DXF, G-code eller HPGL. I Materialebiblioteket (Bib.) kan du også importere/eksportere LightBurn .clb og tilføje den udvidede standardpakke (+Pakke).',
      'Markér flere objekter og tryk Ctrl+G for at gruppere dem (eller Ctrl+Shift+G for at opløse gruppen igen).',
    ],
  },
  {
    id: 'vinyl-studio',
    title: 'Megacut Vinyl Studio (Forhåndsvisning, Parkering, Auto-Nest & Test Cut)',
    category: 'vinyl',
    summary: 'SignMaster-inspireret vinylstyring med live skæresimulering, job-parkering på Pi’en, Auto-Nest, Test Cut, Power-Weeding, Reg. mærker og Bane-deling.',
    keywords: ['vinyl', 'megacut', 'signmaster', 'plotter', 'folie', 'htv', 'spejlvend', 'weeding', 'afpilning', 'overcut', 'blade offset', 'jobkø', 'parkering', 'arkiv', 'auto-nest', 'pak på rulle', 'test cut', 'forhåndsvisning', 'simulering', 'hastighed', 'reg mærker', 'bane-deling', 'tiling'],
    whatItDoes:
      'Konverterer dine vektorer på arbejdsfladen til HPGL-skæredata og lader dig simulere hele skæresekvensen med justerbar hastighed (0.5×–40×) før du skærer.',
    steps: [
      'Skift til "Vinyl · Megacut" i topbaren (alle laser-lag skjules automatisk så fladen er 100 % dedikeret til vinylskæring).',
      'Vælg foliebredde (305–1350 mm), slå "Spejlvend" til ved tekstilfolie (HTV), og brug "Pak på rulle" for automatisk Auto-Nesting med minimalt spild.',
      'Klik "Forhåndsvis skæring" (eller Forhåndsvis i topbaren) for at starte simuleringen: styr hastigheden (0.5× til 40×), pause/spol og tjek indvendige konturer, afpilningsramme, weeding-linjer og knivløft.',
      'Brug "Test Cut" (15×15 mm kvadrat + trekant) til hurtigt at tjekke knivdybde og Blade Offset.',
      'Brug "Parkér" og fanen "Parkering" til at gemme færdige opgaver på Raspberry Pi’en for 1-klik genkørsel senere.',
    ],
    tips: [
      'Brug "Konvertér til ægte vektor-bogstaver (.ttf)" på tekst, og "Spor → Vektor" på billeder før skæring.',
      'Brug "Reg. mærker" til Print & Cut og "Bane-deling" hvis et skilt er bredere end din folierulle.',
    ],
  },
  {
    id: 'camera-overlay',
    title: 'Kamera & Overlay-kalibrering',
    category: 'system',
    summary: 'Læg live kamera-billede direkte under arbejdsfladen så du kan placere designet præcis på emnet.',
    keywords: ['kamera', 'camera', 'overlay', 'kalibrering', 'rtsp', 'placering'],
    whatItDoes:
      'Henter live-billede fra laserens RTSP-kamera og viser det gennemsigtigt i 810 × 460 mm arbejdsområdet.',
    steps: [
      'Klik på "Kamera" i topbaren for at slå baggrunds-overlay til/fra — billedet fryses automatisk (som i LightBurn), så det står helt roligt mens du placerer dit design.',
      'Klik på opdatér-knappen ved siden af "Kamera" i topbaren (eller "Opdatér baggrund på canvas" i Kam-fanen) når du lægger et nyt emne på bordet.',
      'Åbn fanen "Kam" i højre panel for 4-punkts perspektiv-kalibrering, gennemsigtighed, X/Y-forskydning (mm), skala, spejling eller valgfri live auto-opdatering.',
    ],
    tips: [
      'Din kalibrering gemmes automatisk i browseren og følger med i "Download fuld backup" under Indstillinger.',
    ],
  },
  {
    id: 'fonts-focus-backup',
    title: 'Automatisk Vektor-tekst, Font-upload, Fokus-test & Backup',
    category: 'system',
    summary: 'Sådan skæres redigerbar tekst automatisk som ægte bogstaver, upload af egne skrifttyper, ramp-fokustest samt udstyrsopsætning og backup.',
    keywords: ['tekst', 'font', 'skrifttype', 'upload', 'ttf', 'otf', 'fokus', 'ramp', 'backup', 'gendan', 'opdatering', 'udsugning', 'air assist', 'shelly', 'home assistant', 'rtsp'],
    whatItDoes:
      'Kerfbound konverterer automatisk tekst-objekter til ægte TrueType vektor-stier ved Forhåndsvisning, Laser-job, G-code/SVG-eksport og Vinyl-skærekø — mens teksten forbliver redigerbar på arbejdsfladen.',
    steps: [
      'Font-upload: Markér et tekst-objekt og klik upload-ikonet ved siden af skrifttypen (eller i Indstillinger → Udstyr & Kamera) for at tilføje egne .ttf/.otf/.ttc filer på Pi’en.',
      'Fokus-test: Åbn Værktøjer → Fokus, læg et stykke træ skråt på bordet og kør testen. Den tyndeste linje viser laserens præcise fokushøjde (midterlinjen er 10 mm længere som reference).',
      'Udstyr & Kamera: Åbn Tandhjul → Udstyr & Kamera for at konfigurere RTSP-kamera, Udsugning og Air Assist (Shelly eller Home Assistant).',
      'Backup & Opdatering: Åbn Tandhjul → System & Backup for at søge efter opdateringer samt downloade/gendanne én samlet JSON-backup med alle materialer, parkerede vinyl-opgaver og kalibrering.',
    ],
  },
  {
    id: 'network-ip-dhcp',
    title: 'Netværk: Skift mellem Fast IP og DHCP',
    category: 'system',
    summary: 'Skift Raspberry Pi’ens IP-adresse direkte fra webappen uden SSH eller terminal.',
    keywords: ['netværk', 'ip', 'fast ip', 'statisk', 'dhcp', 'gateway', 'dns', 'megacut.local'],
    whatItDoes:
      'Styrer NetworkManager på Raspberry Pi’en direkte, så du sikkert kan skifte mellem automatisk DHCP og en fast statisk IPv4-adresse.',
    steps: [
      'Klik på Netværk-knappen i topbaren (viser fx "DHCP · 10.0.0.145").',
      'Vælg "DHCP (Automatisk)" eller "Fast IP (Statisk)".',
      'Ved Fast IP er nuværende IP, subnet (/24), gateway og DNS forudfyldt — ret kun det du ønsker.',
      'Klik "Gem og anvend netværk". Efter et par sekunder kan du klikke på linket til den nye IP eller bruge http://megacut.local:8080/.',
    ],
  },
  {
    id: 'grbl-console',
    title: 'GRBL Konsol & Diagnoser',
    category: 'system',
    summary: 'Send rå GRBL-kommandoer, aflæs indstillinger ($$) og ophæv alarmer ($X).',
    keywords: ['grbl', 'konsol', 'console', 'alarm', '$x', '$$', '$h', 'g92', 'fejl'],
    whatItDoes:
      'Giver direkte tovejs-kommunikation med laserens GRBL-controller til fejlfinding og finjustering.',
    steps: [
      'Åbn fanen "GRBL" i højre panel.',
      'Brug hurtigknapperne: "?" viser live status/position, "$$" viser alle firmware-parametre, "$X" låser op efter alarm, "$H" kører homing.',
      'Skriv "G92 X0 Y0" for at nulstille arbejdskoordinater på nuværende punkt.',
    ],
  },
  {
    id: 'shortcuts-troubleshooting',
    title: 'Tastaturgenveje & Hurtig fejlfinding',
    category: 'shortcuts',
    summary: 'Alle tastaturgenveje i Kerfbound Studio samt løsninger på de mest almindelige problemer.',
    keywords: ['genveje', 'shortcuts', 'tastatur', 'fejl', 'hjælp', 'usb', 'ikke tilsluttet', 'fortryd'],
    whatItDoes:
      'Gør arbejdet lynhurtigt med LightBurn-lignende genveje og hjælper ved typiske driftsproblemer.',
    steps: [
      'Værktøjer: V (Vælg), N (Noder), R (Rektangel), E (Ellipse), P (Polygon), L (Linje), T (Tekst), M (Mål), F1 (Hjælp).',
      'Redigering: Ctrl+Z (Fortryd), Ctrl+Y (Gentag), Ctrl+D (Duplikér), Del (Slet), Piletaster (Flyt 1 mm), Shift+Piletaster (Flyt 10 mm).',
      'Navigation: Scrollhjul (Zoom mod markør), Space+træk eller Mellemknap (Panorér).',
      'Hjælpelinjer (Guides): Klik på øverste eller venstre lineal (mm) for at placere en cyan hjælpelinje; dobbeltklik på linealen for at rydde dem.',
      'Eksport: Brug SVG / DXF / G-code i topbaren (eller Inspicér HPGL i Vinyl-forhåndsvisningen).',
      'Hvis Laser viser "Alarm": Åbn GRBL-fanen og tryk $X (lås op) eller kør Home ($H).',
      'Hvis en maskine står som "Ikke tilsluttet": Tjek at maskinen er tændt og USB-kablet sidder i Raspberry Pi’en.',
    ],
  },
];
