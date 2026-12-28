//! 疊放、位置、縮放、裁切、鏡像、旋轉、遮罩和定鏡。

use super::*;
use crate::shape::MaskShape;
use crate::test_support::{TempDir, fixture};

const RED: [u8; 4] = [255, 0, 0, 255];
const BLUE: [u8; 4] = [0, 0, 255, 255];
const NOTHING: [u8; 4] = [0, 0, 0, 0];
/// 1920×1080 的一半，數值除以 2 就是像素
const OUTPUT: Output = Output { width: 960, height: 540, background: Background::Transparent };

fn clip(name: &str) -> ClipSnapshot {
    ClipSnapshot { path: fixture(name).to_string_lossy().into_owned(), duration: 1.0, ..Default::default() }
}

/// 16:9 的紅色
fn red() -> ClipSnapshot {
    clip("red_64x36_2s.mp4")
}

/// 左半是紅色，右半完全透明
fn left_half() -> ClipSnapshot {
    ClipSnapshot { duration: 0.4, ..clip("half_transparent.mov") }
}

/// 由上到下，每條軌道一個片段
fn compose(clips: Vec<ClipSnapshot>) -> RgbaImage {
    let mut compositor = Compositor::new(OUTPUT);
    let tracks = clips.into_iter().map(|c| TrackSnapshot { clips: vec![c] }).collect();
    compositor.set_timeline(TimelineSnapshot { tracks });
    compositor.compose(0.1).unwrap()
}

#[track_caller]
fn assert_pixels(image: &RgbaImage, expected: &[((u32, u32), [u8; 4])]) {
    for &((x, y), color) in expected {
        let actual = image.pixel(x, y);
        let close = actual.iter().zip(color).all(|(a, e)| a.abs_diff(e) <= 4);
        assert!(close, "({x},{y}) 應該是 {color:?}，實際 {actual:?}");
    }
}

#[test]
fn a_lower_track_shows_where_the_upper_one_has_no_picture() {
    // 4:3 的畫面寬 720，左右各有 120 像素沒有畫面
    let image = compose(vec![clip("lime_48x36_2s.mp4"), red()]);
    assert_pixels(&image, &[((60, 270), RED), ((480, 270), [0, 255, 0, 255]), ((900, 270), RED)]);
    // 素材本身透明的部分也是
    let image = compose(vec![left_half(), clip("blue_64x36_2s.mp4")]);
    assert_pixels(&image, &[((200, 270), RED), ((700, 270), BLUE)]);
}

#[test]
fn a_missing_asset_covers_the_tracks_below() {
    let missing = ClipSnapshot { path: String::new(), ..red() };
    assert_pixels(&compose(vec![missing, red()]), &[((0, 0), [0, 0, 0, 255]), ((480, 270), [0, 0, 0, 255])]);
}

#[test]
fn a_clip_can_be_scaled_and_moved_even_outside_the_frame() {
    // 四分之一大小：240×135；中心在 (480 + 300, 270 - 100)
    let transform = Transform { x: 600.0, y: -200.0, scale: 0.25, ..Default::default() };
    let image = compose(vec![ClipSnapshot { transform, ..red() }]);
    let inside = [(662, 105), (897, 105), (662, 235), (897, 235)].map(|p| (p, RED));
    let outside = [(657, 170), (902, 170), (780, 100), (780, 240)].map(|p| (p, NOTHING));
    assert_pixels(&image, &inside);
    assert_pixels(&image, &outside);

    // 只剩右下角的四分之一在畫面裡
    let transform = Transform { x: -960.0, y: -540.0, ..Default::default() };
    let image = compose(vec![ClipSnapshot { transform, ..red() }]);
    assert_pixels(&image, &[((478, 268), RED), ((482, 100), NOTHING), ((100, 272), NOTHING)]);
    // 完全在外面，或放得很大
    let transform = Transform { x: 5000.0, ..Default::default() };
    assert_pixels(&compose(vec![ClipSnapshot { transform, ..red() }]), &[((959, 270), NOTHING)]);
    let transform = Transform { scale: 40.0, ..Default::default() };
    assert_pixels(&compose(vec![ClipSnapshot { transform, ..red() }]), &[((0, 0), RED), ((959, 539), RED)]);
}

