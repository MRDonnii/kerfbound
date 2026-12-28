use crate::design::{Design, MAX_POINTS};
use serde::{Deserialize, Serialize};

const UNITS_PER_MM: f64 = 40.0;
/// Så fint deles knivens sving i et hjørne op.
const SWIVEL_STEP: f64 = std::f64::consts::PI / 12.0;

#[derive(Clone, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub scale: f64,
    pub x: f64,
    pub y: f64,
    pub rotation: u16,
    pub mirror: bool,
    pub copies: u16,
    pub columns: u16,
    pub spacing: f64,
    pub area_x: f64,
    pub area_y: f64,
    pub machine_width: f64,
    pub weed: f64,
    pub overcut: f64,
    pub inside_first: bool,
    pub return_to_origin: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Plan {
    pub paths: Vec<Vec<[f64; 2]>>,
    pub width: f64,
    pub height: f64,
    pub area_x: f64,
    pub area_y: f64,
    pub return_to_origin: bool,
    /// Afstanden i mm fra knivholderens midte til spidsen.
    #[serde(default)]
    pub blade_offset: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            scale: 1.0,
            x: 0.0,
            y: 0.0,
            rotation: 0,
            mirror: false,
            copies: 1,
            columns: 1,
            spacing: 5.0,
            // 0 betyder hele maskinens bredde.
            area_x: 0.0,
            area_y: 10_000.0,
            machine_width: 1350.0,
            weed: 0.0,
            overcut: 0.0,
            inside_first: true,
            return_to_origin: true,
        }
    }
}

pub struct Command {
    pub bytes: String,
    pub distance: f64,
}

impl Command {
    /// Den tid, maskinen får til kommandoen (30 mm/s ved 9600 baud).
    pub fn seconds(&self) -> f64 {
        self.distance / 30.0 + self.bytes.len() as f64 / 960.0 + 0.015
    }
}

#[derive(Serialize)]
pub struct Summary {
    pub hpgl: String,
    pub seconds: f64,
    pub travel_mm: f64,
    pub cut_mm: f64,
}

impl Summary {
    pub fn of(commands: &[Command]) -> Self {
        let length = |motion: &str| {
            commands
                .iter()
                .filter(|command| command.bytes.starts_with(motion))
                .map(|command| command.distance)
                .sum::<f64>()
        };
        Self {
            hpgl: commands.iter().map(|c| c.bytes.as_str()).collect(),
            seconds: commands.iter().map(Command::seconds).sum(),
            travel_mm: length("PU"),
            cut_mm: length("PD"),
        }
    }
}

