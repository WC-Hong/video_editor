//! 預覽：合成時間游標所在的畫面，直接顯示在視窗上。跟不上時降低播放的清晰度。

use crate::compose::{Compositor, Output, Reversing, TimelineSnapshot};
use crate::display::{Area, Display};
use crate::reverse::ReverseCache;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HWND;

/// 播放時一幀有多少時間
const FRAME_TIME: Duration = Duration::from_nanos(1_000_000_000 / 30);
/// 播放時依序降低的清晰度（寬和高的倍率）
const LEVELS: [f32; 4] = [1.0, 0.75, 0.5, 0.35];
/// 來不及的幀比來得及的多這麼多時，就降低清晰度
const TOO_SLOW: u32 = 10;

pub struct Preview {
    compositor: Compositor,
    display: Option<Display>,
    quality: Quality,
}

impl Preview {
    pub fn new(reverse_cache: ReverseCache) -> Self {
        let compositor = Compositor::new(Output::PREVIEW).reversing(Reversing::Cache(reverse_cache));
        Self { compositor, display: None, quality: Quality::default() }
    }

    pub fn set_timeline(&mut self, snapshot: TimelineSnapshot) {
        self.compositor.set_timeline(snapshot);
    }

    /// 合成 `time`（秒）的畫面，顯示在視窗的 `area`。
    pub fn show(&mut self, window: HWND, area: Area, time: f64, playing: bool) -> Result<(), String> {
        if area.width == 0 || area.height == 0 {
            return Ok(());
        }
        let started = Instant::now();
        let scale = self.quality.scale(playing);
        let scaled = |size: u32| ((size as f32 * scale).round() as u32).max(1);
        self.compositor.set_size(scaled(area.width), scaled(area.height));
        let result = self.draw(window, area, time);
        // 顯示卡不能用了的時候重新建立一次，例如更新驅動程式
        if result.is_err() && self.compositor.is_lost() {
            self.display = None;
            return self.draw(window, area, time);
        }
        self.quality.record(playing, started.elapsed());
        if playing {
            self.compositor.prepare_ahead(time);
        }
        result
    }

    fn draw(&mut self, window: HWND, area: Area, time: f64) -> Result<(), String> {
        if self.compositor.is_lost() {
            self.display = None;
        }
        let gpu = self.compositor.render(time)?;
        if self.display.is_none() {
            self.display = Some(Display::new(gpu, window, area)?);
        }
        self.display.as_mut().unwrap().show(gpu, area)
    }
}

/// 播放時的清晰度。跟不上時逐步降低，暫停時恢復。
#[derive(Default)]
struct Quality {
    level: usize,
    slow: u32,
}

impl Quality {
    fn scale(&mut self, playing: bool) -> f32 {
        if !playing {
            *self = Self::default();
        }
        LEVELS[self.level]
    }

    fn record(&mut self, playing: bool, elapsed: Duration) {
        if !playing {
            return;
        }
        self.slow = if elapsed > FRAME_TIME { self.slow + 1 } else { self.slow.saturating_sub(1) };
        if self.slow >= TOO_SLOW {
            self.level = (self.level + 1).min(LEVELS.len() - 1);
            self.slow = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn play(quality: &mut Quality, frames: u32, milliseconds: u64) -> f32 {
        for _ in 0..frames {
            quality.record(true, Duration::from_millis(milliseconds));
        }
        quality.scale(true)
    }

    #[test]
    fn quality_drops_only_when_playback_stays_too_slow_and_recovers_when_paused() {
        let mut quality = Quality::default();
        assert_eq!(play(&mut quality, 100, 20), 1.0);
        // 偶爾慢一次沒關係
        for _ in 0..20 {
            assert_eq!(play(&mut quality, 1, 100), 1.0);
            assert_eq!(play(&mut quality, 1, 20), 1.0);
        }
        assert_eq!(play(&mut quality, 10, 40), 0.75);
        assert_eq!(play(&mut quality, 100, 40), 0.35);
        assert_eq!(quality.scale(false), 1.0);
        assert_eq!(quality.scale(true), 1.0);
    }
}