#[test]
fn cropping_keeps_only_the_rectangle_centered_on_the_position() {
    // 保留左半裡面的四分之一：全部是紅色，沒有混進透明的右半
    let crop = Crop { x: 0.25, y: 0.0, width: 0.25, height: 0.5 };
    let image = compose(vec![ClipSnapshot { crop, ..left_half() }]);
    // 大小是 240×270，放在正中央
    let inside = [(362, 137), (597, 137), (362, 402), (597, 402)].map(|p| (p, RED));
    let outside = [(357, 270), (602, 270), (480, 132), (480, 407)].map(|p| (p, NOTHING));
    assert_pixels(&image, &inside);
    assert_pixels(&image, &outside);
}

#[test]
fn mirroring_and_rotating_turn_the_picture() {
    let (left, right, top, bottom) = ((400, 270), (560, 270), (480, 200), (480, 340));
    for (transform, red, clear) in [
        (Transform::default(), left, right),
        (Transform { mirror_x: true, ..Default::default() }, right, left),
        (Transform { mirror_y: true, ..Default::default() }, left, right),
        (Transform { rotation: 90, ..Default::default() }, top, bottom),
        (Transform { rotation: 180, ..Default::default() }, right, left),
        (Transform { rotation: 270, ..Default::default() }, bottom, top),
        // 先鏡像再旋轉
        (Transform { mirror_x: true, rotation: 90, ..Default::default() }, bottom, top),
    ] {
        let image = compose(vec![ClipSnapshot { transform, ..left_half() }]);
        assert_pixels(&image, &[(red, RED), (clear, NOTHING)]);
    }
    // 旋轉後倍率不變：寬 540、高 960，上下超出畫面
    let transform = Transform { rotation: 90, ..Default::default() };
    let image = compose(vec![ClipSnapshot { transform, ..red() }]);
    assert_pixels(&image, &[((213, 0), RED), ((747, 539), RED), ((207, 270), NOTHING), ((753, 270), NOTHING)]);
}

fn mask(shape: MaskShape) -> Mask {
    Mask { shape, x: 0.0, y: 0.0, rotation: 0.0, width: 400.0, height: 400.0, feather: 0.0, roundness: 0.0 }
}

fn masked(mask: Mask) -> RgbaImage {
    compose(vec![ClipSnapshot { mask: Some(mask), ..red() }])
}

#[test]
fn every_mask_shape_shows_only_its_inside() {
    // 輸出是一半大小：形狀的範圍是 (380~580, 170~370)
    for (shape, inside, outside) in [
        (MaskShape::Circle, vec![(383, 270), (480, 173), (412, 202)], vec![(376, 270), (405, 195), (480, 374)]),
        (MaskShape::Rectangle, vec![(382, 172), (577, 367)], vec![(377, 270), (480, 167), (583, 270)]),
        // 上面的尖端、左右兩個尖端和兩隻腳；兩腳之間和兩側是空的
        (
            MaskShape::Star,
            vec![(480, 178), (386, 246), (574, 246), (421, 362), (539, 362), (480, 270)],
            vec![(480, 355), (400, 200), (560, 200), (385, 320)],
        ),
        // 上面兩個圓弧中間凹下去，下面是尖端
        (
            MaskShape::Heart,
            vec![(480, 360), (430, 176), (530, 176), (384, 230), (480, 200)],
            vec![(480, 175), (390, 350), (570, 350), (383, 175)],
        ),
    ] {
        let image = masked(mask(shape));
        assert_pixels(&image, &inside.iter().map(|&p| (p, RED)).collect::<Vec<_>>());
        assert_pixels(&image, &outside.iter().map(|&p| (p, NOTHING)).collect::<Vec<_>>());
    }
}

#[test]
fn a_mask_can_be_moved_stretched_and_rotated_clockwise() {
    let wide = Mask { x: 200.0, y: -100.0, width: 600.0, height: 100.0, ..mask(MaskShape::Rectangle) };
    let image = masked(wide.clone());
    // 中心 (580, 220)，大小 300×50
    assert_pixels(&image, &[((433, 220), RED), ((727, 220), RED), ((580, 192), NOTHING), ((427, 220), NOTHING)]);
    let image = masked(Mask { rotation: 90.0, ..wide.clone() });
    assert_pixels(&image, &[((580, 73), RED), ((580, 367), RED), ((552, 220), NOTHING), ((608, 220), NOTHING)]);
    // 順時針 45 度：從左上到右下
    let image = masked(Mask { rotation: 45.0, ..wide });
    assert_pixels(&image, &[((510, 150), RED), ((650, 290), RED), ((510, 290), NOTHING), ((650, 150), NOTHING)]);
}

