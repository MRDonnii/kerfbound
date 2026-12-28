//! Tekst til omrids i mm med y nedad, præcis som tegnefladen viser dem.

use crate::{
    App, fonts,
    web::{ApiError, Json, blocking, invalid},
};
use axum::extract::State;
use harfrust::{FontRef, ShapeOptions, ShaperData, UnicodeBuffer};
use kurbo::{BezPath, PathEl, Point, flatten};
use serde::{Deserialize, Serialize};
use skrifa::{
    GlyphId, MetadataProvider,
    instance::{LocationRef, Size},
    outline::{DrawSettings, OutlinePen},
};
use usvg::fontdb::{Database, Family, Query, Style, Weight};

const MAX_TEXT_POINTS: usize = 200_000;
/// Hældning for kunstig kursiv, når skriften ikke selv har en (12°).
const SLANT: f64 = 0.2126;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Deserialize)]
pub struct Request {
    text: String,
    #[serde(default)]
    family: String,
    #[serde(default = "default_size")]
    size: f64,
    #[serde(default)]
    bold: bool,
    #[serde(default)]
    italic: bool,
    #[serde(default)]
    letter_spacing: f64,
    #[serde(default = "default_line_height")]
    line_height: f64,
    #[serde(default)]
    align: Align,
}

fn default_size() -> f64 {
    10.0
}

fn default_line_height() -> f64 {
    1.2
}

#[derive(Debug, Serialize)]
pub struct Outlines {
    contours: Vec<Vec<[f64; 2]>>,
    width: f64,
    height: f64,
    baseline: f64,
    family_used: String,
    missing: Vec<String>,
}

fn round(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

/// Samler et tegns konturer i mm.
struct Pen {
    path: BezPath,
    origin: Point,
    scale: f64,
    slant: f64,
}

impl Pen {
    fn point(&self, x: f32, y: f32) -> Point {
        let (x, y) = (f64::from(x), f64::from(y));
        Point::new(
            self.origin.x + (x + self.slant * y) * self.scale,
            self.origin.y - y * self.scale,
        )
    }
}

impl OutlinePen for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.path.move_to(self.point(x, y));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.path.line_to(self.point(x, y));
    }
    fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
        self.path.quad_to(self.point(cx, cy), self.point(x, y));
    }
    fn curve_to(&mut self, ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32) {
        self.path
            .curve_to(self.point(ax, ay), self.point(bx, by), self.point(x, y));
    }
    fn close(&mut self) {
        self.path.close_path();
    }
}

fn contours(path: &BezPath, tolerance: f64, result: &mut Vec<Vec<[f64; 2]>>) {
    let mut line: Vec<[f64; 2]> = Vec::new();
    let mut keep = |line: &mut Vec<[f64; 2]>| {
        line.dedup();
        if line.len() > 2 {
            if line.first() != line.last() {
                line.push(line[0]);
            }
            result.push(std::mem::take(line));
        }
        line.clear();
    };
    flatten(path.iter(), tolerance, |element| match element {
        PathEl::MoveTo(p) => {
            keep(&mut line);
            line.push([round(p.x), round(p.y)]);
        }
        PathEl::LineTo(p) => line.push([round(p.x), round(p.y)]),
        _ => {}
    });
    keep(&mut line);
}

struct Glyph {
    id: u32,
    x: f64,
    y: f64,
}

pub fn outline(database: &Database, request: &Request) -> Result<Outlines, String> {
    let size = request.size;
    if request.text.chars().count() > 800 || request.text.split('\n').count() > 20 {
        return Err("Teksten må fylde op til 800 tegn og 20 linjer.".into());
    }
    if !(0.5..=1000.0).contains(&size) {
        return Err("Skriftstørrelsen skal være mellem 0,5 og 1000 mm.".into());
    }
    if !(0.5..=5.0).contains(&request.line_height) {
        return Err("Linjeafstanden skal være mellem 0,5 og 5.".into());
    }
    if !(-size..=1000.0).contains(&request.letter_spacing) {
        return Err("Bogstavafstanden er for stor eller for lille.".into());
    }
    let family = match request.family.to_ascii_lowercase().as_str() {
        "" | "sans-serif" => fonts::SANS,
        "serif" => fonts::SERIF,
        "monospace" => fonts::MONO,
        _ => &request.family,
    };
    let id = database
        .query(&Query {
            families: &[Family::Name(family)],
            weight: if request.bold {
                Weight::BOLD
            } else {
                Weight::NORMAL
            },
            style: if request.italic {
                Style::Italic
            } else {
                Style::Normal
            },
            ..Query::default()
        })
        .ok_or_else(|| {
            format!("Skrifttypen »{family}« findes ikke på Pi’en. Vælg en anden, eller læg den op.")
        })?;
    let upright = database
        .face(id)
        .is_some_and(|face| face.style == Style::Normal);
    let slant = if request.italic && upright { SLANT } else { 0.0 };
    database
        .with_face_data(id, |data, index| {
            layout(data, index, request, family, slant)
        })
        .ok_or_else(|| format!("Skrifttypen »{family}« kunne ikke læses."))?
}

