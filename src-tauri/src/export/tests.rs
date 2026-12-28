use super::encode::{CPU_AV1, CPU_H264, CPU_HEVC, RLE, VideoEncoder};
use super::*;
use crate::audio::{AudioSource, SAMPLE_RATE};
use crate::color::Adjustment;
use crate::compose::{ClipSnapshot, TrackSnapshot};
use crate::image::RgbaImage;
use crate::shape::{Crop, Mask, MaskShape};
use crate::test_support::{TempDir, amplitude, fixture};
use crate::video::VideoSource;
use ffmpeg_next as ffmpeg;
use ffmpeg::{codec, color, media};

fn clip(name: &str, start: f64, duration: f64) -> ClipSnapshot {
    ClipSnapshot {
        path: fixture(name).to_string_lossy().into_owned(),
        start,
        source_start: 0.0,
        duration,
        ..Default::default()
    }
}

/// 一條軌道，匯出成很小的影片
fn request(path: &Path, clips: Vec<ClipSnapshot>) -> ExportRequest {
    ExportRequest {
        path: path.to_owned(),
        snapshot: TimelineSnapshot { tracks: vec![TrackSnapshot { clips }] },
        asset_paths: vec![],
        width: 256,
        height: 144,
        fps: 30,
        video_bit_rate: Some(1_000_000),
        video_codec: VideoCodec::H264,
        container: Container::Mp4,
        audio_codec: AudioCodec::Aac,
    }
}

/// 只用 CPU 編碼，結果才不會因為電腦而不同
fn run(
    request: ExportRequest,
    cancelled: &AtomicBool,
    progress: impl FnMut(f64),
) -> Result<Outcome, String> {
    let encoder = match request.video_codec {
        VideoCodec::H264 => CPU_H264,
        VideoCodec::Hevc => CPU_HEVC,
        VideoCodec::Av1 => CPU_AV1,
        VideoCodec::Rle => RLE,
    };
    run_with(&[encoder], request, cancelled, progress)
}

fn export(request: ExportRequest) -> Result<(), String> {
    run(request, &AtomicBool::new(false), |_| {}).map(|outcome| assert_eq!(outcome, Outcome::Finished))
}

fn export_with(encoders: &[VideoEncoder], request: ExportRequest) -> Result<(), String> {
    run_with(encoders, request, &AtomicBool::new(false), |_| {}).map(|_| ())
}

/// 匯出的影片在 `time` 秒、某個位置（比例）的顏色
fn color_at(path: &Path, time: f64, (x, y): (f64, f64)) -> [u8; 4] {
    let mut source = VideoSource::open(path).unwrap();
    let (w, h) = (source.width(), source.height());
    let image = source.rgba_at(time, w, h).unwrap();
    image.pixel((f64::from(w) * x) as u32, (f64::from(h) * y) as u32)
}

fn assert_color(actual: [u8; 4], expected: [u8; 3]) {
    let close = actual.iter().zip(expected).all(|(a, e)| a.abs_diff(e) <= 6);
    assert!(close, "應該接近 {expected:?}，實際 {actual:?}");
}

/// 匯出的影片裡 [from, to)（秒）的聲音
fn sound(path: &Path, from: f64, to: f64) -> Vec<f32> {
    let samples = |t: f64| (t * f64::from(SAMPLE_RATE)) as usize;
    let mut out = vec![0.0; (samples(to) - samples(from)) * 2];
    AudioSource::open(path).unwrap().expect("應該有聲音").add_to(samples(from) as i64, &mut out).unwrap();
    out
}

fn assert_tone(samples: &[f32], frequency: f64) {
    let a = amplitude(samples, frequency);
    assert!((0.2..0.3).contains(&a), "{frequency} Hz 的振幅應該接近 0.25，實際 {a:.3}");
}

