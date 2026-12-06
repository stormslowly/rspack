use std::{fs, time::Duration};
struct Manifest {
    _tmp: tempfile::TempDir,
    dir: InternedPath,
    slow: InternedPath,
    listed: InternedPath,
    during: bool,
    start: SystemTime,
    read_at: SystemTime,
}
impl Manifest {
    async fn new(during: bool) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("templates");
        let listed = dir.join("sub");
        let slow = tmp.path().join("other");
        fs::create_dir(&slow).unwrap();
        for n in 0..600 { fs::write(slow.join(n.to_string()), "").unwrap(); }
        fs::create_dir_all(&listed).unwrap();
        let template = listed.join("page.html");
        fs::write(&template, "").unwrap();
        fs::write(dir.join("keep.txt"), "").unwrap();
        tokio::time::sleep(Duration::from_millis(2100)).await;
        let start = SystemTime::now();
        tokio::time::sleep(Duration::from_millis(120)).await;
        fs::write(dir.join("keep.txt"), "updated").unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        let read_at = SystemTime::now();
        assert!(fs::read_dir(&listed).unwrap().any(|item| item.unwrap().file_name() == "page.html"));
        tokio::time::sleep(Duration::from_millis(120)).await;
        if !during { fs::remove_file(template).unwrap(); }
        Self { _tmp: tmp, dir: dir.into(), listed: listed.into(), slow: slow.into(), during, start, read_at }
    }
    fn fresh(&self, rows: TimeInfoEntries) -> bool {
        let (_, info) = rows.iter().find(|(path, _)| path == self.dir.to_str().unwrap()).unwrap();
        let TimeInfoEntry::OnlySafeTimeEntry { safe_time } = info else { panic!("missing context timestamp: {info:?}"); };
        *safe_time >= self.read_at.duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis() as u64
    }
}

#[tokio::main(flavor="current_thread")]
async fn main() {
    let during = trial(Manifest::new(true).await).await;
    let before = trial(Manifest::new(false).await).await;
    println!(r#"{{"during":{during},"before":{before}}}"#);
}
