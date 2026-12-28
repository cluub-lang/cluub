package main

import ("fmt"; "os"; "sort"; "strconv"; "time")

type item struct { n int; g string }

func primes(max int) int { c := 0; for i := 2; i < max; i++ { p := true; for d := 2; d*d <= i && p; d++ { if i%d == 0 { p = false } }; if p { c++ } }; return c }
func fib(n int) int { if n < 2 { return n }; return fib(n-1) + fib(n-2) }
func lists(n int) int {
	o := []item{}
	for i := 0; i < n; i++ { o = append(o, item{i, "g" + strconv.Itoa(i%10)}) }
	kept := []item{}; for _, x := range o { if x.g == "g3" { kept = append(kept, x) } }
	twice := []int{}; for _, x := range kept { twice = append(twice, x.n*2) }
	return len(twice)
}
func main() {
	for i, f := range []func(int) int{primes, fib, lists} {
		n, _ := strconv.Atoi(os.Args[i+1]); f(n); l := []float64{}; v := 0
		for k := 0; k < 5; k++ { a := time.Now(); v = f(n); l = append(l, float64(time.Since(a).Nanoseconds())/1e6) }
		sort.Float64s(l); fmt.Println([]string{"primes", "fib", "lists"}[i], l[2], v)
	}
}
