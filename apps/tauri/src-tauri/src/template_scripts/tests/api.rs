//! What a script can ask of Rocky while it runs, and what nobody else can.

use std::net::TcpStream;

use super::*;
use crate::template_scripts::api::{Question, Serving};

const DOCS: &str = include_str!("../../../../../../docs/template-scripts.md");
const SETTINGS: &str = r#"{"enabledPlugins": ["markdown"], "ignore": ["Private/"]}"#;

/// The code in the documentation that is in `language`.
fn documented(language: &str) -> &'static str {
    let fence = format!("```{language}\n");
    let mut blocks = DOCS.split(&fence).skip(1);
    let block = blocks.next().unwrap().split("```").next().unwrap();
    assert!(blocks.next().is_none(), "one example in {language}");
    block
}

/// A vault that is open, with a file next to it.
struct Opening {
    dir: tempfile::TempDir,
    vault: OpenVault,
}

impl Opening {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let files = [
            (
                "Vault/Work/Plan é.md",
                "---\ntitle: The plan\ntags: [work, home]\ncount: 3\n---\nText\n",
            ),
            ("Vault/Bare.typ", "= Bare\n"),
            ("Vault/Broken.md", "---\ntitle: [\n---\n"),
            ("Vault/Data.csv", "secret"),
            ("Vault/Private/Diary.md", "secret"),
            ("Vault/.rocky/Own.md", "secret"),
            ("Vault/.rocky/settings.json", SETTINGS),
            ("Outside.md", "secret"),
            ("Other/Else.md", "secret"),
        ];
        for (path, text) in files {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        let opening = Self {
            dir,
            vault: OpenVault::default(),
        };
        opening.open("Vault");
        opening
    }

    fn open(&self, name: &str) {
        let path = self.dir.path().join(name);
        let open = self.vault.open(&path, |_: &rocky_core::IndexDelta| true);
        tauri::async_runtime::block_on(open).unwrap();
    }

    fn host(&self) -> (Arc<Host>, Receiver<Told>) {
        let (tell, told) = channel();
        let host = Host {
            vault: self.vault.clone(),
            root: fs::canonicalize(self.dir.path().join("Vault")).unwrap(),
            tell: Box::new(move |event| {
                let _ = tell.send(event);
            }),
        };
        (Arc::new(host), told)
    }
}

/// An API that runs without a script.
struct Api {
    opening: Opening,
    questions: Arc<Questions>,
    told: Receiver<Told>,
    address: String,
    key: String,
    serving: Option<Serving>,
}

impl Api {
    fn new() -> Self {
        Self::with(Duration::from_secs(15))
    }

    fn with(keep_alive: Duration) -> Self {
        let opening = Opening::new();
        let (host, told) = opening.host();
        let opened = Opened::new().unwrap();
        let mut command = Command::new("x");
        opened.tell(&mut command);
        let env = |name: &str| {
            let mut all = command.get_envs();
            let (_, value) = all.find(|(key, _)| *key == name).unwrap();
            value.unwrap().to_str().unwrap().to_owned()
        };
        let questions = Arc::<Questions>::default();
        Self {
            opening,
            address: env("ROCKY_API_URL").replace("http://", ""),
            key: env("ROCKY_API_KEY"),
            serving: Some(
                opened
                    .serve_with(questions.clone(), host, keep_alive)
                    .unwrap(),
            ),
            questions,
            told,
        }
    }

    /// The request of a script, with `more` headers.
    fn text(&self, start: &str, more: &str, body: &str) -> String {
        format!(
            "{start} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nConnection: close\r\nContent-Length: {}\r\n{more}\r\n{body}",
            self.address,
            self.key,
            body.len()
        )
    }

    fn send(&self, request: &str) -> TcpStream {
        let mut stream = TcpStream::connect(&self.address).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        stream
    }

    /// The status of the answer to `request`, and the JSON it is.
    fn raw(&self, request: &str) -> (u16, serde_json::Value) {
        let mut text = String::new();
        self.send(request).read_to_string(&mut text).unwrap();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        assert!(!head.to_lowercase().contains("access-control"), "{head}");
        let status = head.split(' ').nth(1).unwrap().parse().unwrap();
        (status, serde_json::from_str(body).expect(&text))
    }

    fn get(&self, target: &str) -> (u16, serde_json::Value) {
        self.raw(&self.text(&format!("GET {target}"), "", ""))
    }

