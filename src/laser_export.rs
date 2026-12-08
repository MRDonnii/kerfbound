use crate::{
    design::Design,
    laser::Profile,
    plan::{Plan, Settings},
};
use serde::{Deserialize, Serialize};
use std::fmt::Write;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Line,
    Fill,
}

#[derive(Deserialize)]
pub struct Job {
    design: Design,
    mode: Mode,
    feed: u32,
    power: f64,
    passes: u8,
    interval: f64,
}

#[derive(Serialize)]
pub struct Export {
    gcode: String,
    paths: usize,
    #[serde(skip)]
    pub(crate) moves: Vec<LaserMove>,
}

pub(crate) struct LaserMove {
    pub to: Point,
    pub cut: Option<(u32, f64)>,
}

#[derive(Deserialize)]
pub struct LayeredJob {
    layers: Vec<Job>,
}

impl LayeredJob {
    pub fn export(self, profile: &Profile) -> Result<Export, String> {
        if self.layers.is_empty() || self.layers.len() > 50 {
            return Err("Vælg mellem 1 og 50 laserlag.".into());
        }
        let mut gcode = String::new();
        let mut paths = 0;
        let mut moves = Vec::new();
        let mut position = [0.0; 2];
        for (index, layer) in self.layers.into_iter().enumerate() {
            let layer = layer
                .export_from(profile, &mut position)
                .map_err(|error| format!("Lag {}. {error}", index + 1))?;
            if gcode.len() + layer.gcode.len() > 8_000_000 {
                return Err("Den færdige laserfil er for stor.".into());
            }
            writeln!(gcode, "; Layer {}", index + 1).unwrap();
            gcode.push_str(&layer.gcode);
            paths += layer.paths;
            moves.extend(layer.moves);
        }
        Ok(Export {
            gcode,
            paths,
            moves,
        })
    }
}

impl Job {
    pub fn export(self, profile: &Profile) -> Result<Export, String> {
        self.export_from(profile, &mut [0.0; 2])
    }

    fn export_from(self, profile: &Profile, position: &mut Point) -> Result<Export, String> {
        let read = |key| {
            profile
                .settings
                .get(&key)
                .copied()
                .ok_or("Laseren mangler nødvendige konfigurationsværdier.")
        };
        let (width, height) = (read(130)?, read(131)?);
        let max_power = read(30)?;
        let max_feed = read(110)?.min(read(111)?);
        if read(32)? != 1.0
            || !(1.0..=100_000.0).contains(&max_power)
            || !(1.0..=max_feed).contains(&f64::from(self.feed))
            || !(0.0..=100.0).contains(&self.power)
            || !(1..=10).contains(&self.passes)
            || !(0.1..=5.0).contains(&self.interval)
        {
            return Err(
                "Kontrollér lasertilstand, hastighed, effekt, antal passeringer og linjeafstand."
                    .into(),
            );
        }
        let plan = Plan::new(
            self.design,
            Settings {
                scale: 1.0,
                x: 0.0,
                y: 0.0,
                rotation: 0,
                mirror: false,
                copies: 1,
                columns: 1,
                spacing: 0.0,
                area_x: width,
                area_y: height,
                machine_width: width,
                weed: 0.0,
                overcut: 0.0,
                inside_first: true,
                return_to_origin: false,
            },
        )?;
        let limit = 100_000 / usize::from(self.passes);
        let origin_y = plan
            .paths
            .iter()
            .flatten()
            .map(|p| p[1])
            .fold(f64::INFINITY, f64::min);
        let groups = separate_groups(&plan.paths);
        let grouped = if groups.len() > 1 {
            match self.mode {
                Mode::Line => groups
                    .into_iter()
                    .map(|indices| {
                        indices
                            .into_iter()
                            .map(|index| plan.paths[index].clone())
                            .collect()
                    })
                    .collect(),
                Mode::Fill => groups
                    .into_iter()
                    .map(|indices| {
                        let contours: Vec<_> = indices
                            .into_iter()
                            .map(|index| plan.paths[index].clone())
                            .collect();
                        fill(&contours, self.interval, limit, origin_y)
                    })
                    .collect::<Result<Vec<_>, _>>()?,
            }
        } else {
            Vec::new()
        };
        let paths = match self.mode {
            Mode::Line => plan.paths,
            Mode::Fill => fill(&plan.paths, self.interval, limit, origin_y)?,
        };
        if paths.is_empty() || paths.iter().map(Vec::len).sum::<usize>() > limit {
            return Err("Jobbet er tomt eller indeholder for mange linjer. Vælg en større linjeafstand eller færre passeringer.".into());
        }

        let mut gcode = String::from(
            "; Kerfbound M81 - verify G54 work zero before running\nM5\nG21 G17 G90 G94 G54\n",
        );
        let mut moves = Vec::new();
        let s = max_power * self.power / 100.0;
        for pass in 1..=self.passes {
            writeln!(gcode, "; Pass {pass}").unwrap();
            for line in shortest_route(&paths, &grouped, *position) {
                let [x, y] = line[0];
                moves.push(LaserMove {
                    to: [x, y],
                    cut: None,
                });
                writeln!(gcode, "G0 X{x:.3} Y{y:.3}\nM4 S0").unwrap();
                for (i, &[x, y]) in line.iter().enumerate().skip(1) {
                    moves.push(LaserMove {
                        to: [x, y],
                        cut: Some((self.feed, s)),
                    });
                    if i == 1 {
                        writeln!(gcode, "G1 X{x:.3} Y{y:.3} F{} S{s:.2}", self.feed).unwrap();
                    } else {
                        writeln!(gcode, "G1 X{x:.3} Y{y:.3}").unwrap();
                    }
                }
                gcode.push_str("M5\n");
                *position = *line.last().unwrap();
            }
        }
        gcode.push_str("M5\n");
        Ok(Export {
            gcode,
            paths: paths.len() * usize::from(self.passes),
            moves,
        })
    }
}