/// 影片檔裡的串流：影片的幀數和 fps，以及兩個解碼器的規格
struct Probe {
    frames: usize,
    fps: f64,
    video: codec::decoder::Video,
    audio: codec::decoder::Audio,
    audio_bit_rate: i64,
    seconds: f64,
}

fn probe(path: &Path) -> Probe {
    let mut input = ffmpeg::format::input(path).unwrap();
    let context = |kind| {
        let stream = input.streams().best(kind).unwrap();
        (stream.index(), stream.avg_frame_rate(), codec::context::Context::from_parameters(stream.parameters()).unwrap())
    };
    let (index, rate, video) = context(media::Type::Video);
    let (_, _, audio) = context(media::Type::Audio);
    // SAFETY: audio 是有效的 AVCodecContext。
    let audio_bit_rate = unsafe { (*audio.as_ptr()).bit_rate };
    let seconds = input.duration() as f64 / f64::from(ffmpeg::ffi::AV_TIME_BASE);
    Probe {
        frames: input.packets().filter(|(s, _)| s.index() == index).count(),
        fps: f64::from(rate),
        video: video.decoder().video().unwrap(),
        audio: audio.decoder().audio().unwrap(),
        audio_bit_rate,
        seconds,
    }
}

const CENTER: (f64, f64) = (0.5, 0.5);
const RED: [u8; 3] = [254, 0, 0];
const BLUE: [u8; 3] = [0, 0, 254];
const BLACK: [u8; 3] = [0, 0, 0];

#[test]
fn exports_the_whole_timeline_with_picture_and_sound() {
    let dir = TempDir::new("export-basic");
    let path = dir.0.join("我的 影片.mp4");
    // 0.5 秒空白、1 秒紅色、0.25 秒空白、1 秒有聲音的影片
    let clips = vec![clip("red_64x36_2s.mp4", 0.5, 1.0), clip("tone_440_64x36_2s.mp4", 1.75, 1.0)];
    export(request(&path, clips)).unwrap();

    assert_color(color_at(&path, 0.2, CENTER), BLACK);
    assert_color(color_at(&path, 1.0, CENTER), RED);
    assert_color(color_at(&path, 1.6, CENTER), BLACK);
    assert!(sound(&path, 0.6, 1.6).iter().all(|s| s.abs() < 0.01), "沒有聲音的部分應該是靜音");
    assert_tone(&sound(&path, 2.0, 2.6), 440.0);

    let probe = probe(&path);
    assert_eq!((probe.video.width(), probe.video.height()), (256, 144));
    assert_eq!((probe.frames, probe.fps), (83, 30.0));
    assert!((probe.seconds - 2.75).abs() < 0.05, "長度 {}", probe.seconds);
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 1, "不應該留下暫存檔");
}

#[test]
fn the_file_describes_its_colors_and_sound() {
    let dir = TempDir::new("export-format");
    let path = dir.0.join("a.mp4");
    export(request(&path, vec![clip("tone_440_64x36_2s.mp4", 0.0, 2.0)])).unwrap();
    let Probe { video, audio, audio_bit_rate, .. } = probe(&path);
    assert_eq!(video.id(), codec::Id::H264);
    assert_eq!(video.format(), ffmpeg::format::Pixel::YUV420P);
    assert_eq!(video.color_space(), color::Space::BT709);
    assert_eq!(video.color_range(), color::Range::MPEG);
    assert_eq!(video.color_primaries(), color::Primaries::BT709);
    assert_eq!(video.color_transfer_characteristic(), color::TransferCharacteristic::BT709);
    assert_eq!((audio.id(), audio.rate(), audio.channels()), (codec::Id::AAC, 48_000, 2));
    assert!((1_000..=200_000).contains(&audio_bit_rate), "位元率 {audio_bit_rate}");
}

