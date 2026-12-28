//! 依前端傳來的編輯區快照，混合某段時間裡所有軌道的聲音（ADR 0003）。

use crate::audio::{AudioSource, CHANNELS, SAMPLE_RATE};
use crate::compose::TimelineSnapshot;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::path::Path;

/// 軌道編號和素材路徑。每條軌道用自己的解碼器：同一個素材同時出現在兩條軌道時，
/// 共用解碼器會在兩個位置之間不斷來回 seek。
type SourceKey = (usize, String);

#[derive(Default)]
pub struct AudioMixer {
    snapshot: TimelineSnapshot,
    /// 解碼器快取；沒有聲音的素材是 None
    sources: HashMap<SourceKey, Option<AudioSource>>,
}

fn to_samples(seconds: f64) -> i64 {
    (seconds * f64::from(SAMPLE_RATE)).round() as i64
}

impl AudioMixer {
    /// 換成新的快照，只留下有聲音的片段。不再使用的解碼器也一起釋放。
    pub fn set_timeline(&mut self, mut snapshot: TimelineSnapshot) {
        for track in &mut snapshot.tracks {
            track.clips.retain(|c| !c.audio_detached);
        }
        let used: HashSet<(usize, &str)> = snapshot
            .tracks
            .iter()
            .enumerate()
            .flat_map(|(i, t)| t.clips.iter().map(move |c| (i, c.path.as_str())))
            .collect();
        self.sources.retain(|(track, path), _| used.contains(&(*track, path.as_str())));
        self.snapshot = snapshot;
    }

