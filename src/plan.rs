use crate::design::{Design, MAX_POINTS};
use serde::{Deserialize, Serialize};

const UNITS_PER_MM: f64 = 40.0;

#[derive(Clone, Deserialize)]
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
    #[serde(default = "default_machine_width")]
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
}

fn default_machine_width() -> f64 {
    1350.0
}

pub struct Command {
    pub bytes: String,
    pub distance: f64,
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
                return Err(format!("{label} er uden for det tilladte interval."));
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
        for path in &self.paths {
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
}
