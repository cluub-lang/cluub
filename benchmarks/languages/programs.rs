use std::{env, hint::black_box, time::Instant};
struct Item { n: usize, g: String }
fn primes(max: usize) -> usize { let mut c = 0; for i in 2..max { let mut p = true; let mut d = 2; while d * d <= i && p { if i % d == 0 { p = false; } d += 1; } if p { c += 1; } } c }
fn fib(n: usize) -> usize { if n < 2 { n } else { fib(n - 1) + fib(n - 2) } }
fn lists(n: usize) -> usize {
    let mut o = Vec::new();
    for i in 0..n { o.push(Item { n: i, g: format!("g{}", i % 10) }); }
    let twice: Vec<usize> = o.iter().filter(|x| x.g == "g3").map(|x| x.n * 2).collect();
    black_box(twice).len()
}
fn main() {
    let args: Vec<usize> = env::args().skip(1).map(|a| a.parse().unwrap()).collect();
    for (i, (name, f)) in [("primes", primes as fn(usize) -> usize), ("fib", fib), ("lists", lists)].into_iter().enumerate() {
        f(black_box(args[i])); let mut l = vec![]; let mut v = 0;
        for _ in 0..5 { let a = Instant::now(); v = black_box(f(black_box(args[i]))); l.push(a.elapsed().as_secs_f64() * 1e3); }
        l.sort_by(|a, b| a.partial_cmp(b).unwrap()); println!("{name} {} {v}", l[2]);
    }
}
