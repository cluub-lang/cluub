import sys, time
def primes(m):
    c = 0
    for i in range(2, m):
        d = 2; p = True
        while d * d <= i and p:
            if i % d == 0: p = False
            d += 1
        if p: c += 1
    return c
def fib(n): return n if n < 2 else fib(n - 1) + fib(n - 2)
def lists(n):
    o = [{"n": i, "g": f"g{i % 10}"} for i in range(n)]
    return len([x["n"] * 2 for x in o if x["g"] == "g3"])
for name, f, n in [("primes", primes, int(sys.argv[1])), ("fib", fib, int(sys.argv[2])), ("lists", lists, int(sys.argv[3]))]:
    f(n); l = []
    for _ in range(5):
        a = time.perf_counter(); v = f(n); l.append((time.perf_counter() - a) * 1000)
    print(name, sorted(l)[2], v)