#[test]
fn the_picture_matches_the_preview() {
    let dir = TempDir::new("export-match");
    let path = dir.0.join("a.mp4");
    let adjusted = ClipSnapshot {
        color: Some(Adjustment { temperature: 20.0, exposure: -15.0, ..Default::default() }),
        ..clip("orange_bt601_full.mkv", 0.0, 0.5)
    };
    let request = request(&path, vec![adjusted]);
    let mut preview = Compositor::default();
    preview.set_timeline(request.snapshot.clone());
    let [r, g, b, _] = preview.compose(0.2).unwrap().pixel(640, 360);
    export(request).unwrap();
    assert_color(color_at(&path, 0.2, CENTER), [r, g, b]);
}

#[test]
fn frames_change_at_the_same_time_as_the_source() {
    let dir = TempDir::new("export-timing");
    let path = dir.0.join("a.mp4");
    export(request(&path, vec![clip("red_then_blue_64x36_2s.mp4", 0.0, 2.0)])).unwrap();
    assert_color(color_at(&path, 0.95, CENTER), RED);
    assert_color(color_at(&path, 1.05, CENTER), BLUE);
}

#[test]
fn every_resolution_centers_the_picture_with_black_bars() {
    let dir = TempDir::new("export-sizes");
    for (width, height) in [(854, 480), (1280, 720), (1920, 1080), (2560, 1440), (3840, 2160)] {
        let path = dir.0.join(format!("{height}.mp4"));
        // 直式 9:16，接著是 4:3
        let clips = vec![clip("lime_36x64.mp4", 0.0, 0.1), clip("lime_48x36_2s.mp4", 0.1, 0.1)];
        export(ExportRequest { width, height, ..request(&path, clips) }).unwrap();
        let mut source = VideoSource::open(&path).unwrap();
        assert_eq!((source.width(), source.height()), (width, height));

        // 直式的畫面寬度是 9/16 × 高，佔整個寬度的 31.6%；4:3 佔 75%
        for (time, inside, outside) in [(0.05, [0.36, 0.64], [0.32, 0.68]), (0.15, [0.14, 0.86], [0.11, 0.89])] {
            let image = source.rgba_at(time, width, height).unwrap();
            let is_black = |x: f64, y: f64| {
                let pixel = image.pixel((f64::from(width) * x) as u32, (f64::from(height) * y) as u32);
                pixel[..3].iter().all(|c| *c < 20)
            };
            for y in [0.02, 0.5, 0.98] {
                assert!(inside.iter().all(|x| !is_black(*x, y)), "{height}p {time} 秒的畫面太窄");
                assert!(outside.iter().all(|x| is_black(*x, y)), "{height}p {time} 秒的畫面太寬");
            }
        }
    }
}

#[test]
fn picture_and_sound_stay_in_sync_at_every_fps() {
    let dir = TempDir::new("export-fps");
    for fps in [24, 25, 30, 50, 60] {
        let path = dir.0.join(format!("{fps}.mp4"));
        // 1 秒時畫面變成藍色，1.5 秒時開始有聲音
        let clips = vec![
            clip("red_then_blue_64x36_2s.mp4", 0.0, 1.5),
            clip("tone_440_64x36_2s.mp4", 1.5, 1.5),
        ];
        export(ExportRequest { fps, ..request(&path, clips) }).unwrap();
        let probe = probe(&path);
        assert_eq!((probe.frames, probe.fps), (3 * fps as usize, f64::from(fps)));
        assert!((probe.seconds - 3.0).abs() < 0.03, "{fps} fps 的長度是 {}", probe.seconds);
        let frame = 1.0 / f64::from(fps);
        assert_color(color_at(&path, 1.0 - frame, CENTER), RED);
        assert_color(color_at(&path, 1.0 + frame, CENTER), BLUE);
        assert!(sound(&path, 1.0, 1.45).iter().all(|s| s.abs() < 0.01), "{fps} fps 的聲音太早");
        assert_tone(&sound(&path, 1.55, 2.0), 440.0);
        assert_tone(&sound(&path, 2.5, 2.95), 440.0);
    }
}