    fn post(&self, body: &str) -> (u16, serde_json::Value) {
        self.raw(&self.text("POST /ask", "", body))
    }

    fn ask(&self, question: &str) -> TcpStream {
        let body = serde_json::json!({ "question": question }).to_string();
        self.send(&self.text("POST /ask", "", &body))
    }

    fn hears(&self) -> Told {
        self.told.recv_timeout(Duration::from_secs(10)).unwrap()
    }

    fn refuses(&self, request: &str, with: u16) {
        let (status, body) = self.raw(request);
        assert_eq!(status, with, "{request}");
        assert!(body["error"].as_str().is_some_and(|why| !why.is_empty()));
        assert_eq!(body.as_object().unwrap().len(), 1, "{body}");
    }
}

fn asked(id: u64, question: &str) -> Told {
    let question = Question {
        question: question.to_owned(),
        default: None,
        options: None,
    };
    Told::Asked { id, question }
}

/// All that is left of a response.
fn rest(mut stream: TcpStream) -> String {
    let mut text = String::new();
    stream.read_to_string(&mut text).unwrap();
    text
}

/// Runs `text` as the script `name`, with `answers` for what it asks.
fn run_with(name: &str, text: &str, limit: Duration, answers: &[&str]) -> Result<Outcome, String> {
    let bench = Bench::new();
    let script = bench.write(name, text);
    bench.approve(&script);
    let opening = Opening::new();
    let (host, told) = opening.host();
    let run = bench.scripts.begin("main", 1).unwrap();
    std::thread::scope(|scope| {
        let outcome = scope.spawn(|| {
            bench
                .scripts
                .run(&run, &script, &input(), limit, &host.clone())
        });
        for answer in answers {
            match told.recv_timeout(Duration::from_secs(20)) {
                Ok(Told::Asked { id, .. }) => {
                    bench.scripts.answer("main", 1, id, (*answer).to_owned())
                }
                other => panic!("no question: {other:?} {:?}", outcome.join()),
            }
        }
        outcome.join().unwrap()
    })
}

#[test]
fn the_documented_example_runs_in_each_language() {
    for (name, language) in [
        ("Meeting.mjs", "js"),
        ("Meeting.py", "python"),
        ("Meeting.sh", "bash"),
    ] {
        let outcome = run_with(name, documented(language), LIMIT, &["Ana,  \"Zé\" & Co "]);
        assert_eq!(
            values(outcome),
            serde_json::json!({
                "people": ["Ana", "\"Zé\" & Co"],
                "tags": ["meeting", "Ana", "\"Zé\" & Co"],
            }),
            "{name}"
        );
    }
}

#[test]
fn notes_are_listed_and_read() {
    let api = Api::new();
    let (status, body) = api.get("/notes");
    assert_eq!(status, 200);
    let notes = body["notes"].as_array().unwrap();
    let paths: Vec<_> = notes.iter().map(|note| &note["path"]).collect();
    assert_eq!(paths, ["Bare.typ", "Broken.md", "Work/Plan é.md"]);
    assert_eq!(
        notes[2],
        serde_json::json!({
            "path": "Work/Plan é.md", "name": "Plan é", "title": "The plan", "tags": ["home", "work"]
        })
    );
    let (status, body) = api.get("/note?path=Work%2FPlan+%C3%A9.md");
    assert_eq!(status, 200);
    let text = "---\ntitle: The plan\ntags: [work, home]\ncount: 3\n---\nText\n";
    assert_eq!(body, serde_json::json!({ "text": text }));
    let (status, body) = api.get("/properties?path=Work/Plan%20%C3%A9.md");
    assert_eq!(status, 200);
    let properties =
        serde_json::json!({ "title": "The plan", "tags": ["work", "home"], "count": 3 });
    assert_eq!(body, serde_json::json!({ "properties": properties }));
    let (status, body) = api.get("/properties?path=Broken.md");
    assert_eq!(status, 422);
    assert!(body["error"].as_str().unwrap().contains("Broken.md"));
}

