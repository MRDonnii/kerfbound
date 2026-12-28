use crate::{
    App,
    web::{ApiError, Json, blocking, invalid},
};
use axum::extract::State;
use kurbo::{BezPath, PathEl, Point, flatten};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use usvg::{Node, Options, Tree, fontdb::Database, tiny_skia_path::PathSegment};

pub const MAX_POINTS: usize = 40_000;
const UNREADABLE: &str = "SVG’en kunne ikke læses. Gem den igen fra tegneprogrammet, og prøv en gang til.";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Design {
    pub paths: Vec<Vec<[f64; 2]>>,
    pub width: f64,
    pub height: f64,
}

/// `/api/design` tager SVG fra tegnefladen til vinyl.
#[derive(Deserialize)]
#[serde(tag = "format", rename_all = "lowercase")]
pub enum Input {
    Svg { source: String },
}

impl Design {
    pub fn from_input(input: Input, fonts: Arc<Database>) -> Result<Self, String> {
        let Input::Svg { source } = input;
        svg(&source, fonts)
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

fn normalize(mut paths: Vec<Vec<[f64; 2]>>, unit: f64) -> Result<Design, String> {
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
        point[1] = (max[1] - point[1]) * unit;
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
        .map_err(|_| UNREADABLE.to_owned())?;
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
        .map_err(|_| UNREADABLE.to_owned())?;
    let mut paths = Vec::new();
    let mut count = 0;
    collect(tree.root(), &mut paths, &mut count)?;
    normalize(paths, 25.4 / 96.0)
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

pub async fn import(
    State(app): State<App>,
    Json(input): Json<Input>,
) -> Result<Json<Design>, ApiError> {
    let fonts = app.fonts();
    blocking(move || Design::from_input(input, fonts).map(Json).map_err(invalid)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn svg_is_flipped_so_the_machine_sees_the_drawing_upright() {
        let source = "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96'><path d='M0 0 V96 H48' fill='none' stroke='black'/></svg>";
        let design = Design::from_input(
            Input::Svg {
                source: source.into(),
            },
            Arc::new(Database::new()),
        )
        .unwrap();
        // L'ets fod, der på skærmen er nederst, får y = 0 på maskinen.
        assert_eq!(design.paths[0], [[0.0, 25.4], [0.0, 0.0], [12.7, 0.0]]);
    }
}
