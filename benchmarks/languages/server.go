// The routes of app/ with Go's own net/http and encoding/json.
package main

import ("encoding/json"; "net/http"; "os"; "sort"; "strconv")

type row struct { Id string `json:"id"`; Label string `json:"label"`; Group string `json:"group"`; Score int `json:"score"` }

func main() {
	rows := []row{}
	for i := 0; i < 5000; i++ { rows = append(rows, row{strconv.Itoa(i + 1), "row " + strconv.Itoa(i), "g" + strconv.Itoa(i%10), (i * 7919) % 10007}) }
	send := func(w http.ResponseWriter, v any) { w.Header().Set("Content-Type", "application/json"); b, _ := json.Marshal(v); w.Write(b) }
	http.HandleFunc("GET /api/hello", func(w http.ResponseWriter, r *http.Request) { send(w, map[string]string{"message": "hello"}) })
	http.HandleFunc("GET /api/top", func(w http.ResponseWriter, r *http.Request) {
		g := r.URL.Query().Get("group"); out := []row{}
		for _, x := range rows { if x.Group == g { out = append(out, x) } }
		sort.SliceStable(out, func(a, b int) bool { return out[a].Score > out[b].Score })
		send(w, out[:20])
	})
	http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), nil)
}
