use std::{fs, time::{Duration, SystemTime}};
use rspack_paths::{AssertUtf8, InternedPath, Utf8Path};
use rspack_util::fx_hash::FxHashSet;
use rspack_watcher::{EventAggregateHandler, EventHandler, FsWatcher, TimeInfoEntry};

struct Events;
impl EventHandler for Events {}
impl EventAggregateHandler for Events {
  fn on_event_handle(&self, _: FxHashSet<String>, _: FxHashSet<String>) {}
  fn on_error(&self, error: rspack_error::Error) {
    println!("watch error {error}");
  }
}

#[tokio::test]
async fn rename_parent() {
  let tmp = tempfile::tempdir().unwrap();
  let root = tmp.path().canonicalize().unwrap().assert_utf8();
  let parent = root.join("parent");
  let ctx = parent.join("ctx");
  let file = ctx.join("found.js");
  let sibling = root.join("sibling.js");
  let moved = root.join("moved");
  fs::create_dir_all(&ctx).unwrap();
  fs::write(&file, "v0").unwrap();
  fs::write(&sibling, "v0").unwrap();
  let watcher = FsWatcher::new(Default::default(), Default::default());
  let empty = || Vec::<InternedPath>::new().into_iter();
  watcher.watch(
    (vec![InternedPath::from(&sibling)].into_iter(), empty()),
    (vec![InternedPath::from(&ctx)].into_iter(), empty()),
    (empty(), empty()), SystemTime::now(), Box::new(Events), Box::new(Events)
  ).await;
  tokio::time::timeout(Duration::from_secs(10), async {
    while !watcher.collect_time_info_entries().0.iter().any(|(name, info)|
      Utf8Path::new(name) == file.as_path() && matches!(info, TimeInfoEntry::Entry { .. })
    ) {
      tokio::time::sleep(Duration::from_millis(10)).await;
    }
  }).await.unwrap();
  tokio::time::sleep(Duration::from_millis(150)).await;
  let result = fs::rename(&parent, &moved);
  println!("rename while watching = {result:?}");
  assert_eq!(parent.exists(), result.is_err());
  assert_eq!(moved.exists(), result.is_ok());
  watcher.close().await.unwrap();
  if result.is_ok() {
    fs::rename(&moved, &parent).unwrap();
  }
  fs::rename(&parent, &moved).unwrap();
  assert!(moved.join("ctx/found.js").is_file());
  println!("rename after close = ok");
}
