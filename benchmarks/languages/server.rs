// The routes of app/ with only Rust's standard library, which has no HTTP server: one thread per connection, the least
// parsing that works, and JSON put together by hand. A Rust web framework does more per request than this.
use std::{env, io::{BufRead, BufReader, Write}, net::TcpListener, sync::Arc, thread};
struct Row { id: String, label: String, group: String, score: usize }
fn main() {
    let rows: Arc<Vec<Row>> = Arc::new((0..5000).map(|i| Row { id: (i + 1).to_string(), label: format!("row {i}"), group: format!("g{}", i % 10), score: (i * 7919) % 10007 }).collect());
    for conn in TcpListener::bind(format!("127.0.0.1:{}", env::var("PORT").unwrap())).unwrap().incoming() {
        let (mut conn, rows) = (conn.unwrap(), rows.clone());
        thread::spawn(move || {
            conn.set_nodelay(true).ok();
            let mut input = BufReader::new(conn.try_clone().unwrap());
            loop {
                let (mut first, mut line) = (String::new(), String::new());
                if input.read_line(&mut first).unwrap_or(0) == 0 { return; }
                while { line.clear(); input.read_line(&mut line).unwrap_or(0) > 2 } {}
                let path = first.split(' ').nth(1).unwrap_or("");
                let body = if let Some(g) = path.strip_prefix("/api/top?group=") {
                    let mut out: Vec<&Row> = rows.iter().filter(|x| x.group == g).collect();
                    out.sort_by(|a, b| b.score.cmp(&a.score));
                    let items: Vec<String> = out.iter().take(20).map(|x| format!("{{\"id\":{:?},\"label\":{:?},\"group\":{:?},\"score\":{}}}", x.id, x.label, x.group, x.score)).collect();
                    format!("[{}]", items.join(","))
                } else { "{\"message\":\"hello\"}".to_string() };
                if conn.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}", body.len(), body).as_bytes()).is_err() { return; }
            }
        });
    }
}