type Point = [f64; 2];

pub(crate) fn contour_route(paths: &[Vec<Point>]) -> Vec<&Vec<Point>> {
    let groups = separate_groups(paths);
    choose_route(
        paths.iter().collect(),
        groups
            .iter()
            .map(|group| group.iter().map(|&index| &paths[index]).collect())
            .collect(),
        [0.0; 2],
    )
}

fn shortest_route<'a>(
    paths: &'a [Vec<Point>],
    groups: &'a [Vec<Vec<Point>>],
    start: Point,
) -> Vec<&'a Vec<Point>> {
    choose_route(
        paths.iter().collect(),
        groups.iter().map(|group| group.iter().collect()).collect(),
        start,
    )
}

fn choose_route<'a>(
    original: Vec<&'a Vec<Point>>,
    groups: Vec<Vec<&'a Vec<Point>>>,
    start: Point,
) -> Vec<&'a Vec<Point>> {
    if groups.len() < 2 {
        return original;
    }
    let forward: Vec<_> = groups.iter().flatten().copied().collect();
    let backward: Vec<_> = groups.iter().rev().flatten().copied().collect();
    [forward, backward]
        .into_iter()
        .fold(original, |best, candidate| {
            if travel(&candidate, start) < travel(&best, start) {
                candidate
            } else {
                best
            }
        })
}

fn travel(route: &[&Vec<Point>], mut position: Point) -> f64 {
    route
        .iter()
        .map(|line| {
            let start = line[0];
            let distance = (start[0] - position[0]).hypot(start[1] - position[1]);
            position = *line.last().unwrap();
            distance
        })
        .sum()
}

fn separate_groups(paths: &[Vec<Point>]) -> Vec<Vec<usize>> {
    let bounds: Vec<_> = paths
        .iter()
        .map(|path| {
            path.iter().fold(
                [[f64::INFINITY; 2], [f64::NEG_INFINITY; 2]],
                |[min, max], p| {
                    [
                        [min[0].min(p[0]), min[1].min(p[1])],
                        [max[0].max(p[0]), max[1].max(p[1])],
                    ]
                },
            )
        })
        .collect();
    let mut groups = vec![(0..paths.len()).collect::<Vec<_>>()];
    // Split only across empty strips. Nested and touching contours stay together.
    for axis in [0, 1, 0] {
        let mut split = Vec::new();
        for mut group in groups {
            group.sort_by(|&a, &b| bounds[a][0][axis].total_cmp(&bounds[b][0][axis]));
            let mut end = f64::NEG_INFINITY;
            let mut current = Vec::new();
            for index in group {
                if bounds[index][0][axis] > end && !current.is_empty() {
                    split.push(std::mem::take(&mut current));
                }
                current.push(index);
                end = end.max(bounds[index][1][axis]);
            }
            if !current.is_empty() {
                split.push(current);
            }
        }
        groups = split;
    }
    for group in &mut groups {
        group.sort_unstable();
    }
    groups
}