#[test]
fn every_compatible_combination_can_be_exported() {
    use {AudioCodec::*, Container::*, VideoCodec::*};
    let dir = TempDir::new("export-combinations");
    let combinations = [(H264, Mp4), (H264, Mov), (Hevc, Mp4), (Hevc, Mov), (Av1, Mp4), (Rle, Mov)]
        .into_iter()
        .flat_map(|(video, container)| [Aac, Mp3, Wav, Flac].map(|audio| (video, container, audio)))
        .filter(|(_, container, audio)| (*container, *audio) != (Mov, Flac));
    for (video_codec, container, audio_codec) in combinations {
        let id = match audio_codec {
            Aac => codec::Id::AAC,
            Mp3 => codec::Id::MP3,
            Wav => codec::Id::PCM_S16LE,
            Flac => codec::Id::FLAC,
        };
        let name = format!("{video_codec:?} {container:?} {audio_codec:?}");
        let path = dir.0.join(format!("{name}.video"));
        // 0.5 秒時開始有聲音
        let clips = vec![clip("tone_440_64x36_2s.mp4", 0.5, 2.0)];
        export(ExportRequest { video_codec, container, audio_codec, ..request(&path, clips) }).unwrap();

        let format = ffmpeg::format::input(&path).unwrap();
        assert_eq!(format.metadata().get("major_brand"), Some(if container == Container::Mov { "qt  " } else { "isom" }));
        let probe = probe(&path);
        assert_eq!((probe.audio.id(), probe.audio.rate(), probe.audio.channels()), (id, 48_000, 2), "{name}");
        assert!((probe.seconds - 2.5).abs() < 0.05, "{name} 的長度是 {}", probe.seconds);
        match audio_codec {
            AudioCodec::Wav | AudioCodec::Flac => {
                // SAFETY: audio 是有效的 AVCodecContext。
                let bits = unsafe { (*probe.audio.as_ptr()).bits_per_raw_sample.max((*probe.audio.as_ptr()).bits_per_coded_sample) };
                assert_eq!(bits, 16, "{name}");
            }
            // 內容很單純時，aac 的實際位元率會比設定的低
            AudioCodec::Mp3 => assert_eq!(probe.audio_bit_rate, 192_000, "{name}"),
            AudioCodec::Aac => assert!(probe.audio_bit_rate <= 200_000, "{name}"),
        }
        assert!(sound(&path, 0.0, 0.45).iter().all(|s| s.abs() < 0.01), "{name} 的聲音太早");
        assert_tone(&sound(&path, 0.55, 1.0), 440.0);
        assert_tone(&sound(&path, 2.0, 2.45), 440.0);
        assert_color(color_at(&path, 0.2, CENTER), BLACK);
    }
}

/// 檢查 HEVC 和 AV1 的輸出：畫面、尺寸、時間、8-bit 和 BT.709 的標示
fn check_codec(encoders: &[VideoEncoder], video_codec: VideoCodec, id: codec::Id) {
    let dir = TempDir::new(&format!("export-{id:?}-{}", encoders.len()));
    // 480p 的寬度 854 不是 8 的倍數
    for (container, width, height) in [(Container::Mp4, 854, 480), (Container::Mov, 1280, 720)] {
        if video_codec == VideoCodec::Av1 && container == Container::Mov {
            continue;
        }
        let path = dir.0.join(format!("{height}.video"));
        let clips = vec![clip("red_then_blue_64x36_2s.mp4", 0.0, 2.0)];
        let request = ExportRequest { video_codec, container, width, height, ..request(&path, clips) };
        export_with(encoders, request).unwrap();

        assert_color(color_at(&path, 0.0, CENTER), RED);
        assert_color(color_at(&path, 0.95, CENTER), RED);
        assert_color(color_at(&path, 1.05, CENTER), BLUE);
        assert_color(color_at(&path, 1.95, (0.999, 0.999)), BLUE);
        let Probe { video, frames, .. } = probe(&path);
        assert_eq!((video.id(), frames), (id, 60));
        assert_eq!((video.width(), video.height()), (width, height));
        assert_eq!(video.format(), ffmpeg::format::Pixel::YUV420P);
        assert_eq!(video.color_space(), color::Space::BT709);
        assert_eq!(video.color_range(), color::Range::MPEG);
        assert_eq!(video.color_primaries(), color::Primaries::BT709);
        assert_eq!(video.color_transfer_characteristic(), color::TransferCharacteristic::BT709);
        if video_codec == VideoCodec::Hevc {
            // Apple 的播放器只認得 hvc1
            // SAFETY: video 是有效的 AVCodecContext。
            let tag = unsafe { (*video.as_ptr()).codec_tag };
            assert_eq!(tag.to_le_bytes(), *b"hvc1");
        }
    }
}

