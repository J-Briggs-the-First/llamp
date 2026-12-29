//! Timing check for large libraries: LLAMP_BENCH_DIR=/path cargo test --release --test bulk -- --ignored --nocapture
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use llamp_lib::test_support::library;

#[test]
#[ignore]
fn bulk_import_speed() {
    let dir = std::env::var("LLAMP_BENCH_DIR").expect("set LLAMP_BENCH_DIR");
    let cancel = AtomicBool::new(false);
    let t0 = Instant::now();
    let files = library::scan_with_progress(&[dir], &cancel, |_| {});
    let t1 = t0.elapsed();
    let metas = library::read_meta_bulk(files.clone(), Arc::new(AtomicBool::new(false)), |_| {});
    let t2 = t0.elapsed() - t1;
    assert_eq!(metas.len(), files.len());
    println!("files: {}  scan: {:?}  tags: {:?}  ({:.0} files/s)", files.len(), t1, t2, files.len() as f64 / t2.as_secs_f64());
}
