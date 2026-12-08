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
        for (index, layer) in self.layers.into_iter().enumerate() {
            let layer = layer
                .export(profile)
                .map_err(|error| format!("Lag {}. {error}", index + 1))?;
            if gcode.len() + layer.gcode.len() > 8_000_000 {
                return Err("Den færdige laserfil er for stor.".into());
            }
            writeln!(gcode, "; Layer {}", index + 1).unwrap();
            gcode.push_str(&layer.gcode);
            paths += layer.paths;
        }
        Ok(Export { gcode, paths })
    }
}

impl Job {
    pub fn export(self, profile: &Profile) -> Result<Export, String> {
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
        let paths = match self.mode {
            Mode::Line => plan.paths,
            Mode::Fill => fill(&plan.paths, self.interval, limit)?,
        };
        if paths.is_empty() || paths.iter().map(Vec::len).sum::<usize>() > limit {
            return Err("Jobbet er tomt eller indeholder for mange linjer. Vælg en større linjeafstand eller færre passeringer.".into());
        }

        let mut gcode = String::from(
            "; Kerfbound M81 - verify G54 work zero before running\nM5\nG21 G17 G90 G94 G54\n",
        );
        let s = max_power * self.power / 100.0;
        for pass in 1..=self.passes {
            writeln!(gcode, "; Pass {pass}").unwrap();
            for line in &paths {
                let [x, y] = line[0];
                writeln!(gcode, "G0 X{x:.3} Y{y:.3}\nM4 S0").unwrap();
                for (i, &[x, y]) in line.iter().enumerate().skip(1) {
                    if i == 1 {
                        writeln!(gcode, "G1 X{x:.3} Y{y:.3} F{} S{s:.2}", self.feed).unwrap();
                    } else {
                        writeln!(gcode, "G1 X{x:.3} Y{y:.3}").unwrap();
                    }
                }
                gcode.push_str("M5\n");
            }
        }
        gcode.push_str("M5\n");
        Ok(Export {
            gcode,
            paths: paths.len() * usize::from(self.passes),
        })
    }
}

fn fill(
    paths: &[Vec<[f64; 2]>],
    interval: f64,
    limit: usize,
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
    let min_y = edges
        .iter()
        .map(|edge| edge[0][1].min(edge[1][1]))
        .fold(f64::INFINITY, f64::min);
    let max_y = edges
        .iter()
        .map(|edge| edge[0][1].max(edge[1][1]))
        .fold(f64::NEG_INFINITY, f64::max);
    let mut result = Vec::new();
    let mut y = min_y + interval / 2.0;
    let mut reverse = false;
    while y < max_y {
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
        reverse = !reverse;
        y += interval;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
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
        let lines = fill(&paths, 2.0, 100).unwrap();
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