fn fill(
    paths: &[Vec<[f64; 2]>],
    interval: f64,
    limit: usize,
    origin_y: f64,
) -> Result<Vec<Vec<[f64; 2]>>, String> {
    if paths
        .iter()
        .any(|line| line.len() < 4 || line.first() != line.last())
    {
        return Err("Fyld kræver lukkede konturer. Brug Kontur til åbne linjer.".into());
    }
    let edges: Vec<_> = paths
        .iter()
        .flat_map(|line| line.windows(2))
        .filter(|points| points[0][1] != points[1][1])
        .collect();
    if edges.is_empty() {
        return Ok(Vec::new());
    }
    let min_y = edges
        .iter()
        .map(|edge| edge[0][1].min(edge[1][1]))
        .fold(f64::INFINITY, f64::min);
    let max_y = edges
        .iter()
        .map(|edge| edge[0][1].max(edge[1][1]))
        .fold(f64::NEG_INFINITY, f64::max);
    let mut result = Vec::new();
    let first_y = origin_y + interval / 2.0;
    let mut row_index = ((min_y - first_y) / interval).floor().max(0.0) as usize;
    loop {
        let y = first_y + row_index as f64 * interval;
        if y >= max_y {
            break;
        }
        let reverse = row_index % 2 != 0;
        let mut xs: Vec<_> = edges
            .iter()
            .filter_map(|edge| {
                let [x0, y0] = edge[0];
                let [x1, y1] = edge[1];
                ((y0 <= y && y < y1) || (y1 <= y && y < y0))
                    .then(|| x0 + (y - y0) * (x1 - x0) / (y1 - y0))
            })
            .collect();
        xs.sort_by(f64::total_cmp);
        let mut row: Vec<_> = xs
            .chunks_exact(2)
            .filter(|pair| pair[1] - pair[0] >= 0.001)
            .map(|pair| {
                if reverse {
                    vec![[pair[1], y], [pair[0], y]]
                } else {
                    vec![[pair[0], y], [pair[1], y]]
                }
            })
            .collect();
        if reverse {
            row.reverse();
        }
        result.extend(row);
        if result.len() * 2 > limit {
            return Err("Fyldet indeholder for mange linjer. Vælg større linjeafstand.".into());
        }
        row_index += 1;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_letters_reduce_travel_with_the_same_engraving_segments() {
        let rect = |x, y, w, h| vec![[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
        let paths = vec![
            rect(2.0, 3.0, 5.0, 7.0),
            rect(80.0, 3.0, 5.0, 7.0),
            rect(0.0, 0.0, 10.0, 15.0),
            rect(78.0, 1.5, 10.0, 15.0),
        ];
        assert_eq!(separate_groups(&paths), vec![vec![0, 2], vec![1, 3]]);
        let original: Vec<_> = paths.iter().collect();
        let contours = contour_route(&paths);
        assert!(travel(&contours, [0.0; 2]) < travel(&original, [0.0; 2]) / 2.0);
        let full = fill(&paths, 1.0, 1000, 0.0).unwrap();
        let groups = vec![
            fill(&[paths[0].clone(), paths[2].clone()], 1.0, 1000, 0.0).unwrap(),
            fill(&[paths[1].clone(), paths[3].clone()], 1.0, 1000, 0.0).unwrap(),
        ];
        let route = shortest_route(&full, &groups, [0.0; 2]);
        assert!(
            travel(&route, [0.0; 2]) < travel(&full.iter().collect::<Vec<_>>(), [0.0; 2]) / 4.0
        );
        assert_eq!(route.len(), full.len());
        assert!(full.iter().all(|line| route.contains(&line)));
    }

    #[test]
    fn fill_respects_holes() {
        let paths = [
            vec![
                [0.0, 0.0],
                [10.0, 0.0],
                [10.0, 10.0],
                [0.0, 10.0],
                [0.0, 0.0],
            ],
            vec![[3.0, 3.0], [7.0, 3.0], [7.0, 7.0], [3.0, 7.0], [3.0, 3.0]],
        ];
        let lines = fill(&paths, 2.0, 100, 0.0).unwrap();
        assert!(
            lines
                .iter()
                .any(|line| line == &vec![[0.0, 5.0], [3.0, 5.0]])
        );
        assert!(
            lines
                .iter()
                .any(|line| line == &vec![[7.0, 5.0], [10.0, 5.0]])
        );
    }
}
