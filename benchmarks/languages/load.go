// A light load generator: keep-alive connections with one request at a time on each.
// go run load.go 127.0.0.1:3000 /path <connections> <milliseconds>
package main
import ("bufio";"bytes";"fmt";"io";"net";"os";"sort";"strconv";"strings";"sync";"time")
func main(){ a:=os.Args; conns,_:=strconv.Atoi(a[3]); ms,_:=strconv.Atoi(a[4]); m,b:="GET",""
 req:=m+" "+a[2]+" HTTP/1.1\r\nHost: "+a[1]+"\r\nCookie: cluub_csrf=benchmarkbenchmark\r\nAccept: */*\r\n"; if b!=""{req+="x-cluub-csrf: benchmarkbenchmark\r\nContent-Type: application/json\r\nContent-Length: "+strconv.Itoa(len(b))+"\r\n"}; req+="\r\n"+b; rb:=[]byte(req)
 var wg sync.WaitGroup; var mu sync.Mutex; total,bad:=0,0; lats:=[]int{}; warm:=time.Now().Add(700*time.Millisecond); end:=warm.Add(time.Duration(ms)*time.Millisecond)
 for i:=0;i<conns;i++{ wg.Add(1); go func(){ defer wg.Done(); c,e:=net.Dial("tcp",a[1]); if e!=nil{mu.Lock();bad++;mu.Unlock();return}; defer c.Close(); r:=bufio.NewReaderSize(c,65536); n,bd:=0,0; l:=[]int{}
  for time.Now().Before(end){ t:=time.Now(); c.Write(rb); st,e:=r.ReadSlice('\n'); if e!=nil{bd++;break}; if !bytes.Contains(st,[]byte(" 200 ")){bd++}; cl:=0; chunked:=false
   for{ h,e:=r.ReadSlice('\n'); if e!=nil||len(h)<=2{break}; if len(h)>16&&(h[0]|32)=='c'&&strings.EqualFold(string(h[:15]),"content-length:"){cl,_=strconv.Atoi(strings.TrimSpace(string(h[15:])))} else if (h[0]|32)=='t'&&bytes.Contains(h,[]byte("chunked")){chunked=true} }
   if chunked{ for{ h,_:=r.ReadString('\n'); s,_:=strconv.ParseInt(strings.TrimSpace(h),16,64); io.CopyN(io.Discard,r,s+2); if s==0{break} } } else {r.Discard(cl)}
   if t.After(warm){n++; if n%8==0{l=append(l,int(time.Since(t).Microseconds()))}} }
  mu.Lock(); total+=n; bad+=bd; lats=append(lats,l...); mu.Unlock() }() }
 wg.Wait(); sort.Ints(lats); p:=func(q float64)int{ if len(lats)==0{return 0}; return lats[int(float64(len(lats)-1)*q)]}
 fmt.Printf("%d req/s p50 %dus p99 %dus bad %d\n",total*1000/ms,p(.5),p(.99),bad) }