impl Plan {
    pub fn new(design: Design, settings: Settings) -> Result<Self, String> {
        design.validate()?;
        for (value, max, label) in [
            (settings.scale, 1000.0, "Skalering"),
            (settings.x, 2000.0, "X-start"),
            (settings.y, 10000.0, "Y-start"),
            (settings.spacing, 200.0, "Mellemrum"),
            (settings.machine_width, 2000.0, "Maskinens arbejdsbredde"),
            (settings.area_x, 2000.0, "Materialets X-mål"),
            (settings.area_y, 10000.0, "Materialets Y-mål"),
            (settings.weed, 25.0, "Afpilningsramme"),
            (settings.overcut, 2.0, "Overskæring"),
        ] {
            if !(0.0..=max).contains(&value) {
                return Err(format!("{label} skal være mellem 0 og {max}."));
            }
        }
        if settings.scale <= 0.0
            || settings.area_x <= 0.0
            || settings.area_y <= 0.0
            || !(1..=100).contains(&settings.copies)
            || !(1..=20).contains(&settings.columns)
            || !matches!(settings.rotation, 0 | 90 | 180 | 270)
        {
            return Err("Kontrollér skala, rotation, antal kopier og materialemål.".into());
        }
        if settings.area_x > settings.machine_width {
            return Err("Folien er bredere end maskinens angivne arbejdsbredde.".into());
        }
        let source_points: usize = design.paths.iter().map(Vec::len).sum();
        if (source_points + 5) * usize::from(settings.copies) > MAX_POINTS {
            return Err("Designet og kopierne indeholder tilsammen for mange punkter.".into());
        }

        let swapped = settings.rotation % 180 != 0;
        let (width, height) = if swapped {
            (design.height, design.width)
        } else {
            (design.width, design.height)
        };
        let (width, height) = (width * settings.scale, height * settings.scale);
        let cell = [width + settings.weed * 2.0, height + settings.weed * 2.0];
        let base: Vec<Vec<[f64; 2]>> = design
            .paths
            .into_iter()
            .map(|line| {
                line.into_iter()
                    .map(|[mut x, y]| {
                        if settings.mirror {
                            x = design.width - x;
                        }
                        let (x, y) = match settings.rotation {
                            90 => (design.height - y, x),
                            180 => (design.width - x, design.height - y),
                            270 => (y, design.width - x),
                            _ => (x, y),
                        };
                        [x * settings.scale, y * settings.scale]
                    })
                    .collect()
            })
            .collect();

        let mut paths = Vec::new();
        let mut job_max = [0.0_f64; 2];
        for index in 0..settings.copies {
            let origin = [
                settings.x + f64::from(index % settings.columns) * (cell[0] + settings.spacing),
                settings.y + f64::from(index / settings.columns) * (cell[1] + settings.spacing),
            ];
            let opposite = [origin[0] + cell[0], origin[1] + cell[1]];
            job_max = [job_max[0].max(opposite[0]), job_max[1].max(opposite[1])];
            if job_max[0] > settings.area_x + 0.00001 || job_max[1] > settings.area_y + 0.00001 {
                return Err(
                    "Jobbet går uden for det angivne materiale fra maskinens nulpunkt.".into(),
                );
            }
            let mut copy = base.clone();
            if settings.inside_first {
                copy.sort_by(|a, b| area(a).total_cmp(&area(b)));
            }
            for mut line in copy {
                if settings.overcut > 0.0 && line.first() == line.last() {
                    let mut remaining = settings.overcut;
                    let outline = line.len();
                    for i in 1..outline {
                        let (start, end) = (line[i - 1], line[i]);
                        let length = distance(start, end);
                        if length == 0.0 {
                            continue;
                        }
                        let part = (remaining / length).min(1.0);
                        line.push([
                            start[0] + (end[0] - start[0]) * part,
                            start[1] + (end[1] - start[1]) * part,
                        ]);
                        remaining -= length;
                        if remaining <= 0.0 {
                            break;
                        }
                    }
                }
                for point in &mut line {
                    point[0] += origin[0] + settings.weed;
                    point[1] += origin[1] + settings.weed;
                }
                paths.push(line);
            }
            if settings.weed > 0.0 {
                paths.push(vec![
                    origin,
                    [opposite[0], origin[1]],
                    opposite,
                    [origin[0], opposite[1]],
                    origin,
                ]);
            }
        }
        if paths.iter().map(Vec::len).sum::<usize>() > MAX_POINTS {
            return Err("Jobbet indeholder for mange punkter med de valgte indstillinger.".into());
        }
        Ok(Self {
            paths,
            width: job_max[0] - settings.x,
            height: job_max[1] - settings.y,
            area_x: settings.area_x,
            area_y: settings.area_y,
            return_to_origin: settings.return_to_origin,
            blade_offset: 0.0,
        })
    }

    pub fn into_frame(mut self) -> Self {
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for point in self.paths.iter().flatten() {
            for axis in 0..2 {
                min[axis] = min[axis].min(point[axis]);
                max[axis] = max[axis].max(point[axis]);
            }
        }
        self.paths = vec![vec![min, [max[0], min[1]], max, [min[0], max[1]], min]];
        self.width = max[0] - min[0];
        self.height = max[1] - min[1];
        self.return_to_origin = true;
        self
    }

    pub fn commands(&self, dry: bool) -> Vec<Command> {
        let mut commands = vec![Command {
            bytes: "PU;PA;".into(),
            distance: 0.0,
        }];
        let mut position = [0.0, 0.0];
        for path in &self.holder_paths(dry) {
            for (index, &point) in path.iter().enumerate() {
                let quantized = point.map(|axis| (axis * UNITS_PER_MM).round() as i32);
                let actual = quantized.map(|axis| f64::from(axis) / UNITS_PER_MM);
                if index > 0 && position == actual {
                    continue;
                }
                let motion = if dry || index == 0 { "PU" } else { "PD" };
                commands.push(Command {
                    bytes: format!("{motion}{},{};", quantized[0], quantized[1]),
                    distance: distance(position, actual),
                });
                position = actual;
            }
        }
        commands.push(if self.return_to_origin {
            Command {
                bytes: "PU0,0;".into(),
                distance: distance(position, [0.0, 0.0]),
            }
        } else {
            Command {
                bytes: "PU;".into(),
                distance: 0.0,
            }
        });
        commands
    }

    /// Knivholderens baner. Når der skæres, kompenseres for at kniven slæber.
    fn holder_paths(&self, dry: bool) -> Vec<Vec<[f64; 2]>> {
        if dry || self.blade_offset <= 0.0 {
            return self.paths.clone();
        }
        let mut heading = [1.0, 0.0];
        let mut paths: Vec<_> = self
            .paths
            .iter()
            .map(|path| trail(path, self.blade_offset, &mut heading))
            .collect();
        // Holderen må ikke køre bag nulpunktet; så flyttes hele jobbet de få tiendedele.
        for axis in 0..2 {
            let lowest = paths
                .iter()
                .flatten()
                .map(|point| point[axis])
                .fold(0.0, f64::min);
            if lowest < 0.0 {
                paths
                    .iter_mut()
                    .flatten()
                    .for_each(|point| point[axis] -= lowest);
            }
        }
        paths
    }
}