#[test]
fn only_the_key_of_this_run_opens_it() {
    let (api, other) = (Api::new(), Api::new());
    let good = api.text("GET /notes", "", "");
    assert_eq!(api.raw(&good).0, 200);
    let line = format!("Authorization: Bearer {}\r\n", api.key);
    let with = |line_now: &str| good.replace(&line, line_now);
    let nearly = &api.key[..63];
    api.refuses(&with(""), 401);
    for key in [
        "",
        "Bearer",
        "Bearer ",
        &api.key,
        &format!("Basic {}", api.key),
        &format!("Bearer {nearly}"),
        &format!("Bearer {}", other.key),
        &format!("Bearer {}\r\nAuthorization: Bearer x", api.key),
    ] {
        api.refuses(&with(&format!("Authorization: {key}\r\n")), 401);
    }
    // Nor does it tell which paths there are, or ask anything.
    api.refuses(&with("").replace("/notes", "/none"), 401);
    api.refuses(&with("").replace("GET /notes", "POST /ask"), 401);
    assert!(api.told.try_recv().is_err());
}

#[test]
fn a_web_page_is_refused_even_with_the_key() {
    let api = Api::new();
    for origin in [
        "https://evil.example",
        "null",
        &format!("http://{}", api.address),
        "tauri://localhost",
    ] {
        for start in ["GET /notes", "POST /ask"] {
            let more = format!("Origin: {origin}\r\n");
            let body = r#"{"question": "Password?"}"#;
            api.refuses(&api.text(start, &more, body), 403);
        }
    }
    // What a browser asks before a request with such a header.
    let more = "Origin: https://evil.example\r\nAccess-Control-Request-Method: GET\r\nAccess-Control-Request-Headers: authorization\r\nAccess-Control-Request-Private-Network: true\r\n";
    api.refuses(&api.text("OPTIONS /notes", more, ""), 403);

    // A name of the page's own that leads to this device.
    let good = api.text("GET /notes", "", "");
    let line = format!("Host: {}\r\n", api.address);
    let port = api.address.rsplit(':').next().unwrap();
    for host in [
        "Host: evil.example\r\n".to_owned(),
        format!("Host: evil.example:{port}\r\n"),
        format!("Host: 127.0.0.1.evil.example:{port}\r\n"),
        format!("Host: localhost:{port}\r\n"),
        "Host: 127.0.0.1\r\n".to_owned(),
        format!("{line}Host: evil.example\r\n"),
        "Host:\r\n".to_owned(),
        String::new(),
    ] {
        api.refuses(&good.replace(&line, &host), 403);
    }
    let absolute = good.replace("GET /notes", "GET http://evil.example/notes");
    api.refuses(&absolute, 403);
    assert!(api.told.try_recv().is_err());
}

#[test]
fn nothing_outside_the_vault_or_hidden_from_it_is_read() {
    let api = Api::new();
    let outside = api.opening.dir.path().join("Outside.md");
    for path in [
        "../Outside.md",
        "Work/../../Outside.md",
        "%2e%2e/Outside.md",
        "%2E%2E%2FOutside.md",
        "..%5COutside.md",
        "/../Outside.md",
        "//Outside.md",
        "./Bare.typ",
        "Work/../Bare.typ",
        outside.to_str().unwrap(),
        "/etc/passwd",
        "file:///etc/passwd",
        "Bare.typ%00.md",
        ".rocky/Own.md",
        ".rocky/settings.json",
        "Private/Diary.md",
        "Data.csv",
        "Work",
        "Gone.md",
        "",
    ] {
        for endpoint in ["/note", "/properties"] {
            let (status, body) = api.get(&format!("{endpoint}?path={path}"));
            assert!([400, 404].contains(&status), "{path}: {status} {body}");
            assert!(body["error"].is_string(), "{path}: {body}");
            assert!(!body.to_string().contains("secret"), "{path}: {body}");
        }
    }
    for target in [
        "/note",
        "/note?path=Bare.typ&path=Bare.typ",
        "/note?paths=Bare.typ",
    ] {
        assert_eq!(api.get(target).0, 400, "{target}");
    }
}

#[test]
fn another_vault_opened_meanwhile_is_not_read() {
    let api = Api::new();
    api.opening.open("Other");
    for target in ["/notes", "/note?path=Else.md", "/properties?path=Else.md"] {
        let (status, body) = api.get(target);
        assert_eq!(status, 410, "{body}");
        assert!(!body.to_string().contains("secret"));
    }
}