fn layout(
    data: &[u8],
    index: u32,
    request: &Request,
    family: &str,
    slant: f64,
) -> Result<Outlines, String> {
    let damaged = || format!("Skrifttypen »{family}« kunne ikke læses.");
    let font = FontRef::from_index(data, index).map_err(|_| damaged())?;
    let metrics = font.metrics(Size::unscaled(), LocationRef::default());
    if metrics.units_per_em == 0 {
        return Err(damaged());
    }
    let size = request.size;
    let scale = size / f64::from(metrics.units_per_em);
    let line_height = size * request.line_height;
    let ascent = f64::from(metrics.ascent) * scale;
    let descent = -f64::from(metrics.descent) * scale;
    // Samme fordeling af luft over og under linjen som browseren.
    let baseline = (line_height - ascent - descent) / 2.0 + ascent;

    let shaper_data = ShaperData::new(&font);
    let shaper = shaper_data.shaper(&font).build();
    let mut missing = Vec::new();
    let mut lines: Vec<(f64, Vec<Glyph>)> = Vec::new();
    for line in request.text.split('\n') {
        let line: String = line
            .replace('\t', "    ")
            .chars()
            .filter(|c| !c.is_control())
            .collect();
        let mut buffer = UnicodeBuffer::new();
        buffer.push_str(&line);
        buffer.guess_segment_properties();
        let shaped = shaper.shape(buffer, ShapeOptions::new());
        let mut pen = 0.0;
        let mut spaced = false;
        let mut glyphs = Vec::new();
        for (info, position) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
            if info.glyph_id == 0 {
                if let Some(c) = line.get(info.cluster as usize..).and_then(|s| s.chars().next())
                    && !c.is_whitespace()
                    && !missing.contains(&c.to_string())
                {
                    missing.push(c.to_string());
                }
            } else {
                glyphs.push(Glyph {
                    id: info.glyph_id,
                    x: pen + f64::from(position.x_offset) * scale,
                    y: f64::from(position.y_offset) * scale,
                });
            }
            pen += f64::from(position.x_advance) * scale;
            if position.x_advance != 0 {
                pen += request.letter_spacing;
                spaced = true;
            }
        }
        if spaced {
            pen -= request.letter_spacing;
        }
        lines.push((pen.max(0.0), glyphs));
    }

    let width = lines.iter().map(|line| line.0).fold(0.0, f64::max);
    let outlines = font.outline_glyphs();
    let tolerance = (size / 1000.0).clamp(0.005, 0.05);
    let mut result = Vec::new();
    let mut points = 0;
    for (row, (line_width, glyphs)) in lines.iter().enumerate() {
        let left = match request.align {
            Align::Left => 0.0,
            Align::Center => (width - line_width) / 2.0,
            Align::Right => width - line_width,
        };
        for glyph in glyphs {
            let Some(outline) = outlines.get(GlyphId::new(glyph.id)) else {
                continue;
            };
            let mut pen = Pen {
                path: BezPath::new(),
                origin: Point::new(
                    left + glyph.x,
                    row as f64 * line_height + baseline - glyph.y,
                ),
                scale,
                slant,
            };
            outline
                .draw(
                    DrawSettings::unhinted(Size::unscaled(), LocationRef::default()),
                    &mut pen,
                )
                .map_err(|_| damaged())?;
            let first = result.len();
            contours(&pen.path, tolerance, &mut result);
            points += result[first..].iter().map(Vec::len).sum::<usize>();
            if points > MAX_TEXT_POINTS {
                return Err("Teksten er for stor og lang til at lave om til streger. Del den i flere.".into());
            }
        }
    }
    Ok(Outlines {
        contours: result,
        width: round(width),
        height: round(lines.len() as f64 * line_height),
        baseline: round(baseline),
        family_used: family.to_string(),
        missing,
    })
}

