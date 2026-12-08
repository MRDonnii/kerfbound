use kurbo::{BezPath, PathEl, Point, flatten};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use usvg::{Node, Options, Tree, fontdb::Database, tiny_skia_path::PathSegment};

pub const MAX_POINTS: usize = 40_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Design {
    pub paths: Vec<Vec<[f64; 2]>>,
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize)]
#[serde(tag = "format", rename_all = "lowercase")]
pub enum Input {
    Svg {
        source: String,
    },
    Dxf {
        source: String,
    },
    Hpgl {
        source: String,
    },
    Text {
        text: String,
        family: String,
        bold: bool,
        italic: bool,
    },
    Bitmap {
        width: usize,
        height: usize,
        pixels: String,
    },
    Square,
}

impl Design {
    pub fn from_input(input: Input, fonts: Arc<Database>) -> Result<Self, String> {
        match input {
            Input::Svg { source } => svg(&source, fonts),
            Input::Hpgl { source } => hpgl(&source),
            Input::Dxf { source } => dxf(&source),
            Input::Text {
                text,
                family,
                bold,
                italic,
            } => {
                if text.chars().count() > 800 || text.lines().count() > 20 {
                    return Err("Teksten må fylde op til 800 tegn og 20 linjer.".into());
                }
                if !fonts
                    .faces()
                    .any(|face| face.families.iter().any(|(name, _)| name == &family))
                {
                    return Err("Skrifttypen er ikke tilgængelig på Pi’en.".into());
                }
                let rows: String = text
                    .lines()
                    .enumerate()
                    .map(|(index, line)| {
                        format!(
                            "<tspan x='0' y='{}'>{}</tspan>",
                            120 + index * 138,
                            escape(line)
                        )
                    })
                    .collect();
                let source = format!(
                    "<svg xmlns='http://www.w3.org/2000/svg' width='120000' height='4000'><text xml:space='preserve' font-size='112' font-family=\"{}\" font-weight='{}' font-style='{}'>{rows}</text></svg>",
                    escape(&family),
                    if bold { "bold" } else { "normal" },
                    if italic { "italic" } else { "normal" }
                );
                svg(&source, fonts)
            }
            Input::Bitmap {
                width,
                height,
                pixels,
            } => bitmap(width, height, &pixels),
            Input::Square => normalize(
                vec![vec![
                    [0.0, 0.0],
                    [20.0, 0.0],
                    [20.0, 20.0],
                    [0.0, 20.0],
                    [0.0, 0.0],
                ]],
                1.0,
                false,
            ),
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.paths.is_empty()
            || self.paths.iter().map(Vec::len).sum::<usize>() > MAX_POINTS
            || !self.width.is_finite()
            || !self.height.is_finite()
            || self.width < 0.0
            || self.height < 0.0
            || self.width.max(self.height) <= 0.0
        {
            return Err("Designet har ugyldige mål eller for mange punkter.".into());
        }
        if self.paths.iter().any(|path| {
            path.len() < 2
                || path.iter().any(|point| {
                    !point[0].is_finite()
                        || !point[1].is_finite()
                        || point[0] < 0.0
                        || point[1] < 0.0
                        || point[0] > self.width + 0.00001
                        || point[1] > self.height + 0.00001
                })
        }) {
            return Err("Designet indeholder ugyldige koordinater.".into());
        }
        Ok(())
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn normalize(mut paths: Vec<Vec<[f64; 2]>>, unit: f64, flip_y: bool) -> Result<Design, String> {
    for path in &mut paths {
        path.dedup();
    }
    paths.retain(|path| path.len() >= 2);
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    for point in paths.iter().flatten() {
        for axis in 0..2 {
            min[axis] = min[axis].min(point[axis]);
            max[axis] = max[axis].max(point[axis]);
        }
    }
    for point in paths.iter_mut().flatten() {
        point[0] = (point[0] - min[0]) * unit;
        point[1] = if flip_y {
            max[1] - point[1]
        } else {
            point[1] - min[1]
        } * unit;
    }
    let design = Design {
        paths,
        width: (max[0] - min[0]) * unit,
        height: (max[1] - min[1]) * unit,
    };
    design.validate().map_err(|error| {
        if design.paths.is_empty() {
            "Ingen skærebare konturer fundet.".to_owned()
        } else {
            error
        }
    })?;
    Ok(design)
}

fn svg(source: &str, fonts: Arc<Database>) -> Result<Design, String> {
    let xml = usvg::roxmltree::Document::parse(source)
        .map_err(|error| format!("SVG kunne ikke læses. {error}"))?;
    if xml.descendants().any(|node| node.has_tag_name("image")) {
        return Err(
            "SVG’en indeholder et bitmapbillede. Importér billedet under Kontursporing.".into(),
        );
    }
    let options = Options {
        fontdb: fonts,
        ..Options::default()
    };
    let tree = Tree::from_xmltree(&xml, &options)
        .map_err(|error| format!("SVG kunne ikke læses. {error}"))?;
    let mut paths = Vec::new();
    let mut count = 0;
    collect(tree.root(), &mut paths, &mut count)?;
    normalize(paths, 25.4 / 96.0, true)
}

fn collect(
    group: &usvg::Group,
    paths: &mut Vec<Vec<[f64; 2]>>,
    count: &mut usize,
) -> Result<(), String> {
    if group.clip_path().is_some() || group.mask().is_some() {
        return Err("SVG’en bruger en klippesti eller maske. Klip geometrien i tegneprogrammet og eksportér igen.".into());
    }
    for node in group.children() {
        match node {
            Node::Group(group) => collect(group, paths, count)?,
            Node::Text(text) => collect(text.flattened(), paths, count)?,
            Node::Path(path) if path.is_visible() => {
                let Some(data) = path.data().clone().transform(path.abs_transform()) else {
                    continue;
                };
                let point =
                    |p: usvg::tiny_skia_path::Point| Point::new(f64::from(p.x), f64::from(p.y));
                let mut curve = BezPath::new();
                for segment in data.segments() {
                    let element = match segment {
                        PathSegment::MoveTo(p) => PathEl::MoveTo(point(p)),
                        PathSegment::LineTo(p) => PathEl::LineTo(point(p)),
                        PathSegment::QuadTo(a, b) => PathEl::QuadTo(point(a), point(b)),
                        PathSegment::CubicTo(a, b, c) => {
                            PathEl::CurveTo(point(a), point(b), point(c))
                        }
                        PathSegment::Close => PathEl::ClosePath,
                    };
                    curve.push(element);
                }
                let mut line = Vec::new();
                let bounds = path.abs_bounding_box();
                let tolerance = 0.12_f64
                    .min(f64::from(bounds.width().max(bounds.height())) / 2000.0)
                    .max(0.001);
                flatten(curve.iter(), tolerance, |segment| {
                    if *count > MAX_POINTS {
                        return;
                    }
                    match segment {
                        PathEl::MoveTo(p) => {
                            if !line.is_empty() {
                                paths.push(std::mem::take(&mut line));
                            }
                            line.push([p.x, p.y]);
                            *count += 1;
                        }
                        PathEl::LineTo(p) => {
                            line.push([p.x, p.y]);
                            *count += 1;
                        }
                        PathEl::ClosePath => {
                            if let Some(first) = line.first().copied() {
                                line.push(first);
                                *count += 1;
                            }
                        }
                        _ => unreachable!("kurbo flatten only emits straight segments"),
                    }
                });
                if !line.is_empty() {
                    paths.push(line);
                }
                if *count > MAX_POINTS {
                    return Err("SVG’en indeholder for mange punkter.".into());
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn hpgl(source: &str) -> Result<Design, String> {
    let mut paths = Vec::new();
    let mut path = Vec::new();
    let mut position = [0.0, 0.0];
    let mut absolute = true;
    let mut down = false;
    for command in source
        .trim_start_matches('\u{feff}')
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let Some((code, arguments)) = command.split_at_checked(2) else {
            return Err("En HP-GL-kommando mangler.".into());
        };
        match code.to_ascii_uppercase().as_str() {
            "IN" | "DF" if arguments.trim().is_empty() && paths.is_empty() && path.is_empty() => {
                absolute = true;
                down = false;
                position = [0.0, 0.0];
                continue;
            }
            "SP" if matches!(arguments.trim(), "0" | "1" | "") => continue,
            "PA" => absolute = true,
            "PR" => absolute = false,
            "PU" => {
                down = false;
                if !path.is_empty() {
                    paths.push(std::mem::take(&mut path));
                }
            }
            "PD" => down = true,
            _ => return Err(format!("HP-GL-kommandoen {code} understøttes ikke.")),
        }
        let coords: Vec<f64> = arguments
            .split(|c: char| c == ',' || c.is_ascii_whitespace())
            .filter(|part| !part.is_empty())
            .map(|part| {
                part.parse::<f64>()
                    .ok()
                    .filter(|value| value.is_finite() && value.abs() <= 1_000_000.0)
                    .ok_or_else(|| "Ugyldigt tal i HP-GL-filen.".to_owned())
            })
            .collect::<Result<_, _>>()?;
        if coords.len() % 2 != 0 {
            return Err("HP-GL-koordinater skal komme i par.".into());
        }
        for pair in coords.chunks_exact(2) {
            if down && path.is_empty() {
                path.push(position);
            }
            position = if absolute {
                [pair[0], pair[1]]
            } else {
                [position[0] + pair[0], position[1] + pair[1]]
            };
            if down {
                path.push(position);
            }
        }
    }
    if !path.is_empty() {
        paths.push(path);
    }
    normalize(paths, 1.0 / 40.0, false)
}

type GridPoint = (i32, i32);

fn bitmap(width: usize, height: usize, pixels: &str) -> Result<Design, String> {
    if width == 0
        || height == 0
        || width > 512
        || height > 512
        || pixels.len() != width * height
        || !pixels.bytes().all(|pixel| matches!(pixel, b'0' | b'1'))
    {
        return Err("Billedets maske er ugyldig.".into());
    }
    let filled = |x: i32, y: i32| {
        x >= 0
            && y >= 0
            && (x as usize) < width
            && (y as usize) < height
            && pixels.as_bytes()[y as usize * width + x as usize] == b'1'
    };
    let mut edges = BTreeMap::<GridPoint, BTreeSet<GridPoint>>::new();
    for y in 0..height as i32 {
        for x in 0..width as i32 {
            if !filled(x, y) {
                continue;
            }
            for (neighbor, start, end) in [
                ((x, y - 1), (x, y), (x + 1, y)),
                ((x + 1, y), (x + 1, y), (x + 1, y + 1)),
                ((x, y + 1), (x + 1, y + 1), (x, y + 1)),
                ((x - 1, y), (x, y + 1), (x, y)),
            ] {
                if !filled(neighbor.0, neighbor.1) {
                    edges.entry(start).or_default().insert(end);
                }
            }
        }
    }
    let mut paths = Vec::new();
    while let Some((&start, ends)) = edges.first_key_value() {
        let mut current = *ends.first().ok_or("En billedkontur kunne ikke lukkes.")?;
        let mut previous = start;
        let mut line = vec![start];
        while current != start {
            remove_edge(&mut edges, previous, current);
            let direction = (current.0 - previous.0, current.1 - previous.1);
            let next_options = edges
                .get(&current)
                .ok_or("En billedkontur kunne ikke lukkes.")?;
            let next = [
                (-direction.1, direction.0),
                direction,
                (direction.1, -direction.0),
            ]
            .into_iter()
            .map(|d| (current.0 + d.0, current.1 + d.1))
            .find(|candidate| next_options.contains(candidate))
            .ok_or("En billedkontur kunne ikke lukkes.")?;
            if (next.0 - current.0, next.1 - current.1) != direction {
                line.push(current);
            }
            previous = current;
            current = next;
        }
        remove_edge(&mut edges, previous, current);
        line.push(start);
        paths.push(
            line.into_iter()
                .map(|p| [f64::from(p.0), f64::from(p.1)])
                .collect(),
        );
    }
    normalize(paths, 25.4 / 96.0, true)
}

fn remove_edge(
    edges: &mut BTreeMap<GridPoint, BTreeSet<GridPoint>>,
    from: GridPoint,
    to: GridPoint,
) {
    if let Some(ends) = edges.get_mut(&from) {
        ends.remove(&to);
        if ends.is_empty() {
            edges.remove(&from);
        }
    }
}

fn dxf(source: &str) -> Result<Design, String> {
    let mut groups = Vec::new();
    let mut lines = source.trim_start_matches('\u{feff}').lines();
    while let Some(code) = lines.next() {
        if code.trim().is_empty() && lines.clone().all(|line| line.trim().is_empty()) {
            break;
        }
        let code: u16 = code
            .trim()
            .parse()
            .map_err(|_| "Vælg en DXF i ASCII-format.")?;
        let value = lines
            .next()
            .ok_or("DXF-filen slutter midt i et felt.")?
            .trim();
        groups.push((code, value));
    }
    let factor = match groups
        .windows(2)
        .find(|groups| groups[0] == (9, "$INSUNITS"))
        .map(|groups| groups[1].1)
    {
        None | Some("0" | "4") => 1.0,
        Some("1") => 25.4,
        Some("2") => 304.8,
        Some("5") => 10.0,
        Some("6") => 1000.0,
        _ => return Err("DXF-filen bruger en måleenhed, der endnu ikke understøttes.".into()),
    };
    let section = groups
        .windows(2)
        .position(|pair| pair == [(0, "SECTION"), (2, "ENTITIES")])
        .ok_or("DXF-filen mangler ENTITIES.")?
        + 2;
    let mut index = section;
    let mut paths = Vec::new();
    let mut points = 0;
    while let Some(&(0, kind)) = groups.get(index) {
        if kind == "ENDSEC" {
            break;
        }
        index += 1;
        let length = groups[index..]
            .iter()
            .take_while(|(code, _)| *code != 0)
            .count();
        let data = &groups[index..index + length];
        index += length;
        let number = |code| {
            data.iter()
                .find(|(k, _)| *k == code)
                .and_then(|(_, v)| v.parse::<f64>().ok())
                .filter(|v| v.is_finite())
        };
        if [30, 31, 38, 210, 220]
            .into_iter()
            .any(|key| number(key).is_some_and(|v| v != 0.0))
            || number(230).is_some_and(|v| v != 1.0)
        {
            return Err("DXF-import kræver todimensionelle elementer i XY-planet.".into());
        }
        let field = |key| number(key).ok_or("DXF-elementet mangler en gyldig koordinat.");
        let line = match kind {
            "LINE" => vec![[field(10)?, field(20)?], [field(11)?, field(21)?]],
            "CIRCLE" | "ARC" => {
                let center = [field(10)?, field(20)?];
                let radius = field(40)?;
                if radius <= 0.0 {
                    return Err("DXF-buen har en ugyldig radius.".into());
                }
                let closed = kind == "CIRCLE";
                let (start, sweep) = if closed {
                    (0.0, std::f64::consts::TAU)
                } else {
                    (
                        field(50)?.to_radians(),
                        (field(51)? - field(50)?).rem_euclid(360.0).to_radians(),
                    )
                };
                let step = (1.0 - 0.03 / (radius * factor)).clamp(-1.0, 1.0).acos() * 2.0;
                let count = (sweep / step).ceil().max(8.0) as usize;
                if count >= MAX_POINTS {
                    return Err("DXF-buen er for stor.".into());
                }
                let mut line: Vec<_> = (0..=count)
                    .map(|i| {
                        let theta = start + sweep * i as f64 / count as f64;
                        [
                            center[0] + radius * theta.cos(),
                            center[1] + radius * theta.sin(),
                        ]
                    })
                    .collect();
                if closed {
                    line[count] = line[0];
                }
                line
            }
            "LWPOLYLINE" => {
                if data
                    .iter()
                    .any(|(code, value)| *code == 42 && value.parse::<f64>().ok() != Some(0.0))
                {
                    return Err(
                        "DXF-polylinjen har buer. Eksportér buerne separat eller gem som SVG."
                            .into(),
                    );
                }
                let xs: Vec<_> = data
                    .iter()
                    .filter(|(code, _)| *code == 10)
                    .map(|(_, value)| *value)
                    .collect();
                let ys: Vec<_> = data
                    .iter()
                    .filter(|(code, _)| *code == 20)
                    .map(|(_, value)| *value)
                    .collect();
                if xs.len() != ys.len() {
                    return Err("DXF-polylinjens koordinater mangler.".into());
                }
                let mut line = Vec::new();
                for (x, y) in xs.into_iter().zip(ys) {
                    let x = x
                        .parse::<f64>()
                        .ok()
                        .filter(|v| v.is_finite())
                        .ok_or("Ugyldig X-koordinat.")?;
                    let y = y
                        .parse::<f64>()
                        .ok()
                        .filter(|v| v.is_finite())
                        .ok_or("Ugyldig Y-koordinat.")?;
                    line.push([x, y]);
                }
                if (number(70).unwrap_or_default() as u16) & 1 == 1
                    && let Some(first) = line.first().copied()
                {
                    line.push(first);
                }
                line
            }
            _ => {
                return Err(format!(
                    "DXF-elementet {kind} understøttes endnu ikke. Gem tegningen som en enkel 2D-DXF eller SVG."
                ));
            }
        };
        points += line.len();
        if points > MAX_POINTS {
            return Err("DXF-filen indeholder for mange punkter.".into());
        }
        paths.push(line);
    }
    normalize(paths, factor, false)
}

#[cfg(test)]
mod dxf_tests {
    use super::*;
    #[test]
    fn imports_dxf_dimensions_and_rejects_unknown_geometry() {
        let source =
            "0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n2\n20\n3\n11\n22\n21\n13\n0\nENDSEC\n0\nEOF\n";
        let result = dxf(source).unwrap();
        assert_eq!((result.width, result.height), (20.0, 10.0));
        assert!(dxf(&source.replace("LINE", "INSERT")).is_err());
    }
}