#[test]
fn hevc_can_be_encoded_by_the_cpu() {
    check_codec(&[CPU_HEVC], VideoCodec::Hevc, codec::Id::HEVC);
}

#[test]
fn av1_can_be_encoded_by_the_cpu() {
    check_codec(&[CPU_AV1], VideoCodec::Av1, codec::Id::AV1);
}

/// 需要 NVIDIA 顯示卡：`cargo test nvenc -- --ignored`
#[test]
#[ignore = "需要 NVIDIA 顯示卡"]
fn nvenc_can_encode_every_codec() {
    for (video_codec, id) in
        [(VideoCodec::H264, codec::Id::H264), (VideoCodec::Hevc, codec::Id::HEVC), (VideoCodec::Av1, codec::Id::AV1)]
    {
        let nvenc = video_encoders(video_codec)[0];
        check_codec(&[nvenc], video_codec, id);
    }
}

#[test]
fn uses_the_first_encoder_that_starts() {
    let dir = TempDir::new("export-fallback");
    let path = dir.0.join("a.mp4");
    let missing = VideoEncoder { name: "沒有這個編碼器", ..CPU_H264 };
    // libopenh264 不支援 NV12，所以無法啟動
    let broken = VideoEncoder { format: ffmpeg::format::Pixel::NV12, ..CPU_H264 };
    let clips = || vec![clip("red_64x36_2s.mp4", 0.0, 0.2)];
    export_with(&[missing, broken, CPU_H264], request(&path, clips())).unwrap();
    assert_color(color_at(&path, 0.1, CENTER), RED);

    std::fs::remove_file(&path).unwrap();
    let error = export_with(&[missing, broken], request(&path, clips())).unwrap_err();
    assert!(error.contains("沒有這個編碼器") && error.contains("libopenh264"), "{error}");
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 0);
}

#[test]
fn hardware_encoders_are_tried_before_the_cpu() {
    let names = |codec| video_encoders(codec).iter().map(|e| e.name).collect::<Vec<_>>();
    assert_eq!(names(VideoCodec::H264), ["h264_nvenc", "h264_qsv", "h264_amf", "libopenh264"]);
    assert_eq!(names(VideoCodec::Hevc), ["hevc_nvenc", "hevc_qsv", "hevc_amf", "libkvazaar"]);
    assert_eq!(names(VideoCodec::Av1), ["av1_nvenc", "av1_qsv", "av1_amf", "libsvtav1"]);
    assert_eq!(names(VideoCodec::Rle), ["qtrle"], "RLE 不使用硬體編碼器");
}