#[test]
fn feathering_fades_in_both_directions_from_the_edge() {
    let image = masked(Mask { feather: 50.0, ..mask(MaskShape::Rectangle) });
    // 短邊的一半是 100 像素，所以從邊緣往內外各 50 像素
    let alpha = |x: u32| f64::from(image.pixel(x, 270)[3]) / 255.0;
    for (x, expected) in [(325, 0.0), (355, 0.25), (380, 0.5), (405, 0.75), (435, 1.0)] {
        assert!((alpha(x) - expected).abs() < 0.02, "x = {x} 應該是 {expected}，實際 {}", alpha(x));
    }
    // 顏色不變，只有透明度改變
    let [r, g, b, _] = image.pixel(380, 270);
    assert!(r >= 253 && g <= 2 && b <= 2, "({r},{g},{b})");
}

#[test]
fn full_roundness_turns_a_square_into_a_circle() {
    let image = masked(Mask { roundness: 100.0, ..mask(MaskShape::Rectangle) });
    assert_pixels(&image, &[((383, 270), RED), ((412, 202), RED), ((405, 195), NOTHING)]);
    let image = masked(Mask { roundness: 20.0, ..mask(MaskShape::Rectangle) });
    assert_pixels(&image, &[((382, 172), NOTHING), ((388, 178), RED), ((402, 172), RED)]);
}

#[test]
fn a_mask_follows_its_clip() {
    // 遮罩在片段的左上方
    let mask = Mask { x: -400.0, y: -200.0, width: 200.0, height: 200.0, ..mask(MaskShape::Rectangle) };
    let at = |transform| compose(vec![ClipSnapshot { mask: Some(mask.clone()), transform, ..red() }]);
    let half = Transform { scale: 0.5, ..Default::default() };
    // 縮放一半後：中心離片段中心 (-100, -50)，大小 50×50
    assert_pixels(&at(half), &[((380, 220), RED), ((358, 220), RED), ((352, 220), NOTHING)]);
    assert_pixels(&at(Transform { x: 200.0, ..half }), &[((480, 220), RED), ((380, 220), NOTHING)]);
    assert_pixels(&at(Transform { mirror_x: true, ..half }), &[((580, 220), RED), ((380, 220), NOTHING)]);
    // 順時針 90 度：左上方轉到右上方
    assert_pixels(&at(Transform { rotation: 90, ..half }), &[((530, 170), RED), ((380, 220), NOTHING)]);
    // (0, 0) 是裁切後畫面的中心
    let crop = Crop { x: 0.5, y: 0.5, width: 0.5, height: 0.5 };
    let centered = Mask { x: 0.0, y: 0.0, ..mask.clone() };
    let transform = Transform { x: 480.0, y: 270.0, ..Default::default() };
    let image = compose(vec![ClipSnapshot { mask: Some(centered), crop, transform, ..red() }]);
    assert_pixels(&image, &[((720, 405), RED), ((765, 405), RED), ((775, 405), NOTHING)]);
}

#[test]
fn covered_tracks_show_through_a_mask() {
    let top = ClipSnapshot { mask: Some(mask(MaskShape::Circle)), ..red() };
    let image = compose(vec![top, clip("blue_64x36_2s.mp4")]);
    assert_pixels(&image, &[((480, 270), RED), ((100, 100), BLUE)]);
}

#[test]
fn a_freeze_frame_shows_the_same_moment_all_the_time() {
    // 前 1 秒紅色、後 1 秒藍色
    let frozen = |freeze| {
        let mut compositor = Compositor::new(OUTPUT);
        let clip = ClipSnapshot { freeze: Some(freeze), duration: 3.0, ..clip("red_then_blue_64x36_2s.mp4") };
        compositor.set_timeline(TimelineSnapshot { tracks: vec![TrackSnapshot { clips: vec![clip] }] });
        [0.0, 1.5, 2.9].map(|time| compositor.compose(time).unwrap().pixel(480, 270))
    };
    for (freeze, expected) in [(0.5, RED), (1.5, BLUE)] {
        for actual in frozen(freeze) {
            assert!(actual.iter().zip(expected).all(|(a, e)| a.abs_diff(e) <= 4), "{freeze} 秒：{actual:?}");
        }
    }
}

