//! 避免 Windows 為了省電而降低速度。

use std::mem::size_of;
use windows::Win32::System::Threading::{
    GetCurrentProcess, PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_STATE, ProcessPowerThrottling, SetProcessInformation,
};

/// 存在的期間以全速執行。視窗最小化或被蓋住時，Windows 會把程式移到省電的核心，匯出可能慢好幾倍。
pub struct FullSpeed(());

impl FullSpeed {
    pub fn request() -> Self {
        // 只控制速度，StateMask 是 0 代表不節流
        set(PROCESS_POWER_THROTTLING_EXECUTION_SPEED);
        Self(())
    }
}

impl Drop for FullSpeed {
    fn drop(&mut self) {
        // 交還給系統決定
        set(0);
    }
}

fn set(control: u32) {
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: control,
        StateMask: 0,
    };
    // SAFETY: state 在呼叫期間有效，大小和型別一致。
    let result = unsafe {
        SetProcessInformation(
            GetCurrentProcess(),
            ProcessPowerThrottling,
            (&raw const state).cast(),
            size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        )
    };
    // 舊版的 Windows 不支援，只是可能比較慢
    if let Err(e) = result {
        eprintln!("無法設定執行速度（{e}）");
    }
}