/// 直接解碼 RLE 影片，不經過任何轉換，得到每一幀的 RGBA
fn decode_argb(path: &Path) -> Vec<RgbaImage> {
    let mut input = ffmpeg::format::input(path).unwrap();
    let mut decoder = probe(path).video;
    let mut images = Vec::new();
    for (stream, packet) in input.packets() {
        if stream.parameters().medium() != media::Type::Video {
            continue;
        }
        decoder.send_packet(&packet).unwrap();
        let mut frame = ffmpeg::frame::Video::empty();
        while decoder.receive_frame(&mut frame).is_ok() {
            let row_bytes = frame.width() as usize * 4;
            let rows = frame.data(0).chunks(frame.stride(0)).take(frame.height() as usize);
            let data = rows.flat_map(|r| r[..row_bytes].chunks(4)).flat_map(|p| [p[1], p[2], p[3], p[0]]).collect();
            images.push(RgbaImage { width: frame.width(), height: frame.height(), data });
        }
    }
    images
}

#[test]
fn rle_is_transparent_outside_the_crop_and_the_mask() {
    let dir = TempDir::new("export-rle-mask");
    let path = dir.0.join("a.mov");
    let export_rle = |changes: ClipSnapshot| {
        let clip = ClipSnapshot { path: clip("red_64x36_2s.mp4", 0.0, 0.1).path, duration: 0.1, ..changes };
        let snapshot = TimelineSnapshot { tracks: vec![TrackSnapshot { clips: vec![clip] }] };
        export(ExportRequest {
            video_codec: VideoCodec::Rle,
            container: Container::Mov,
            video_bit_rate: None,
            snapshot,
            ..request(&path, vec![])
        })
        .unwrap();
        decode_argb(&path).remove(0)
    };
    let mask =
        Mask { shape: MaskShape::Circle, x: 0.0, y: 0.0, rotation: 0.0, width: 800.0, height: 800.0, feather: 0.0, roundness: 0.0 };
    let masked = export_rle(ClipSnapshot { mask: Some(mask), ..Default::default() });
    // 圓形的半徑是 256×144 裡的 53
    let alpha = [(128, 72), (170, 72), (190, 72), (2, 2)].map(|(x, y)| masked.pixel(x, y)[3]);
    assert_eq!(alpha, [255, 255, 0, 0]);
    // 只留下左半，放在畫面的正中央
    let crop = Crop { x: 0.0, y: 0.0, width: 0.5, height: 1.0 };
    let cropped = export_rle(ClipSnapshot { crop, ..Default::default() });
    let alpha = [60, 70, 185, 196].map(|x| cropped.pixel(x, 72)[3]);
    assert_eq!(alpha, [0, 255, 255, 0]);
}

#[test]
fn rle_is_lossless_and_keeps_transparency() {
    let dir = TempDir::new("export-rle");
    let path = dir.0.join("a.mov");
    let adjusted = Adjustment { exposure: -30.0, contrast: 20.0, ..Default::default() };
    let missing = ClipSnapshot { path: String::new(), ..clip("", 1.0, 0.5) };
    // 只在 1.75 秒之前有畫面
    let bottom = vec![clip("blue_64x36_2s.mp4", 0.9, 0.85)];
    let top = vec![
        // 0~0.5 秒空白
        clip("lime_48x36_2s.mp4", 0.5, 0.5),
        missing,
        clip("half_transparent.mov", 1.5, 0.25),
        ClipSnapshot { color: Some(adjusted), ..clip("half_transparent.mov", 1.75, 0.25) },
    ];
    let request = ExportRequest {
        video_codec: VideoCodec::Rle,
        container: Container::Mov,
        video_bit_rate: None,
        snapshot: TimelineSnapshot { tracks: vec![TrackSnapshot { clips: top }, TrackSnapshot { clips: bottom }] },
        ..request(&path, vec![])
    };
    let mut expected = Compositor::new(Output { width: 256, height: 144, background: Background::Transparent });
    expected.set_timeline(request.snapshot.clone());
    export(request).unwrap();

    let frames = decode_argb(&path);
    assert_eq!(frames.len(), 60);
    let at = |time: f64| &frames[(time * 30.0).round() as usize];
    let alpha = |time, x| at(time).pixel(x, 72)[3];
    assert_eq!(alpha(0.2, 128), 0, "空白應該是透明的");
    // 4:3 的畫面寬 192，左右各補 32
    assert_eq!((alpha(0.7, 16), alpha(0.7, 128), alpha(0.7, 240)), (0, 255, 0), "補邊應該是透明的");
    assert_eq!(at(1.2).pixel(128, 72), [0, 0, 0, 255], "遺失的素材是黑屏");
    // 補邊和素材右半的透明部分，下面有軌道時露出它的畫面，沒有時是透明的
    for (time, x) in [(0.95, 16), (1.6, 200)] {
        let [r, g, b, a] = at(time).pixel(x, 72);
        assert!(r <= 2 && g <= 2 && b >= 253 && a == 255, "{time} 秒應該是藍色，實際 ({r},{g},{b},{a})");
    }
    assert_eq!((alpha(1.85, 64), alpha(1.85, 200)), (255, 0));
    for time in [0.7_f64, 0.95, 1.6, 1.85] {
        let time = (time * 30.0).round() / 30.0;
        assert!(at(time).data == expected.compose(time).unwrap().data, "{time} 秒應該和合成的畫面完全相同");
    }

    let Probe { video, .. } = probe(&path);
    assert_eq!((video.id(), video.format()), (codec::Id::QTRLE, ffmpeg::format::Pixel::ARGB));
}