#[test]
fn what_it_cannot_take_is_refused_with_the_reason() {
    let api = Api::new();
    for (body, why) in [
        ("", "not a question as JSON"),
        ("{}", "missing field `question`"),
        (r#"{"question": 1}"#, "expected a string"),
        (r#"{"question": "a", "defualt": "b"}"#, "defualt"),
        (r#"{"question": " "}"#, "question is empty"),
        (r#"{"question": "a", "options": []}"#, "options are empty"),
        (
            r#"{"question": "a", "options": ["b"], "default": "c"}"#,
            "not an option",
        ),
    ] {
        let (status, answer) = api.post(body);
        assert_eq!(status, 400, "{body}");
        let error = answer["error"].as_str().unwrap();
        assert!(error.contains(why), "{error}");
    }
    let large = format!(r#"{{"question": "{}"}}"#, "x".repeat(64 * 1024));
    let (status, _) = api.post(&large);
    assert_eq!(status, 413);

    assert_eq!(api.get("/none").0, 404);
    assert_eq!(api.get("/ask").0, 405);
    for start in ["POST /notes", "DELETE /note?path=Bare.typ", "PUT /note"] {
        assert_eq!(api.raw(&api.text(start, "", "")).0, 405, "{start}");
    }
    assert!(api.told.try_recv().is_err());
    assert!(!api.questions.are_open());
}

#[test]
fn a_question_that_waits_says_so_until_the_answer() {
    let api = Api::with(Duration::from_millis(50));
    let mut stream = api.ask("Who?");
    // Before any answer.
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).unwrap();
        head.push(byte[0]);
    }
    assert!(head.starts_with(b"HTTP/1.1 200"));
    assert_eq!(api.hears(), asked(1, "Who?"));
    for _ in 0..3 {
        let mut chunk = [0; 6];
        stream.read_exact(&mut chunk).unwrap();
        assert_eq!(&chunk, b"1\r\n \r\n");
    }
    api.questions.answer(1, "Ana \"é\"".into());
    let rest = rest(stream);
    assert!(rest.contains(r#"{"answer":"Ana \"é\""}"#), "{rest}");
    assert!(rest.ends_with("0\r\n\r\n"), "{rest}");
    wait_until(|| !api.questions.are_open());
}

#[test]
fn questions_asked_at_once_come_one_after_the_other() {
    let api = Api::new();
    let first = api.ask("1");
    assert_eq!(api.hears(), asked(1, "1"));
    let second = api.ask("2");
    std::thread::sleep(Duration::from_millis(200));
    assert!(api.told.try_recv().is_err(), "one at a time");
    // No answer to it, as it is not shown.
    api.questions.answer(2, "early".into());
    api.questions.answer(1, "one".into());
    assert!(rest(first).contains(r#"{"answer":"one"}"#));
    assert_eq!(api.hears(), asked(2, "2"));
    api.questions.answer(1, "late".into());
    api.questions.answer(2, "two".into());
    assert!(rest(second).contains(r#"{"answer":"two"}"#));
}

#[test]
fn a_question_nobody_waits_for_is_withdrawn() {
    let api = Api::new();
    let first = api.ask("1");
    assert_eq!(api.hears(), asked(1, "1"));
    let second = api.ask("2");
    drop(first);
    assert_eq!(api.hears(), Told::Withdrawn { id: 1 });
    assert_eq!(api.hears(), asked(2, "2"));
    drop(second);
    assert_eq!(api.hears(), Told::Withdrawn { id: 2 });
    wait_until(|| !api.questions.are_open());
}

/// Whether nothing listens there. A program that another test starts has a copy
/// of the port between its fork and its start, so this can take a moment.
fn is_closed(address: &str) -> bool {
    TcpStream::connect(address).is_err()
}

#[test]
fn nothing_answers_once_the_run_ended() {
    let mut api = Api::new();
    let waiting = api.ask("Who?");
    // One that sends nothing does not hold it up.
    let idle = TcpStream::connect(&api.address).unwrap();
    api.hears();
    drop(api.serving.take());
    wait_until(|| is_closed(&api.address));
    let mut left = Vec::new();
    let _ = (&waiting).read_to_end(&mut left);
    assert!(!String::from_utf8(left).unwrap().contains("answer"));
    assert!(matches!((&idle).read(&mut [0]), Ok(0) | Err(_)));
}

#[test]
fn a_run_closes_its_port_and_the_next_has_another_key() {
    let text = "echo '{}'; printf '%s %s' \"$ROCKY_API_URL\" \"$ROCKY_API_KEY\" > told";
    let bench = Bench::new();
    let script = bench.write("A.sh", text);
    match bench.try_run(&script) {
        Ok(Outcome::Ask { .. }) => {}
        other => panic!("{other:?}"),
    }
    bench.approve(&script);
    let told = [(); 2].map(|()| {
        values(bench.try_run(&script));
        fs::read_to_string(bench.folder().join("told")).unwrap()
    });
    let [first, second] = told.each_ref().map(|told| told.split_once(' ').unwrap());
    assert_eq!(first.1.len(), 64);
    assert_ne!(first.1, second.1);
    for (url, _) in [first, second] {
        let address = url.strip_prefix("http://").unwrap();
        assert!(address.starts_with("127.0.0.1:"));
        wait_until(|| is_closed(address));
    }
}

#[test]
fn a_program_left_running_can_ask_nothing_more() {
    let text = "echo '{}'\n(sleep 1; curl -s -o answer -w '%{http_code}' \"$ROCKY_API_URL/notes\" -H \"Authorization: Bearer $ROCKY_API_KEY\" > code.new; mv code.new code) > /dev/null 2>&1 &\n";
    let bench = Bench::new();
    values(bench.approved("A.sh", text));
    let code = bench.folder().join("code");
    wait_until(|| code.exists());
    assert_eq!(fs::read_to_string(code).unwrap(), "000");
}

/// Asks, then takes `after` more seconds.
fn asks_then_sleeps(after: &str) -> String {
    format!(
        "curl -s \"$ROCKY_API_URL/ask\" -d '{{\"question\": \"Who?\"}}' -H \"Authorization: Bearer $ROCKY_API_KEY\"\nsleep {after}\n"
    )
}

#[test]
fn the_limit_does_not_count_while_a_question_is_open() {
    let bench = Bench::new();
    let opening = Opening::new();
    let limit = Duration::from_secs(1);
    let run_it = |id: u64, name: &str, after: &str| {
        let script = bench.write(name, &asks_then_sleeps(after));
        bench.approve(&script);
        let (host, told) = opening.host();
        let run = bench.scripts.begin("main", id).unwrap();
        std::thread::scope(|scope| {
            let outcome = scope.spawn(|| bench.scripts.run(&run, &script, &input(), limit, &host));
            let Ok(Told::Asked { id: question, .. }) = told.recv_timeout(Duration::from_secs(10))
            else {
                panic!("no question");
            };
            std::thread::sleep(limit * 2);
            bench.scripts.answer("main", id, question, "Ana".into());
            outcome.join().unwrap()
        })
    };
    assert_eq!(values(run_it(1, "A.sh", "0"))["answer"], "Ana");
    // It does again after the answer.
    let error = run_it(2, "B.sh", "20").unwrap_err();
    assert!(error.contains("ran for more than 1 seconds"), "{error}");
}

#[test]
fn a_script_cancelled_at_a_question_is_stopped() {
    let bench = Bench::new();
    let script = bench.write("A.sh", &asks_then_sleeps("0"));
    bench.approve(&script);
    let opening = Opening::new();
    let (host, told) = opening.host();
    let run = bench.scripts.begin("main", 1).unwrap();
    std::thread::scope(|scope| {
        let outcome = scope.spawn(|| bench.scripts.run(&run, &script, &input(), LIMIT, &host));
        told.recv_timeout(Duration::from_secs(10)).unwrap();
        bench.scripts.stop("main", 1);
        assert_eq!(outcome.join().unwrap(), Ok(Outcome::Cancelled));
    });
}

/// Node's `fetch` gives up after 5 minutes without a byte.
#[test]
#[ignore = "takes 6 minutes"]
fn an_answer_after_6_minutes_reaches_node() {
    let bench = Bench::new();
    let script = bench.write("Meeting.mjs", documented("js"));
    bench.approve(&script);
    let opening = Opening::new();
    let (host, told) = opening.host();
    let run = bench.scripts.begin("main", 1).unwrap();
    std::thread::scope(|scope| {
        let outcome = scope.spawn(|| bench.scripts.run(&run, &script, &input(), LIMIT, &host));
        let Ok(Told::Asked { id, .. }) = told.recv_timeout(Duration::from_secs(10)) else {
            panic!("no question");
        };
        std::thread::sleep(Duration::from_secs(6 * 60));
        bench.scripts.answer("main", 1, id, "Ana".into());
        assert_eq!(values(outcome.join().unwrap())["people"][0], "Ana");
    });
}
