use std::{fs, path::PathBuf, time::{Duration, SystemTime}};
use rspack_paths::InternedPath;
use rspack_watcher::{testing::ScanHarness, FsEventKind};

async fn trial(segments: &str) -> bool {
    let project = tempfile::tempdir().unwrap();
    let root = project.path().join("data");
    let child = root.join("d");
    let leaf = child.join("value.txt");
    fs::create_dir_all(&child).unwrap();
    fs::write(&leaf, "OLD").unwrap();
    let logical = PathBuf::from(format!("{}\\{}", project.path().display(), segments));
    assert_eq!(fs::canonicalize(&logical).unwrap(), fs::canonicalize(&root).unwrap());
    tokio::time::sleep(Duration::from_millis(2600)).await;
    let start = SystemTime::now();
    assert_eq!(fs::read_to_string(&leaf).unwrap(), "OLD");
    tokio::time::sleep(Duration::from_millis(120)).await;
    fs::write(&leaf, "NEW").unwrap();
    assert!(fs::metadata(&leaf).unwrap().modified().unwrap() > start);
    let harness = ScanHarness::new(Default::default(), false);
    let delta = harness.update(Default::default(), (vec![InternedPath::from(logical)], vec![]), Default::default(), start).await.unwrap();
    let events = harness.scan_directory_tree(delta.dirs_to_scan, true, None).await;
    let leaf = InternedPath::from(leaf);
    assert!(harness.directory_state(&InternedPath::from(child)).unwrap().files.contains(&leaf));
    events.iter().any(|(path, kind)| path == &leaf && *kind == FsEventKind::Change)
}

#[tokio::main(flavor="current_thread")]
async fn main() {
    let expected = std::env::args().nth(1).unwrap() == "notify";
    for spelling in [r"data", r".\data", r".\.\data"] {
        let got = trial(spelling).await;
        println!("context={spelling}, scanned=true, notified={got}");
        assert_eq!(got, spelling == "data" || expected);
    }
}
