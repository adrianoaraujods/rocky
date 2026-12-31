//! With the real Node, Python and Bash of the machine.

use super::*;

const PYTHON: &str = "import json, sys\ngot = json.load(sys.stdin)\nprint(json.dumps({'said': got['title'], 'tags': ['a', 'b'], 'count': 3}))\n";
const NODE: &str = "let text = ''\nfor await (const part of process.stdin) text += part\nconsole.log(JSON.stringify({ said: JSON.parse(text).title, tags: ['a', 'b'], count: 3 }))\n";
const BASH: &str = "read -r got\ntitle=${got#*\\\"title\\\":\\\"}\nprintf '{\"said\": \"%s\", \"tags\": [\"a\", \"b\"], \"count\": 3}\\n' \"${title%%\\\"*}\"\n";

fn input() -> ScriptInput {
    ScriptInput {
        title: "Reunião".into(),
        folder: "Work".into(),
        path: "Work/Reunião.md".into(),
        r#type: "markdown".into(),
        today: "2026-03-07".into(),
        now: "2026-03-07T14:05:09".into(),
    }
}

/// For a script that asks nothing.
fn host() -> Arc<Host> {
    Arc::new(Host {
        vault: OpenVault::default(),
        root: PathBuf::new(),
        tell: Box::new(|told| panic!("not expected: {told:?}")),
    })
}

/// Scripts in a folder with a space and an accent.
struct Bench {
    dir: tempfile::TempDir,
    scripts: TemplateScripts,
}

impl Bench {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("Meus modelos é")).unwrap();
        let bench = Self {
            scripts: Self::device(dir.path()),
            dir,
        };
        let more = [(".py", "python3"), (".sh", "bash")];
        let mut commands = bench.scripts.commands().unwrap();
        commands.extend(more.map(|(key, value)| (key.to_owned(), value.to_owned())));
        bench.scripts.set_commands(commands).unwrap();
        bench
    }

    fn device(dir: &Path) -> TemplateScripts {
        let own = || std::env::var_os("PATH").unwrap();
        TemplateScripts::with_path(Some(dir.join("data/scripts.json")), own)
    }

    fn folder(&self) -> PathBuf {
        self.dir.path().join("Meus modelos é")
    }

    fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.folder().join(name);
        fs::write(&path, text).unwrap();
        path
    }

    fn try_run(&self, script: &Path) -> Result<Outcome, String> {
        self.scripts
            .run(&Run::default(), script, &input(), LIMIT, &host())
    }

    fn approve(&self, script: &Path) {
        match self.try_run(script) {
            Ok(Outcome::Ask { approval, .. }) => self.scripts.approve(approval).unwrap(),
            other => panic!("it did not ask: {other:?}"),
        }
    }

    fn approved(&self, name: &str, text: &str) -> Result<Outcome, String> {
        let script = self.write(name, text);
        self.approve(&script);
        self.try_run(&script)
    }

    fn error(&self, name: &str, text: &str) -> String {
        self.approved(name, text).unwrap_err()
    }
}

fn values(outcome: Result<Outcome, String>) -> serde_json::Value {
    match outcome {
        Ok(Outcome::Values { values }) => serde_json::from_str(&values).unwrap(),
        other => panic!("no values: {other:?}"),
    }
}

#[test]
fn node_python_and_bash_get_the_note_and_give_values() {
    let bench = Bench::new();
    for (name, text) in [
        ("Reunião 1.mjs", NODE),
        ("Reunião 1.py", PYTHON),
        ("Reunião 1.sh", BASH),
    ] {
        assert_eq!(
            values(bench.approved(name, text)),
            serde_json::json!({ "said": "Reunião", "tags": ["a", "b"], "count": 3 }),
            "{name}"
        );
    }
}

#[test]
fn a_script_gets_its_path_last_in_its_folder_and_the_whole_input() {
    let bench = Bench::new();
    let mut commands = bench.scripts.commands().unwrap();
    commands.insert(".sh".into(), "bash --norc \"-u\"".into());
    bench.scripts.set_commands(commands).unwrap();
    let text = "read -r got; printf '{\"got\": %s, \"in\": \"%s\", \"me\": \"%s\"}' \"$got\" \"$PWD\" \"$0\"";
    let folder = fs::canonicalize(bench.folder()).unwrap();
    assert_eq!(
        values(bench.approved("A.sh", text)),
        serde_json::json!({
            "got": {
                "title": "Reunião", "folder": "Work", "path": "Work/Reunião.md",
                "type": "markdown", "today": "2026-03-07", "now": "2026-03-07T14:05:09"
            },
            "in": folder, "me": bench.folder().join("A.sh"),
        })
    );
}