#[test]
fn a_missing_asset_is_black_and_silent() {
    let dir = TempDir::new("export-missing");
    let path = dir.0.join("a.mp4");
    let missing = ClipSnapshot { path: String::new(), ..clip("red_64x36_2s.mp4", 0.0, 0.5) };
    export(request(&path, vec![missing, clip("blue_64x36_2s.mp4", 0.5, 0.5)])).unwrap();
    assert_color(color_at(&path, 0.2, CENTER), BLACK);
    assert_color(color_at(&path, 0.8, CENTER), BLUE);
}

#[test]
fn progress_only_goes_forward_and_ends_at_one() {
    let dir = TempDir::new("export-progress");
    let mut reported = Vec::new();
    let request = request(&dir.0.join("a.mp4"), vec![clip("red_64x36_2s.mp4", 0.0, 1.0)]);
    run(request, &AtomicBool::new(false), |p| reported.push(p)).unwrap();
    assert!(reported.is_sorted());
    assert!((reported[14] - 0.5).abs() < 1e-6, "第 15 幀是一半，實際 {}", reported[14]);
    assert_eq!(reported.last(), Some(&1.0));
}

#[test]
fn an_existing_file_is_replaced_only_on_success() {
    let dir = TempDir::new("export-replace");
    let path = dir.file("a.mp4", "原本的檔案");
    let clips = || vec![clip("red_64x36_2s.mp4", 0.0, 0.5)];
    // 編碼器不支援這個尺寸，無法開始
    let failed = export(ExportRequest { width: 0, ..request(&path, clips()) });
    assert!(failed.is_err());
    assert_eq!(std::fs::read(&path).unwrap(), "原本的檔案".as_bytes());
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 1, "不應該留下暫存檔");

    export(request(&path, clips())).unwrap();
    assert_color(color_at(&path, 0.2, CENTER), RED);
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 1);
}

#[test]
fn failing_halfway_keeps_the_existing_file() {
    let dir = TempDir::new("export-halfway");
    let path = dir.file("a.mp4", "原本的檔案");
    // 匯出到一半時，目標變成無法取代的資料夾
    let target = path.clone();
    let result = run(request(&path, vec![clip("red_64x36_2s.mp4", 0.0, 0.5)]), &AtomicBool::new(false), |p| {
        if p == 1.0 {
            std::fs::remove_file(&target).unwrap();
            std::fs::create_dir(&target).unwrap();
        }
    });
    assert!(result.is_err());
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 1, "不應該留下暫存檔");
}

