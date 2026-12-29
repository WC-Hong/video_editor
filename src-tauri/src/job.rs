//! 要等很久、可以取消的工作：匯出影片和產生倒放檔。

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Finished,
    Cancelled,
}

/// 正在進行的工作，設成 true 就會取消；沒有工作時是 None。同一時間只能有一個。
#[derive(Default)]
pub struct Job(Mutex<Option<Arc<AtomicBool>>>);

impl Job {
    fn current(&self) -> MutexGuard<'_, Option<Arc<AtomicBool>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 開始一個工作，回傳它的取消標記。已經有工作在進行時是 None
    pub fn begin(&self) -> Option<Arc<AtomicBool>> {
        let mut current = self.current();
        if current.is_some() {
            return None;
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        *current = Some(cancelled.clone());
        Some(cancelled)
    }

    pub fn end(&self) {
        *self.current() = None;
    }

    pub fn cancel(&self) {
        if let Some(cancelled) = self.current().as_ref() {
            cancelled.store(true, Ordering::Relaxed);
        }
    }
}