/// A script that leaves a file behind when it runs.
const TRACE: &str = "touch ran; echo '{}'";

#[test]
fn nothing_runs_before_it_is_approved_nor_after_it_changed() {
    let bench = Bench::new();
    let ran = bench.folder().join("ran");
    let script = bench.write("A.sh", TRACE);
    let asks = |script: &Path, text: &str| {
        for _ in 0..2 {
            match bench.try_run(script) {
                Ok(Outcome::Ask { text: shown, .. }) => assert_eq!(shown, text),
                other => panic!("it did not ask: {other:?}"),
            }
        }
        assert!(!ran.exists(), "it ran");
    };
    asks(&script, TRACE);

    bench.approve(&script);
    for _ in 0..2 {
        values(bench.try_run(&script));
        fs::remove_file(&ran).unwrap();
    }

    let changed = format!("{TRACE} ");
    fs::write(&script, &changed).unwrap();
    asks(&script, &changed);

    // As it was: that text has been approved, on this device for good.
    fs::write(&script, TRACE).unwrap();
    let after_restart = Bench::device(bench.dir.path());
    values(after_restart.run(&Run::default(), &script, &input(), LIMIT, &host()));
    fs::remove_file(&ran).unwrap();

    // The same text would be read by another program.
    asks(&bench.write("A.py", TRACE), TRACE);
}

#[test]
fn an_approval_is_of_this_device_only() {
    let bench = Bench::new();
    let script = bench.write("A.mjs", "console.log('{}')");
    bench.approve(&script);
    values(bench.try_run(&script));

    let other = tempfile::tempdir().unwrap();
    fs::create_dir(other.path().join("data")).unwrap();
    let outcome =
        Bench::device(other.path()).run(&Run::default(), &script, &input(), LIMIT, &host());
    assert!(matches!(outcome, Ok(Outcome::Ask { .. })), "{outcome:?}");
}

#[test]
fn an_approval_that_cannot_be_saved_is_none() {
    let bench = Bench::new();
    let script = bench.write("A.mjs", "console.log('{}')");
    // Nothing can be written: a folder is in the way.
    let other = tempfile::tempdir().unwrap();
    fs::create_dir_all(other.path().join("data/scripts.json.new")).unwrap();
    let scripts = Bench::device(other.path());
    let Ok(Outcome::Ask { approval, .. }) =
        scripts.run(&Run::default(), &script, &input(), LIMIT, &host())
    else {
        panic!("it did not ask");
    };
    assert!(scripts.approve(approval.clone()).is_err());
    assert_eq!(scripts.is_approved(&approval), Ok(false));
}

#[test]
fn what_cannot_be_shown_does_not_run() {
    let bench = Bench::new();
    let script = bench.folder().join("A.sh");
    fs::write(&script, b"touch ran # \xff").unwrap();
    let error = bench.try_run(&script).unwrap_err();
    assert!(error.contains("not UTF-8 text"), "{error}");
    fs::write(&script, vec![b'#'; LARGEST_SCRIPT as usize + 1]).unwrap();
    let error = bench.try_run(&script).unwrap_err();
    assert!(error.contains("too large"), "{error}");
}

#[test]
fn each_way_to_fail_has_its_message() {
    let bench = Bench::new();
    let error = bench.error("A.py", "import sys\nprint('{}')\nsys.exit('no people')\n");
    assert_eq!(error, "A.py failed (exit code 1): no people");
    let error = bench.error("A.sh", "exit 7");
    assert_eq!(error, "A.sh failed (exit code 7).");
    let error = bench.error("B.sh", "echo '[1]'");
    assert_eq!(error, "What B.sh printed is not one JSON object: [1]");
    let error = bench.error("C.sh", "echo '{}'; echo '{}'");
    assert!(error.contains("not one JSON object"), "{error}");
    let error = bench.error("D.sh", ":");
    assert!(error.contains("D.sh printed nothing"), "{error}");

    let error = bench.try_run(&bench.write("A.rb", "")).unwrap_err();
    assert!(
        error.contains("no program is set for .rb scripts"),
        "{error}"
    );
    let missing = [
        ("no-such-program", "\"no-such-program\" was not found"),
        ("/no/such program", "\"/no/such\""),
        ("./A.sh", "full path"),
    ];
    for (command, message) in missing {
        let commands = [(".rb".to_owned(), command.to_owned())];
        bench.scripts.set_commands(commands.into()).unwrap();
        let error = bench.try_run(&bench.write("A.rb", "")).unwrap_err();
        assert!(error.contains(message), "{error}");
    }
}