#[test]
fn a_reversed_clip_is_exported_backwards() {
    let dir = TempDir::new("export-reversed");
    let path = dir.0.join("a.mp4");
    let part = |name| ClipSnapshot { reversed: true, source_start: 0.5, ..clip(name, 0.0, 1.0) };
    export(request(&path, vec![part("red_then_blue_64x36_2s.mp4")])).unwrap();
    // 素材的 1.5 秒往前到 0.5 秒，1 秒之後是藍色
    for (time, expected) in [(0.0, BLUE), (0.4, BLUE), (0.6, RED), (0.95, RED)] {
        assert_color(color_at(&path, time, CENTER), expected);
    }
    export(request(&path, vec![part("tone_440_then_880_64x36_2s.mp4")])).unwrap();
    assert_tone(&sound(&path, 0.1, 0.4), 880.0);
    assert_tone(&sound(&path, 0.6, 0.9), 440.0);
}

#[test]
fn cancelling_leaves_no_files_and_keeps_the_existing_one() {
    let dir = TempDir::new("export-cancel");
    let path = dir.file("a.mp4", "原本的檔案");
    let clips = || vec![clip("tone_440_64x36_2s.mp4", 0.0, 1.0)];
    // 在開始之前、第一幀、中間和最後一幀之後取消
    for cancel_at in [-1.0, 0.0, 0.5, 1.0] {
        let cancelled = AtomicBool::new(cancel_at < 0.0);
        let mut last = 0.0;
        let outcome = run(request(&path, clips()), &cancelled, |p| {
            last = p;
            if p >= cancel_at {
                cancelled.store(true, Ordering::Relaxed);
            }
        });
        assert_eq!(outcome, Ok(Outcome::Cancelled));
        assert!(last <= cancel_at.max(0.0) + 0.05, "{cancel_at} 時取消，卻繼續到 {last}");
        assert_eq!(std::fs::read(&path).unwrap(), "原本的檔案".as_bytes());
        assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 1, "不應該留下暫存檔");
    }
    // 取消後可以馬上再匯出一次
    export(request(&path, clips())).unwrap();
    assert_tone(&sound(&path, 0.3, 0.8), 440.0);
}

#[test]
fn other_temporary_files_are_not_touched() {
    let dir = TempDir::new("export-temp-name");
    let mine = dir.file("a.mp4.0.tmp", "使用者的檔案");
    export(request(&dir.0.join("a.mp4"), vec![clip("red_64x36_2s.mp4", 0.0, 0.2)])).unwrap();
    assert_eq!(std::fs::read(&mine).unwrap(), "使用者的檔案".as_bytes());
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 2);
}

#[test]
fn never_replaces_an_asset_of_the_project() {
    let dir = TempDir::new("export-asset");
    let asset = dir.0.join("素材.mp4");
    std::fs::copy(fixture("red_64x36_2s.mp4"), &asset).unwrap();
    let original = std::fs::read(&asset).unwrap();
    // 同一個檔案的不同寫法
    for path in [asset.clone(), dir.0.join("素材.MP4"), dir.0.join("子資料夾").join("..").join("素材.mp4")] {
        std::fs::create_dir_all(dir.0.join("子資料夾")).unwrap();
        let request = request(&path, vec![clip("red_64x36_2s.mp4", 0.0, 0.2)]);
        let error = export(ExportRequest { asset_paths: vec![asset.clone()], ..request }).unwrap_err();
        assert!(error.contains("素材"), "{error}");
    }
    assert_eq!(std::fs::read(&asset).unwrap(), original);
}

#[test]
fn an_unwritable_folder_or_an_empty_timeline_is_an_error() {
    let dir = TempDir::new("export-errors");
    let clips = vec![clip("red_64x36_2s.mp4", 0.0, 0.2)];
    assert!(export(request(&dir.0.join("沒有這個資料夾").join("a.mp4"), clips)).is_err());
    assert!(export(request(&dir.0.join("a.mp4"), vec![])).is_err());
    assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 0);
}