/// 前 1 秒紅色、後 1 秒藍色，倒著播 0.5～1.7 秒
fn reversed() -> ClipSnapshot {
    ClipSnapshot { reversed: true, source_start: 0.5, duration: 1.2, start: 1.0, ..clip("red_then_blue_64x36_2s.mp4") }
}

fn colors_over_time(compositor: &mut Compositor) -> Vec<&'static str> {
    compositor.set_timeline(TimelineSnapshot { tracks: vec![TrackSnapshot { clips: vec![reversed()] }] });
    let color = |time| match compositor.compose(time).unwrap().pixel(480, 270) {
        [243..=255, _, ..=12, _] => "紅",
        [..=12, _, 243..=255, _] => "藍",
        [0, 0, 0, 255] => "黑",
        other => panic!("{other:?}"),
    };
    // 0.7 秒之後變成紅色
    [1.0, 1.65, 1.75, 2.15].map(color).to_vec()
}

#[test]
fn a_reversed_clip_reads_the_original_backwards() {
    assert_eq!(colors_over_time(&mut Compositor::new(OUTPUT)), ["藍", "藍", "紅", "紅"]);
}

#[test]
fn the_preview_uses_the_reverse_file_and_is_black_without_it() {
    let dir = TempDir::new("compose-reverse");
    let cache = ReverseCache::new(dir.0.clone());
    let mut compositor = Compositor::new(OUTPUT).reversing(Reversing::Cache(cache.clone()));
    assert_eq!(colors_over_time(&mut compositor), ["黑"; 4]);
    // 範圍比片段長時，仍從片段的結尾開始
    let asset = fixture("red_then_blue_64x36_2s.mp4");
    cache.prepare(&asset, 0.2, 2.0, &Default::default(), |_| {}).unwrap();
    assert_eq!(colors_over_time(&mut compositor), ["藍", "藍", "紅", "紅"]);
}

#[test]
fn shrinking_averages_every_pixel() {
    // 寬 1080p 的細節縮到很小時，不會只取到其中幾個像素
    let mut full = Compositor::new(Output { width: 960, height: 540, background: Background::Black });
    let mut small = Compositor::new(Output { width: 96, height: 54, background: Background::Black });
    let average = |compositor: &mut Compositor| {
        let clip = clip("moving_1080p_hevc.mp4");
        compositor.set_timeline(TimelineSnapshot { tracks: vec![TrackSnapshot { clips: vec![clip] }] });
        let image = compositor.compose(0.1).unwrap();
        let sum: u64 = image.data.chunks(4).map(|p| u64::from(p[0]) + u64::from(p[1]) + u64::from(p[2])).sum();
        sum as f64 / f64::from(image.width * image.height * 3)
    };
    let (full, small) = (average(&mut full), average(&mut small));
    assert!((full - small).abs() < 1.0, "平均亮度 {full} 和 {small}");
}

#[test]
fn reads_the_shape_sent_by_the_frontend() {
    let json = r#"{"path":"a.mp4","type":"video","start":0,"sourceStart":0,"duration":3,"freeze":1.5,
        "crop":{"x":0.1,"y":0.2,"width":0.3,"height":0.4},
        "transform":{"x":1,"y":-2,"scale":0.5,"mirrorX":true,"mirrorY":false,"rotation":270},
        "mask":{"shape":"heart","x":3,"y":4,"rotation":5,"width":6,"height":7,"feather":8,"roundness":9}}"#;
    let clip: ClipSnapshot = serde_json::from_str(json).unwrap();
    assert_eq!(clip.freeze, Some(1.5));
    assert_eq!(clip.crop, Crop { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });
    let transform = Transform { x: 1.0, y: -2.0, scale: 0.5, mirror_x: true, mirror_y: false, rotation: 270 };
    assert_eq!(clip.transform, transform);
    let shape = MaskShape::Heart;
    let mask = Mask { shape, x: 3.0, y: 4.0, rotation: 5.0, width: 6.0, height: 7.0, feather: 8.0, roundness: 9.0 };
    assert_eq!(clip.mask, Some(mask));
}