/// Whether the process whose number is in `file` still runs.
fn runs(file: &Path) -> bool {
    let pid = fs::read_to_string(file).unwrap();
    let state = Command::new("ps")
        .args(["-o", "stat=", "-p", pid.trim()])
        .output()
        .unwrap();
    let state = String::from_utf8(state.stdout).unwrap();
    !state.trim().is_empty() && !state.starts_with('Z')
}

fn wait_until(what: impl Fn() -> bool) {
    let started = Instant::now();
    while !what() {
        assert!(started.elapsed() < Duration::from_secs(10), "it never was");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Starts another program and waits for it.
const SLOW: &str = "sleep 60 & echo $! > pid.new; mv pid.new pid; wait";

#[test]
fn a_script_that_takes_too_long_ends_with_what_it_started() {
    let bench = Bench::new();
    let script = bench.write("A.sh", SLOW);
    bench.approve(&script);
    let limit = Duration::from_secs(1);
    let error = bench
        .scripts
        .run(&Run::default(), &script, &input(), limit, &host())
        .unwrap_err();
    assert_eq!(error, "A.sh was stopped: it ran for more than 1 seconds.");
    wait_until(|| !runs(&bench.folder().join("pid")));
}

#[test]
fn a_cancelled_script_ends_with_what_it_started() {
    let bench = Bench::new();
    let script = bench.write("A.sh", SLOW);
    bench.approve(&script);
    let pid = bench.folder().join("pid");
    let run = bench.scripts.begin("main", 1).unwrap();
    std::thread::scope(|scope| {
        let outcome = scope.spawn(|| bench.scripts.run(&run, &script, &input(), LIMIT, &host()));
        wait_until(|| pid.exists());
        // Another window's.
        bench.scripts.stop("window-1", 1);
        assert!(runs(&pid));
        bench.scripts.stop("main", 1);
        assert_eq!(outcome.join().unwrap(), Ok(Outcome::Cancelled));
    });
    wait_until(|| !runs(&pid));

    fs::remove_file(&pid).unwrap();
    let outcome = bench.scripts.run(&run, &script, &input(), LIMIT, &host());
    assert_eq!(outcome, Ok(Outcome::Cancelled));
    assert!(!pid.exists(), "one cancelled before it started never does");
}

#[test]
fn a_run_asked_for_twice_is_one() {
    let bench = Bench::new();
    let run = bench.scripts.begin("main", 1).unwrap();
    assert!(bench.scripts.begin("main", 1).is_none());
    assert!(bench.scripts.begin("window-1", 1).is_some());
    bench.scripts.stop_of("main");
    assert!(run.stopped());
    bench.scripts.end("main", 1);
    assert!(bench.scripts.begin("main", 1).is_none());
}

#[test]
fn a_program_left_running_does_not_hold_the_values_up() {
    let bench = Bench::new();
    let text = "echo '{\"a\": 1}'; sleep 5 &";
    let started = Instant::now();
    assert_eq!(values(bench.approved("A.sh", text))["a"], 1);
    assert!(started.elapsed() < Duration::from_secs(4));
}

#[test]
fn much_is_printed_and_nothing_is_read() {
    let bench = Bench::new();
    let text =
        "import sys\nsys.stderr.write('x' * 300000)\nprint('{\"a\": \"' + 'y' * 300000 + '\"}')\n";
    let values = values(bench.approved("A.py", text));
    assert_eq!(values["a"].as_str().unwrap().len(), 300_000);
}

#[test]
fn commands_are_kept_on_the_device_and_checked() {
    let bench = Bench::new();
    let commands = Bench::device(bench.dir.path()).commands().unwrap();
    assert_eq!(commands[".js"], "node");
    assert_eq!(commands[".sh"], "bash");
    for (extension, command) in [
        ("py", "x"),
        (".", "x"),
        (".a/b", "x"),
        (".py", " "),
        (".py", "'x"),
    ] {
        let commands = [(extension.to_owned(), command.to_owned())];
        assert!(
            bench.scripts.set_commands(commands.into()).is_err(),
            "{extension} {command}"
        );
    }
}

#[test]
fn a_program_is_never_looked_for_in_the_vault() {
    let dir = tempfile::tempdir().unwrap();
    let program = dir.path().join("my program");
    fs::copy("/bin/sh", &program).unwrap();
    let full = program.to_str().unwrap();
    assert_eq!(words(full).unwrap(), [full]);
    assert_eq!(find_program(full, OsStr::new("")), Some(program.clone()));
    let path = std::env::join_paths([Path::new("."), Path::new(""), dir.path()]).unwrap();
    assert_eq!(find_program("my program", &path), Some(program));
    assert_eq!(find_program("Cargo.toml", OsStr::new(".")), None);
    assert_eq!(find_program("src/../build.rs", &path), None);
}

#[test]
fn the_shells_own_settings_say_where_programs_are() {
    let home = tempfile::tempdir().unwrap();
    // What nvm does, after a greeting; `bash` reads it as a login shell.
    let profile = "echo Hello\nexport PATH=\"/opt/my node/bin:$PATH\"\n";
    fs::write(home.path().join(".bash_profile"), profile).unwrap();
    let shell = home.path().join("shell");
    let text = format!(
        "#!/bin/sh\nHOME='{}' exec bash \"$@\"\n",
        home.path().display()
    );
    fs::write(&shell, text).unwrap();
    use std::os::unix::fs::PermissionsExt as _;
    fs::set_permissions(&shell, fs::Permissions::from_mode(0o755)).unwrap();

    let path = path_of_shell(&shell, SHELL_LIMIT).unwrap();
    assert!(
        path.to_str().unwrap().starts_with("/opt/my node/bin:"),
        "{path:?}"
    );

    fs::write(home.path().join(".bash_profile"), "sleep 60").unwrap();
    assert_eq!(path_of_shell(&shell, Duration::from_millis(300)), None);
}

#[test]
fn an_appimages_own_folders_are_taken_out() {
    let app = Path::new("/tmp/.mount_x");
    let cleaned = |value: &str| without_folder(OsStr::new(value), app);
    assert_eq!(
        cleaned("/tmp/.mount_x/usr/lib:/usr/lib"),
        Some("/usr/lib".into())
    );
    assert_eq!(cleaned("/tmp/.mount_x/usr/lib"), Some("".into()));
    assert_eq!(cleaned("/usr/lib"), None);
}

#[test]
fn a_script_is_a_file_of_a_vault_that_has_them_turned_on() {
    tauri::async_runtime::block_on(async {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(".rocky")).unwrap();
        fs::write(dir.path().join("A.js"), "").unwrap();
        fs::write(dir.path().join(".rocky/B.js"), "").unwrap();
        let settings = dir.path().join(".rocky/settings.json");
        let at = async |script: &str| {
            let open = OpenVault::default();
            open.open(dir.path(), |_: &rocky_core::IndexDelta| true)
                .await
                .unwrap();
            script_at(&open, script).await
        };
        for off in ["", r#"{"enabledPlugins": ["templates"]}"#] {
            fs::write(&settings, off).unwrap();
            let error = at("A.js").await.unwrap_err();
            assert!(error.contains("turned off"), "{error}");
        }
        fs::write(&settings, r#"{"enabledPlugins": ["template-scripts"]}"#).unwrap();
        assert!(at("A.js").await.unwrap().0.ends_with("A.js"));
        for outside in ["../A.js", "/etc/passwd", ".rocky/B.js", "Gone.js"] {
            assert!(at(outside).await.is_err(), "{outside}");
        }
    });
}

mod api;

#[test]
fn choices_that_cannot_be_read_are_told_of_and_kept() {
    let bench = Bench::new();
    let script = bench.write("A.sh", TRACE);
    bench.approve(&script);
    let file = bench.dir.path().join("data/scripts.json");
    let whole = fs::read(&file).unwrap();
    // Nothing else is left beside it.
    assert_eq!(fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);

    // Cut short, as a full disk or an older Rocky left it.
    let cut = &whole[..whole.len() / 2];
    fs::write(&file, cut).unwrap();
    let scripts = Bench::device(bench.dir.path());
    let error = scripts.commands().unwrap_err();
    assert!(error.contains("scripts.json can't be read"), "{error}");
    assert!(scripts.approve("other".into()).is_err());
    assert!(scripts.set_commands(BTreeMap::new()).is_err());
    let run = scripts.run(&Run::default(), &script, &input(), LIMIT, &host());
    assert!(run.unwrap_err().contains("can't be read"));
    assert_eq!(fs::read(&file).unwrap(), cut);

    // Put right, it counts without another start.
    fs::write(&file, &whole).unwrap();
    assert!(scripts.commands().unwrap().contains_key(".sh"));
    values(scripts.run(&Run::default(), &script, &input(), LIMIT, &host()));
}