/// Kniven slæber efter holderen. Holderen køres derfor `offset` foran spidsen, og
/// i hjørner svinges den i en bue om hjørnet, så spidsen bliver stående, mens den
/// drejer. `heading` er den retning, kniven peger efter forrige snit.
fn trail(path: &[[f64; 2]], offset: f64, heading: &mut [f64; 2]) -> Vec<[f64; 2]> {
    let ahead = |point: [f64; 2], direction: [f64; 2]| {
        [
            point[0] + direction[0] * offset,
            point[1] + direction[1] * offset,
        ]
    };
    let mut holder = Vec::new();
    for pair in path.windows(2) {
        let length = distance(pair[0], pair[1]);
        if length == 0.0 {
            continue;
        }
        let direction = [
            (pair[1][0] - pair[0][0]) / length,
            (pair[1][1] - pair[0][1]) / length,
        ];
        if holder.is_empty() {
            holder.push(ahead(pair[0], *heading));
        }
        let turn = (heading[0] * direction[1] - heading[1] * direction[0])
            .atan2(heading[0] * direction[0] + heading[1] * direction[1]);
        if turn.abs() > 1e-6 {
            let steps = (turn.abs() / SWIVEL_STEP).ceil() as u32;
            for step in 1..=steps {
                let (sin, cos) = (turn * f64::from(step) / f64::from(steps)).sin_cos();
                let swivel = [
                    heading[0] * cos - heading[1] * sin,
                    heading[0] * sin + heading[1] * cos,
                ];
                holder.push(ahead(pair[0], swivel));
            }
        }
        holder.push(ahead(pair[1], direction));
        *heading = direction;
    }
    holder
}

fn area(path: &[[f64; 2]]) -> f64 {
    if path.first() != path.last() {
        return 0.0;
    }
    path.windows(2)
        .map(|p| p[0][0] * p[1][1] - p[0][1] * p[1][0])
        .sum::<f64>()
        .abs()
}

fn distance(first: [f64; 2], second: [f64; 2]) -> f64 {
    (first[0] - second[0]).hypot(first[1] - second[1])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_follows_outer_bounds_of_all_paths_and_returns_with_holder_raised() {
        let plan = Plan {
            paths: vec![
                vec![[5.0, 7.0], [15.0, 17.0]],
                vec![[25.0, 8.0], [35.0, 12.0]],
            ],
            width: 35.0,
            height: 17.0,
            area_x: 100.0,
            area_y: 100.0,
            return_to_origin: false,
            blade_offset: 0.25,
        }
        .into_frame();
        let commands: Vec<String> = plan
            .commands(true)
            .into_iter()
            .map(|command| command.bytes)
            .collect();
        assert_eq!((plan.width, plan.height), (30.0, 10.0));
        assert_eq!(
            commands,
            [
                "PU;PA;",
                "PU200,280;",
                "PU1400,280;",
                "PU1400,680;",
                "PU200,680;",
                "PU200,280;",
                "PU0,0;"
            ]
        );
    }

    fn square(blade_offset: f64) -> Vec<String> {
        let design = Design {
            paths: vec![vec![
                [0.0, 0.0],
                [10.0, 0.0],
                [10.0, 10.0],
                [0.0, 10.0],
                [0.0, 0.0],
            ]],
            width: 10.0,
            height: 10.0,
        };
        let settings = Settings {
            x: 5.0,
            y: 5.0,
            area_x: 100.0,
            return_to_origin: false,
            ..Settings::default()
        };
        let mut plan = Plan::new(design, settings).unwrap();
        plan.blade_offset = blade_offset;
        plan.commands(false).into_iter().map(|c| c.bytes).collect()
    }

    #[test]
    fn blade_offset_leads_the_tip_and_swivels_around_corners() {
        assert_eq!(square(0.0)[1..4], ["PU200,200;", "PD600,200;", "PD600,600;"]);
        let commands = square(0.25);
        // Holderen er 0,25 mm (10 enheder) foran spidsen på den første side ...
        assert_eq!(commands[1..3], ["PU210,200;", "PD610,200;"]);
        // ... svinger i 15°-skridt om hjørnet (600,200) til 10 enheder over det ...
        assert_eq!(commands[5], "PD607,207;");
        assert_eq!(commands[8], "PD600,210;");
        assert_eq!(commands[9], "PD600,610;");
        // ... og ender 10 enheder forbi startpunktet, så spidsen lukker figuren.
        assert_eq!(commands[commands.len() - 2], "PD200,190;");
    }
}
