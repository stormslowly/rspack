struct RemoveBeforeChildWatch<'a>(&'a Manifest);
impl scan::DirWatchHook for RemoveBeforeChildWatch<'_> {
    fn watch_dirs(&self, dirs: &[InternedPath]) {
        if self.0.during && dirs.contains(&self.0.listed) {
            fs::remove_file(self.0.listed.join("page.html")).unwrap();
        }
    }
}
async fn trial(f: Manifest) -> bool {
    let s = subscriptions::SubscriptionState::new(Arc::new(watcher_manager::WatcherManager::new(Arc::new(ignored::IgnoredMatcher::default()), false)));
    let delta = s.update_with_start_time(Default::default(), (vec![f.dir.clone(), f.slow.clone()], vec![]), Default::default(), f.start, false).await.unwrap();
    let events = scan::scan_directory_tree(&s.manager, delta.dirs_to_scan, true, Some(&RemoveBeforeChildWatch(&f))).await;
    assert!(events.iter().any(|e| e.path.starts_with(f.dir.as_path()) && e.kind == FsEventKind::Change));
    assert!(!f.listed.join("page.html").exists());
    f.fresh(s.collect_time_info_entries().1)
}