    /// 從 `start`（取樣點）開始的 `frames` 個取樣點，所有軌道混在一起，交錯的雙聲道。
    /// 空白和沒有聲音的素材是靜音，超過最大音量時限制在最大值。
    pub fn mix(&mut self, start: i64, frames: usize) -> Vec<f32> {
        let mut out = vec![0.0; frames * CHANNELS];
        let end = start + frames as i64;
        for (index, track) in self.snapshot.tracks.iter().enumerate() {
            for clip in &track.clips {
                let from = to_samples(clip.start).max(start);
                let to = to_samples(clip.start + clip.duration).min(end);
                if from >= to {
                    continue;
                }
                let source = match self.sources.entry((index, clip.path.clone())) {
                    Entry::Occupied(e) => e.into_mut(),
                    Entry::Vacant(e) => match AudioSource::open(Path::new(&clip.path)) {
                        Ok(source) => e.insert(source),
                        Err(message) => {
                            // 遺失的素材是靜音。不記住失敗，檔案放回來後就恢復正常
                            eprintln!("{message}");
                            continue;
                        }
                    },
                };
                let Some(source) = source else { continue };
                // 用「素材起點 - 軌道起點」換算，分割後的兩半才會落在完全相同的取樣點上
                let offset = to_samples(clip.source_start - clip.start);
                let range = (from - start) as usize * CHANNELS..(to - start) as usize * CHANNELS;
                if let Err(e) = source.add_to(from + offset, &mut out[range]) {
                    // 一個片段的聲音有問題時當成靜音，不影響其他片段
                    eprintln!("{}：{e}", clip.path);
                }
            }
        }
        for sample in &mut out {
            *sample = sample.clamp(-1.0, 1.0);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compose::{ClipKind, ClipSnapshot, TrackSnapshot};
    use crate::test_support::{TempDir, fixture};

    const TONE_440: &str = "tone_440_64x36_2s.mp4";
    const TONE_880: &str = "tone_880_64x36_2s.mp4";
    /// 前 1 秒 440 Hz、後 1 秒 880 Hz
    const TONE_440_THEN_880: &str = "tone_440_then_880_64x36_2s.mp4";
    const LOUD_440: &str = "loud_440_64x36_2s.mp4";
    const SILENT_VIDEO: &str = "red_64x36_2s.mp4";

    fn clip(name: &str, start: f64, source_start: f64, duration: f64) -> ClipSnapshot {
        ClipSnapshot {
            kind: ClipKind::Video,
            audio_detached: false,
            path: fixture(name).to_string_lossy().into_owned(),
            start,
            source_start,
            duration,
            color: None,
        }
    }

    fn mixer(tracks: Vec<Vec<ClipSnapshot>>) -> AudioMixer {
        let mut mixer = AudioMixer::default();
        mixer.set_timeline(TimelineSnapshot {
            tracks: tracks.into_iter().map(|clips| TrackSnapshot { clips }).collect(),
        });
        mixer
    }

    /// 混合時間範圍 [from, to)（秒）
    fn mix(mixer: &mut AudioMixer, from: f64, to: f64) -> Vec<f32> {
        mixer.mix((from * 48_000.0) as i64, ((to - from) * 48_000.0) as usize)
    }

    /// 左聲道裡某個頻率的振幅
    fn amplitude(samples: &[f32], frequency: f64) -> f64 {
        let n = samples.len() / 2;
        let (mut re, mut im) = (0.0, 0.0);
        for (i, frame) in samples.chunks(2).enumerate() {
            let phase = std::f64::consts::TAU * frequency * i as f64 / 48_000.0;
            re += f64::from(frame[0]) * phase.cos();
            im += f64::from(frame[0]) * phase.sin();
        }
        2.0 * re.hypot(im) / n as f64
    }

    /// 測試影片的音量是 0.25
    fn assert_audible(samples: &[f32], frequency: f64) {
        let a = amplitude(samples, frequency);
        assert!((0.2..0.3).contains(&a), "{frequency} Hz 的振幅應該接近 0.25，實際 {a:.3}");
    }

    fn assert_absent(samples: &[f32], frequency: f64) {
        let a = amplitude(samples, frequency);
        assert!(a < 0.02, "不應該聽到 {frequency} Hz，實際振幅 {a:.3}");
    }

    fn assert_silent(samples: &[f32]) {
        let peak = samples.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
        assert!(peak == 0.0, "應該是靜音，實際最大值 {peak}");
    }

    #[test]
    fn mixes_every_track_including_covered_clips() {
        let mut mixer = mixer(vec![
            vec![clip(TONE_440, 0.0, 0.0, 2.0)],
            vec![clip(TONE_880, 0.0, 0.0, 2.0)],
        ]);
        let out = mix(&mut mixer, 0.5, 1.0);
        assert_audible(&out, 440.0);
        assert_audible(&out, 880.0);
    }

    #[test]
    fn both_channels_are_heard_for_a_mono_source() {
        let out = mix(&mut mixer(vec![vec![clip(TONE_440, 0.0, 0.0, 2.0)]]), 0.5, 1.0);
        assert!(out.chunks(2).all(|f| f[0] == f[1]));
    }

    #[test]
    fn gaps_are_silent() {
        let mut mixer = mixer(vec![vec![clip(TONE_440, 1.0, 0.0, 1.0), clip(TONE_880, 3.0, 0.0, 1.0)]]);
        assert_silent(&mix(&mut mixer, 0.0, 1.0));
        assert_audible(&mix(&mut mixer, 1.2, 1.8), 440.0);
        assert_silent(&mix(&mut mixer, 2.0, 3.0));
        assert_audible(&mix(&mut mixer, 3.2, 3.8), 880.0);
        assert_silent(&mix(&mut mixer, 4.0, 5.0));
    }

    #[test]
    fn assets_without_audio_are_silent_and_do_not_affect_other_tracks() {
        assert_silent(&mix(&mut mixer(vec![vec![clip(SILENT_VIDEO, 0.0, 0.0, 2.0)]]), 0.0, 2.0));

        let mut mixer = mixer(vec![
            vec![clip(SILENT_VIDEO, 0.0, 0.0, 2.0)],
            vec![clip(TONE_440, 0.0, 0.0, 2.0)],
        ]);
        assert_audible(&mix(&mut mixer, 0.5, 1.0), 440.0);
    }

    #[test]
    fn detached_audio_is_heard_only_from_the_audio_clip() {
        let detached = ClipSnapshot { audio_detached: true, ..clip(TONE_440, 0.0, 0.0, 2.0) };
        assert_silent(&mix(&mut mixer(vec![vec![detached.clone()]]), 0.0, 2.0));

        let audio = ClipSnapshot { kind: ClipKind::Audio, ..clip(TONE_440, 0.0, 0.0, 2.0) };
        assert_audible(&mix(&mut mixer(vec![vec![detached], vec![audio]]), 0.5, 1.0), 440.0);
    }

    #[test]
    fn a_missing_file_is_silent_and_does_not_affect_other_tracks() {
        let mut mixer = mixer(vec![
            vec![clip("does_not_exist.mp4", 0.0, 0.0, 2.0)],
            vec![clip(TONE_440, 0.0, 0.0, 2.0)],
        ]);
        assert_audible(&mix(&mut mixer, 0.5, 1.0), 440.0);
    }

    #[test]
    fn a_missing_asset_is_silent_until_the_file_is_back() {
        let dir = TempDir::new("mix-missing");
        let path = dir.0.join("a.mp4");
        let missing = ClipSnapshot { path: path.to_string_lossy().into_owned(), ..clip(TONE_440, 0.0, 0.0, 2.0) };
        let mut mixer = mixer(vec![vec![missing]]);
        assert_silent(&mix(&mut mixer, 0.5, 1.0));

        std::fs::copy(fixture(TONE_440), &path).unwrap();
        assert_audible(&mix(&mut mixer, 0.5, 1.0), 440.0);
    }

    #[test]
    fn clips_play_their_own_part_of_the_asset() {
        // 先放素材的後半，再放前半
        let mut mixer = mixer(vec![vec![
            clip(TONE_440_THEN_880, 0.0, 1.0, 1.0),
            clip(TONE_440_THEN_880, 1.0, 0.0, 1.0),
        ]]);
        let first = mix(&mut mixer, 0.1, 0.9);
        assert_audible(&first, 880.0);
        assert_absent(&first, 440.0);
        let second = mix(&mut mixer, 1.1, 1.9);
        assert_audible(&second, 440.0);
        assert_absent(&second, 880.0);
    }

    #[test]
    fn a_split_clip_sounds_the_same_as_the_whole_clip() {
        let at = 0.7342;
        let whole = mix(&mut mixer(vec![vec![clip(TONE_440, 0.3, 0.0, 2.0)]]), 0.0, 2.0);
        let split = mix(
            &mut mixer(vec![vec![
                clip(TONE_440, 0.3, 0.0, at),
                clip(TONE_440, 0.3 + at, at, 2.0 - at),
            ]]),
            0.0,
            2.0,
        );
        assert!(whole == split, "分割前後的聲音應該完全相同");
    }

    #[test]
    fn consecutive_chunks_join_without_a_seam() {
        let clips = || vec![vec![clip(TONE_440, 0.0, 0.0, 2.0)]];
        let whole = mix(&mut mixer(clips()), 0.0, 2.0);
        let mut chunked = mixer(clips());
        let joined: Vec<f32> = (0..8).flat_map(|i| chunked.mix(i * 12_000, 12_000)).collect();
        assert!(whole == joined);
    }

    #[test]
    fn jumping_backwards_gives_the_same_audio() {
        let mut mixer = mixer(vec![vec![clip(TONE_440, 0.0, 0.0, 2.0)]]);
        let first = mix(&mut mixer, 1.0, 1.5);
        mix(&mut mixer, 1.5, 2.0);
        let again = mix(&mut mixer, 1.0, 1.5);
        let difference = first.iter().zip(&again).fold(0.0_f32, |m, (a, b)| m.max((a - b).abs()));
        assert!(difference < 0.01, "跳回同一個位置的聲音差了 {difference}");
    }

    #[test]
    fn loud_mixes_are_limited_to_full_volume() {
        // 兩個振幅 0.8 的相同聲音相加是 1.6
        let mut mixer = mixer(vec![
            vec![clip(LOUD_440, 0.0, 0.0, 2.0)],
            vec![clip(LOUD_440, 0.0, 0.0, 2.0)],
        ]);
        let out = mix(&mut mixer, 0.5, 1.0);
        let peak = out.iter().fold(0.0_f32, |m, s| m.max(s.abs()));
        assert_eq!(peak, 1.0);
    }
}
