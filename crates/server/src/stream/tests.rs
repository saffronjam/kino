use super::*;
fn worker(kind: &str, priority: i32, enabled: bool) -> Worker {
    let device = Device {
        id: kind.into(),
        kind: kind.into(),
        encode: vec!["h264".into()],
        decode: vec!["h264".into()],
        scaling: true,
        ..Default::default()
    };
    let mut policy = Policy {
        priority,
        ..Default::default()
    };
    policy.devices.insert(
        kind.into(),
        DeviceRule {
            enabled,
            ..Default::default()
        },
    );
    Worker {
        probing: false,
        inventory: Inventory {
            devices: vec![device],
            audio: true,
            ..Default::default()
        },
        policy,
        send: mpsc::channel(10).0,
        last: now(),
        connection: id(),
        usage: Default::default(),
    }
}
#[test]
fn playback_survives_background_throttling_and_expires_after_ten_minutes() {
    let mut session = Session {
        last: 100,
        ..Default::default()
    };
    assert!(!session.expired(699));
    assert!(session.expired(700));
    session.last = 699;
    assert!(!session.expired(700));
}
#[test]
fn opt_in_priority_and_fairness() {
    let mut p = Pool::default();
    let mut cfg = Settings::default();
    let mut s = Session::default();
    let pick =
        |p: &Pool, s: &Session, c: &Settings| p.choose(s, c).map(|w| w.0).unwrap_or_default();
    assert_eq!(pick(&p, &s, &cfg), "");
    p.workers.insert("a".into(), worker("CPU", 1, false));
    assert_eq!(pick(&p, &s, &cfg), "");
    p.workers.insert("a".into(), worker("CPU", 1, true));
    assert_eq!(pick(&p, &s, &cfg), "a");
    p.workers.insert("b".into(), worker("QSV", 1, true));
    p.workers.insert("c".into(), worker("NVENC", 1, true));
    assert_eq!(pick(&p, &s, &cfg), "c");
    cfg.order.swap(0, 1);
    assert_eq!(pick(&p, &s, &cfg), "b");
    p.workers.insert("d".into(), worker("CPU", 5, true));
    assert_eq!(pick(&p, &s, &cfg), "d");
    p.workers.insert("e".into(), worker("CPU", 5, true));
    p.turn = 1;
    assert_eq!(pick(&p, &s, &cfg), "e");
    p.sessions.insert(
        id(),
        Session {
            id: id(),
            worker: "e".into(),
            device: "CPU".into(),
            state: "running".into(),
            ..Default::default()
        },
    );
    assert_eq!(pick(&p, &s, &cfg), "d");
    cfg.streams = 1;
    assert_eq!(pick(&p, &s, &cfg), "");
    cfg.streams = 2;
    s.attempts.push(("d".into(), "CPU".into()));
    assert_eq!(pick(&p, &s, &cfg), "e");
    s.cmd.hdr = true;
    assert_eq!(pick(&p, &s, &cfg), "");
}
#[test]
fn pipeline_tracks_acceleration_and_failover() {
    let mut device = Device {
        kind: "QSV".into(),
        hardware_scale: true,
        decode: vec!["hevc10".into()],
        ..Default::default()
    };
    let mut pipeline = Pipeline {
        video: "hevc10".into(),
        ..Default::default()
    };
    let mut inventory = Inventory {
        shared: true,
        ..Default::default()
    };
    pipeline.assign(&inventory, &device);
    assert_eq!(pipeline.filters, "QSV");
    assert_eq!(pipeline.encoder, "h264_qsv");
    assert!(pipeline.shared);
    device.kind = "NVENC".into();
    inventory.shared = false;
    pipeline.assign(&inventory, &device);
    assert_eq!(pipeline.filters, "CUDA");
    assert_eq!(pipeline.encoder, "h264_nvenc");
    assert!(!pipeline.shared);
    pipeline.hdr = true;
    pipeline.assign(&inventory, &device);
    assert_eq!(pipeline.filters, "CPU");
    assert_eq!(pipeline.encoder, "h264_nvenc");
}
#[test]
fn restrict_segment_names() {
    assert!(output("part42.m4s"));
    for file in [
        "part.m4s",
        "../other",
        "/init.mp4",
        "https://other.m3u8",
        "part9999999999.m4s",
    ] {
        assert!(!output(file));
    }
}
