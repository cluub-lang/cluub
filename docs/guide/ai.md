# AI

AI in Cluub is one expression: `ask ai`. It only works in services, the backend, so your keys never reach a browser (error **E204** if you try it in a page).

## Text

<!-- demo
model Ticket
  subject: text, required
  body: text

service Support
  action summarize(ticket: Ticket) -> text
    {{example}}
    return summary
-->
```cluub
let summary = ask ai "Summarize this support ticket in one sentence: {ticket.body}"
```

Long prompts use triple quotes:

<!-- demo
service Support
  action answer(message: text) -> text
    {{example}}
    return reply
-->
```cluub
let reply = ask ai """
  You are a friendly support agent for our shop.
  Customer message: {message}
  Answer in under 80 words.
  """
```

## Typed AI: `-> Model`

```cluub
model Contact
  name: text, required
  email: email
  company: text?

service LeadService
  action extract(emailBody: text) -> Contact
    return ask ai "Extract the sender's contact details from: {emailBody}" -> Contact
```

Cluub tells the AI the exact JSON shape, parses the reply, **validates it with the model's rules**, and retries up to twice, feeding back the exact error, if it doesn't match. You get a real `Contact` or a precise `AIError`. `-> list of Contact` works too, and the compiler rejects `->` with anything that is not a model (E118). `as Contact` is the older spelling and behaves the same.

## Streaming replies

For chat-style features, `stream ai` sends the answer to the page as the model writes it:

```cluub
service ChatService
  action reply(question: text) -> text
    return stream ai "Answer briefly: {question}" with system "You are a helpful assistant"

api ChatApi at "/api/chat"
  uses ChatService
  post reply at "/" with question: text
    return ChatService.reply(question)

page Chat at "/chat"
  uses ChatApi
  state question = ""
  state answer = ""
  action ask()
    stream ChatApi.reply(question) into answer
  view
    input question, placeholder "Ask anything"
    button "Ask" on click ask
    text "{answer}"
```

See [Streaming](/reference/ask-ai#streaming-stream-ai).

## Tools: the AI calls your actions

```cluub
model Order
  item: text, required

store Orders holds Order

service OrderService
  uses Orders
  action find(id: text) -> Order
    about "Look up one order by its id"
    return Orders.get(id)

service SupportBot
  uses OrderService
  action handle(message: text) -> text
    return ask ai "Help the customer: {message}" with tools OrderService.find
```

The AI can call only the listed service actions, with arguments checked against their types. See [Tools](/reference/ask-ai#tools-with-tools).

## Classification: `as one of`

<!-- demo
service Support
  action sort(text: text) -> text
    {{example}}
    return kind
-->
```cluub
let kind = ask ai "Is this a bug, a feature request or a question? {text}" as one of ["bug", "feature", "question"]
```

The result is always exactly one of the options.

## Providers

| Provider | `.env` | Default model |
|---|---|---|
| Claude (Anthropic) | `ANTHROPIC_API_KEY` | `claude-opus-5-5` |
| OpenAI | `OPENAI_API_KEY` | `gpt-4.1-mini` |
| Google Gemini | `GEMINI_API_KEY` | `gemini-2.5-flash` |
| Ollama (local, private) | none (`CLUUB_AI=ollama`) | `llama3.2` |

Pick the default in `app.clb` (`ai "claude"`), override the model with `aiModel "…"` or `CLUUB_CLAUDE_MODEL=…`, or choose per call:

<!-- demo
service Editor
  action rewrite(text: text) -> any
    {{example}}
    return {french: fr, polite: tone}
-->
```cluub
let fr = ask ai "Translate to French: {text}" using "ollama:llama3.2"
let tone = ask ai "Rewrite politely: {text}" with system "You are an editor"
```

If no provider is set, Cluub uses the first one with a key in `.env`, then falls back to Ollama.

## Limits

Every AI call with your key costs money. Cap it in `app.clb`:

```cluub
app ChatApp
  aiLimit "20 per hour"
  aiBudget "2000 per day"
```

Over a limit, the call fails with status 429 and a message the page shows as a toast. See [Limits](/reference/app#limits).

## AI and tests

Tests never call a real AI. `ask ai` returns a predictable fake (`-> Model` returns a valid sample), so AI features are tested for free and offline.

To test with real answers, run `cluub test --record-ai` once: it calls your provider and saves every reply in `tests/ai-replies.json`. After that, `cluub test` replays them, deterministic, offline and free. See [Recorded replies](/reference/ask-ai#recorded-replies-deterministic-ai-tests).

## AI that writes Cluub: `cluub make`

```bash
cluub make "add a page that lists customers with a search box"
```

Cluub sends the AI the language reference plus your project, **compiles what comes back**, feeds any errors back to the AI (up to 3 attempts in all), and writes files only when the whole project compiles. Because the language is small and the structure is enforced, AI-written code looks like everyone else's.