pub async fn handle(
    State(app): State<App>,
    Json(request): Json<Request>,
) -> Result<Json<Outlines>, ApiError> {
    let database = app.fonts();
    blocking(move || outline(&database, &request).map(Json).map_err(invalid)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make(extra: &str, text: &str) -> Outlines {
        let mut body: serde_json::Value =
            serde_json::from_str(&format!("{{\"size\":100{extra}}}")).unwrap();
        body["text"] = text.into();
        outline(&fonts::built_in(), &serde_json::from_value(body).unwrap()).unwrap()
    }

    /// (min x, min y, max x, max y)
    fn bounds<'a>(points: impl Iterator<Item = &'a [f64; 2]>) -> [f64; 4] {
        points.fold(
            [f64::MAX, f64::MAX, f64::MIN, f64::MIN],
            |b, p| {
                [
                    b[0].min(p[0]),
                    b[1].min(p[1]),
                    b[2].max(p[0]),
                    b[3].max(p[1]),
                ]
            },
        )
    }

    fn near(value: f64, expected: f64) {
        assert!((value - expected).abs() < 0.2, "{value} != {expected}");
    }

    #[test]
    fn the_foot_of_an_l_is_at_the_bottom() {
        let l = make("", "L");
        assert_eq!(l.contours.len(), 1);
        let all = bounds(l.contours[0].iter());
        let top = bounds(l.contours[0].iter().filter(|p| p[1] < all[1] + 1.0));
        let bottom = bounds(l.contours[0].iter().filter(|p| p[1] > all[3] - 1.0));
        // Stammen i toppen er smal, foden forneden går langt mod højre.
        assert!(top[2] - top[0] < 12.0, "{top:?}");
        assert!(bottom[2] - bottom[0] > 40.0, "{bottom:?}");
        near(all[3], l.baseline);
        // Versalhøjden i Liberation Sans er 0,688 em.
        near(all[3] - all[1], 68.8);
        near(l.baseline, 94.65);
        near(l.height, 120.0);
    }

    #[test]
    fn an_o_has_an_outer_and_an_inner_contour() {
        let o = make("", "O");
        assert_eq!(o.contours.len(), 2);
        let (outer, inner) = (bounds(o.contours[0].iter()), bounds(o.contours[1].iter()));
        assert!(outer[0] < inner[0] && outer[2] > inner[2]);
        assert!(o.contours.iter().all(|c| c.first() == c.last()));
    }

    #[test]
    fn danish_letters_work_and_spaces_have_no_contours() {
        for (letter, least) in [("æ", 2), ("ø", 2), ("å", 3), ("Æ", 2), ("Å", 3)] {
            let result = make("", letter);
            assert!(result.contours.len() >= least, "{letter}");
            assert!(result.missing.is_empty());
        }
        let spaces = make("", "   ");
        assert!(spaces.contours.is_empty());
        near(spaces.width, 3.0 * 27.78);
    }

    #[test]
    fn width_follows_the_fonts_advance() {
        // L har fremløbet 1139/2048 em.
        near(make("", "L").width, 55.62);
        near(make("", "LL").width, 111.23);
        near(make(",\"letter_spacing\":5", "LLL").width, 176.85);
        near(make(",\"family\":\"monospace\"", "iW").width, 120.02);
    }

    #[test]
    fn lines_alignment_styles_and_missing_characters() {
        let two = make(",\"align\":\"right\",\"line_height\":1", "LLLL\nL");
        near(two.height, 200.0);
        let second = bounds(two.contours.last().unwrap().iter());
        assert!(second[0] > 166.0 && second[1] > 100.0, "{second:?}");
        assert!(make(",\"bold\":true", "L").contours != make("", "L").contours);
        assert!(make(",\"italic\":true", "L").contours != make("", "L").contours);
        assert_eq!(make(",\"family\":\"serif\"", "a").family_used, fonts::SERIF);
        assert_eq!(make("", "a\u{4E00}a").missing, ["\u{4E00}"]);
        let unknown = serde_json::from_str(r#"{"text":"a","family":"Findes Ikke"}"#).unwrap();
        assert!(outline(&fonts::built_in(), &unknown).unwrap_err().contains("findes ikke"));
    }
}
