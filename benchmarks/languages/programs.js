// The three programs by hand in JavaScript.
export const primes = (max) => { let c = 0; for (let i = 2; i < max; i++) { let p = true; for (let d = 2; d * d <= i && p; d++) if (i % d === 0) p = false; if (p) c++; } return c; };
export const fib = (n) => (n < 2 ? n : fib(n - 1) + fib(n - 2));
export const lists = (n) => { const o = []; for (let i = 0; i < n; i++) o.push({ n: i, g: `g${i % 10}` }); return o.filter((x) => x.g === 'g3').map((x) => x.n * 2).length; };
