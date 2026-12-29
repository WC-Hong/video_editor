//! 片段上的幀圖和波形：在背景產生並存進硬碟，播放時暫停。

use crate::asset::Thumbnailer;
use crate::cache::{DiskCache, asset_key};
use crate::jpeg::JpegEncoder;
use crate::waveform;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};

/// 快取的總量上限
const LIMIT: u64 = 1024 * 1024 * 1024;

pub struct ClipImages {
    cache: DiskCache,
    playing: Mutex<bool>,
    stopped: Condvar,
    /// 還有人要的幀圖。縮放編輯區時，舊的要求會取消
    requests: Mutex<HashSet<u32>>,
    /// 同一時間只產生一個片段的幀圖和一個素材的波形，不和預覽搶資源
    filmstrip: Mutex<()>,
    waveform: Mutex<()>,
}

/// 其他執行緒失敗時，留下的資料仍然是完整的
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl ClipImages {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            cache: DiskCache::new(dir, LIMIT),
            playing: Mutex::new(false),
            stopped: Condvar::new(),
            requests: Mutex::default(),
            filmstrip: Mutex::default(),
            waveform: Mutex::default(),
        }
    }

    /// 播放時暫停產生，停止後繼續。已經存在硬碟的不受影響。
    pub fn set_playing(&self, playing: bool) {
        *lock(&self.playing) = playing;
        self.stopped.notify_all();
    }

    fn wait_until_stopped(&self) {
        let playing = lock(&self.playing);
        drop(self.stopped.wait_while(playing, |playing| *playing));
    }

    /// 開始一個要求；`request` 是用來取消它的編號。要在呼叫 `thumbnails` 之前呼叫。
    pub fn begin(&self, request: u32) {
        lock(&self.requests).insert(request);
    }

    pub fn cancel(&self, request: u32) {
        lock(&self.requests).remove(&request);
    }

    /// 素材在一組時間點（秒）的縮圖（JPEG）。`on_ready` 會收到第幾個時間點和縮圖，已經做好的最先。
    pub fn thumbnails(
        &self,
        request: u32,
        asset: &Path,
        times: &[f64],
        height: u32,
        mut on_ready: impl FnMut(usize, &[u8]),
    ) -> Result<(), String> {
        let key = asset_key(asset).ok_or_else(|| format!("{}：無法讀取", asset.display()))?;
        let name = |time: f64| format!("{key}_{height}_{}.jpg", (time * 1000.0).round() as i64);
        let mut missing = Vec::new();
        for (i, &time) in times.iter().enumerate() {
            match self.cache.get(&name(time)) {
                Some(jpeg) => on_ready(i, &jpeg),
                None => missing.push((i, time)),
            }
        }
        if missing.is_empty() {
            return Ok(());
        }

        let _turn = lock(&self.filmstrip);
        let mut source = None;
        let mut encoder = JpegEncoder::default();
        for (i, time) in missing {
            self.wait_until_stopped();
            if !lock(&self.requests).contains(&request) {
                return Ok(());
            }
            // 等待時可能已經由別的片段產生了
            if let Some(jpeg) = self.cache.get(&name(time)) {
                on_ready(i, &jpeg);
                continue;
            }
            let source = match &mut source {
                Some(source) => source,
                None => source.insert(Thumbnailer::open(asset, height)?),
            };
            let jpeg = encoder.encode(&source.at(time)?)?;
            self.cache.put(&name(time), &jpeg);
            on_ready(i, &jpeg);
        }
        Ok(())
    }

    /// 整個素材的波形，見 `waveform::peaks`。
    pub fn waveform(&self, asset: &Path) -> Result<Vec<u8>, String> {
        let key = asset_key(asset).ok_or_else(|| format!("{}：無法讀取", asset.display()))?;
        let name = format!("{key}.wave");
        if let Some(peaks) = self.cache.get(&name) {
            return Ok(peaks);
        }
        let _turn = lock(&self.waveform);
        if let Some(peaks) = self.cache.get(&name) {
            return Ok(peaks);
        }
        let peaks = waveform::peaks(asset, || self.wait_until_stopped())?;
        self.cache.put(&name, &peaks);
        Ok(peaks)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{TempDir, fixture};
    use std::fs;
    use std::sync::Arc;
    use std::sync::mpsc;
    use std::time::Duration;

    const RED_THEN_BLUE: &str = "red_then_blue_64x36_2s.mp4";

    fn thumbnails(images: &ClipImages, asset: &Path, times: &[f64]) -> Vec<(usize, Vec<u8>)> {
        let mut ready = Vec::new();
        images.begin(1);
        images.thumbnails(1, asset, times, 36, |i, jpeg| ready.push((i, jpeg.to_vec()))).unwrap();
        ready
    }

    #[test]
    fn finished_images_are_used_again_after_restarting() {
        let dir = TempDir::new("images-reuse");
        let asset = dir.0.join("a.mp4");
        fs::copy(fixture("tone_440_64x36_2s.mp4"), &asset).unwrap();
        let cache = dir.0.join("cache");
        let first = ClipImages::new(cache.clone());
        let pictures = thumbnails(&first, &asset, &[0.0, 1.5]);
        let peaks = first.waveform(&asset).unwrap();

        // 內容壞了，但大小和修改時間都沒變：只有不重新產生才會成功
        let modified = fs::metadata(&asset).unwrap().modified().unwrap();
        fs::write(&asset, vec![0; fs::metadata(&asset).unwrap().len() as usize]).unwrap();
        fs::File::options().write(true).open(&asset).unwrap().set_modified(modified).unwrap();
        let again = ClipImages::new(cache);
        assert_eq!(thumbnails(&again, &asset, &[0.0, 1.5]), pictures);
        assert_eq!(again.waveform(&asset).unwrap(), peaks);
        // 還沒有的先回傳已經有的，再回報錯誤
        let mut ready = Vec::new();
        again.begin(1);
        assert!(again.thumbnails(1, &asset, &[1.0, 1.5], 36, |i, _| ready.push(i)).is_err());
        assert_eq!(ready, [1]);
    }

    #[test]
    fn a_changed_asset_gets_new_images() {
        let dir = TempDir::new("images-changed");
        let asset = dir.0.join("a.mp4");
        let images = ClipImages::new(dir.0.join("cache"));
        fs::copy(fixture("tone_440_64x36_2s.mp4"), &asset).unwrap();
        let (picture, peaks) = (thumbnails(&images, &asset, &[0.0]), images.waveform(&asset).unwrap());
        fs::copy(fixture("loud_440_64x36_2s.mp4"), &asset).unwrap();
        fs::File::options().write(true).open(&asset).unwrap().set_modified(std::time::SystemTime::now()).unwrap();
        assert_ne!(images.waveform(&asset).unwrap(), peaks);
        fs::copy(fixture("blue_64x36_2s.mp4"), &asset).unwrap();
        fs::File::options().write(true).open(&asset).unwrap().set_modified(std::time::SystemTime::now()).unwrap();
        assert_ne!(thumbnails(&images, &asset, &[0.0]), picture);
    }

    #[test]
    fn nothing_is_generated_while_playing() {
        let dir = TempDir::new("images-playing");
        let images = Arc::new(ClipImages::new(dir.0.clone()));
        let asset = fixture("tone_440_64x36_2s.mp4");
        thumbnails(&images, &asset, &[0.0]);
        images.set_playing(true);
        // 已經做好的仍然馬上拿得到
        assert_eq!(thumbnails(&images, &asset, &[0.0]).len(), 1);

        let (send, receive) = mpsc::channel();
        let threads = [0, 1].map(|kind| {
            let (images, asset, send) = (images.clone(), asset.clone(), send.clone());
            std::thread::spawn(move || {
                if kind == 0 {
                    assert_eq!(thumbnails(&images, &asset, &[1.0]).len(), 1);
                } else {
                    images.waveform(&asset).unwrap();
                }
                send.send(kind).unwrap();
            })
        });
        assert!(receive.recv_timeout(Duration::from_millis(400)).is_err(), "播放時不應該產生");
        images.set_playing(false);
        threads.into_iter().for_each(|t| t.join().unwrap());
        assert_eq!(receive.try_iter().count(), 2);
    }

    #[test]
    fn a_cancelled_request_stops() {
        let dir = TempDir::new("images-cancel");
        let images = ClipImages::new(dir.0.clone());
        images.begin(7);
        let mut ready = Vec::new();
        let on_ready = |i, _: &[u8]| {
            ready.push(i);
            images.cancel(7);
        };
        images.thumbnails(7, &fixture(RED_THEN_BLUE), &[0.0, 0.5, 1.0], 36, on_ready).unwrap();
        assert_eq!(ready, [0]);
    }
}
